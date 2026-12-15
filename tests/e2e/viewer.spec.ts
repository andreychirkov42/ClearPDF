import { PDFDocument } from "pdf-lib";
import { createImagePdf } from "../fixtures/images";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPdf } from "../fixtures/document";

let app: ElectronApplication;
let page: Page;
let directory: string;
let filePath: string;

function currentCanvas() {
  return page.locator(".page-sheet[aria-current='page'] canvas");
}

function firstSheet() {
  return page.locator(".page-sheet[data-page='1']");
}

function firstObject(name: string) {
  return firstSheet().getByRole("button", { name, exact: true });
}

async function selectFile(path: string | null, valid = true): Promise<void> {
  const tabs = page.getByRole("tab");
  const before = await tabs.count();
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({
      canceled: selected === null,
      filePaths: selected === null ? [] : [selected],
    });
  }, path);
  await page.getByRole("button", { name: "Открыть PDF", exact: true }).click();
  if (path && valid) await expect(tabs).toHaveCount(before + 1);
}

test.beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "clearpdf-e2e-"));
  filePath = join(directory, "Договор.pdf");
  writeFileSync(filePath, createTestPdf());
  app = await electron.launch({
    args: [".", "--user-data-dir=" + join(directory, "profile"),
      "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
    env: { ...process.env, CLEARPDF_TEST_MODE: "1" },
  });
  page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await expect(page.getByRole("heading", { name: "Откройте документ" })).toBeVisible();
});

test.afterEach(async () => {
  await app?.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
});

test("opens PDFium pages, navigates and zooms through the normal controls", async () => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await selectFile(filePath);
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 1");
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  const pixels = await currentCanvas().evaluate((element: HTMLCanvasElement) => {
    const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
    return [...data].some((value, index) => index % 4 !== 3 && value < 100);
  });
  expect(pixels).toBe(true);
  await page.getByRole("button", { name: "Следующая страница" }).click();
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
  await expect(page.getByRole("status")).toHaveCount(0);
  const dimensions = await currentCanvas().evaluate((element: HTMLCanvasElement) => [element.width, element.height]);
  expect(dimensions[1]).toBeGreaterThan(dimensions[0]);
  await page.getByRole("button", { name: "Увеличить масштаб" }).click();
  await expect(page.getByText("125%", { exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect.poll(() =>
    currentCanvas().evaluate((element: HTMLCanvasElement) => element.width),
  ).toBeGreaterThan(dimensions[0]);
  await page.screenshot({ path: "work/viewer.png" });
  expect(errors).toEqual([]);
});

test("keeps the existing PDF after dialog cancellation and invalid input", async () => {
  await selectFile(filePath);
  await expect(currentCanvas()).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  await selectFile(null);
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 1");
  const brokenPath = join(directory, "Повреждённый.pdf");
  writeFileSync(brokenPath, "broken");
  await selectFile(brokenPath, false);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Следующая страница" }).click();
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
});

test("rejects malformed IPC render requests without exposing Node to the page", async () => {
  const result = await page.evaluate(async () => ({
    hasNode: typeof (window as unknown as { require?: unknown }).require !== "undefined",
    result: await window.clearPdf!.renderPage("invalid", -1, 100_000),
    preview: await window.clearPdf!.previewText({ documentId: "invalid", index: -1, pageIndex: 0, text: "" }),
  }));
  expect(result.hasNode).toBe(false);
  expect(result.result.ok).toBe(false);
  expect(result.preview.ok).toBe(false);
});

test("reopens a document after the PDFium worker crashes", async () => {
  await selectFile(filePath);
  await expect(currentCanvas()).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  await app.evaluate(({ app }) => {
    const worker = app.getAppMetrics().find((metric) => metric.name === "ClearPDF PDFium");
    if (!worker) throw new Error("PDFium worker not found");
    process.kill(worker.pid);
  });
  await selectFile(filePath);
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 1");
  await page.getByRole("button", { name: "Следующая страница" }).click();
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
});

for (const changed of [false, true]) test(changed
  ? "does not display a stale page if the PDF changed after the crash"
  : "recovers the original from disk after a crash without opening the dialog", async () => {
  const document = await PDFDocument.load(createTestPdf());
  const pageCount = 40;
  while (document.getPageCount() < pageCount) document.addPage();
  writeFileSync(filePath, await document.save());
  await selectFile(filePath);
  await button("Непрерывная прокрутка").click();
  await expect(button("Непрерывная прокрутка")).toHaveAttribute("aria-pressed", "false");
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 1");
  await expect(page.getByRole("status")).toHaveCount(0);
  await app.evaluate(({ app }) => {
    const worker = app.getAppMetrics().find((metric) => metric.name === "ClearPDF PDFium");
    if (!worker) throw new Error("PDFium worker not found");
    process.kill(worker.pid);
  });
  if (changed) appendFileSync(filePath, "\n% updated\n");
  await page.keyboard.press("End");
  if (!changed) {
    await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 40");
    return;
  }
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator(".workspace canvas")).toHaveCount(0);
});

test("edits a selected text object and opens the saved copy", async () => {
  const target = join(directory, "Договор 2026.pdf");
  await selectFile(filePath);
  await expect(currentCanvas()).toBeVisible();
  await page.getByRole("button", { name: "Изменить текст" }).click();
  const toggle = page.getByRole("button", { name: "Завершить правку" });
  expect(await toggle.evaluate(button => button.scrollWidth <= button.clientWidth &&
    button.scrollHeight <= button.clientHeight)).toBe(true);
  await firstObject("ClearPDF native test").click();
  const field = inlineField();
  await expect(field).toHaveValue("ClearPDF native test");
  await expect(page.locator(".format-bar")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await field.fill("Invoice 2026");
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
  });
  const save = page.locator("header").getByRole("button", { name: "Сохранить PDF", exact: true });
  await save.click();
  await expect(field).toHaveValue("Invoice 2026");
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, target);
  await save.click();
  await expect(page.locator(".document-title")).toHaveText("Договор 2026.pdf");
  await expect(button("Просмотр")).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveCount(0);
  await expect(currentCanvas()).toBeVisible();
  await selectFile(target);
  await page.getByRole("button", { name: "Изменить текст" }).click();
  await expect(firstObject("Invoice 2026")).toBeVisible();
  await expect(firstObject("ClearPDF native test")).toHaveCount(0);
});

function inlineField() {
  return page.locator("textarea[aria-label='Текст фрагмента']");
}

test("starts in dark mode with a fresh profile and switches theme without losing the open page", async () => {
  const application = page.locator(".application");
  await expect(application).toHaveAttribute("data-theme", "dark");
  await selectFile(filePath);
  await button("Следующая страница").click();
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
  const background = () => page.locator("header").evaluate(node => getComputedStyle(node).backgroundColor);
  const dark = await background();
  await button("Светлая тема").click();
  await expect(application).toHaveAttribute("data-theme", "light");
  await expect.poll(background).not.toBe(dark);
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
  await button("Тёмная тема").click();
  await expect(application).toHaveAttribute("data-theme", "dark");
  await expect.poll(background).toBe(dark);
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
});

test("double-clicks a line in reading mode and commits two lines with Ctrl+Enter", async () => {
  const target = await setupSave();
  await selectFile(filePath);
  await expect(currentCanvas()).toBeVisible();
  await expect(button("Просмотр")).toHaveAttribute("aria-pressed", "true");
  const canvas = await currentCanvas().boundingBox();
  if (!canvas) throw new Error("Не видна страница для правки текста");
  // The fixture uses 20 pt Helvetica, starting 24 pt across and 120 pt up a 300 x 200 pt page.
  await page.mouse.dblclick(canvas.x + canvas.width * 0.13, canvas.y + canvas.height * 0.365);
  const field = inlineField();
  await expect(field).toHaveValue("ClearPDF native test");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".format-bar")).toBeVisible();
  await page.getByLabel("Шрифт", { exact: true }).selectOption("sans");
  await field.fill("Первая");
  await field.press("End");
  await field.press("Enter");
  await page.keyboard.insertText("Вторая");
  await expect(field).toHaveValue("Первая\nВторая");
  await expect(button("Отменить")).toBeDisabled();
  await field.press("Control+Enter");
  await expect(field).toHaveCount(0);
  await expect(button("Завершить правку")).toHaveAttribute("aria-pressed", "true");
  await expect(firstObject("Первая")).toBeVisible();
  await expect(firstObject("Вторая")).toBeVisible();
  await button("Сохранить PDF").click();
  await expect(page.locator(".document-title")).toHaveText("Правки.pdf");
  await selectFile(target);
  await button("Изменить текст").click();
  const first = firstObject("Первая");
  const second = firstObject("Вторая");
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await expect(firstObject("ClearPDF native test")).toHaveCount(0);
  expect((await second.boundingBox())!.y).toBeGreaterThan((await first.boundingBox())!.y);
  await first.click();
  await page.getByLabel("Область правки", { exact: true }).selectOption("paragraph");
  await expect(field).toHaveValue("Первая\nВторая");
  await field.fill("День\nНочь");
  await button("Применить").click();
  await expect(firstObject("День")).toBeVisible();
  await expect(firstObject("Ночь")).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(second).toHaveCount(0);
  expect(readFileSync(filePath).equals(createTestPdf())).toBe(true);
});

test("inserts formatted text on the page and retains the original text after export", async () => {
  const target = await setupSave();
  await selectFile(filePath);
  await expect(currentCanvas()).toBeVisible();
  const add = button("Добавить текст");
  await expect(add).toBeVisible();
  await add.click();
  const layer = firstSheet().locator(".insert-layer");
  await layer.click({ position: { x: 110, y: 340 } });
  const field = inlineField();
  await expect(field).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await field.fill("Вставка");
  const bar = page.locator(".format-bar");
  await bar.getByLabel("Шрифт", { exact: true }).selectOption("sans");
  await bar.getByLabel("Размер шрифта").fill("16");
  await bar.getByLabel("Цвет текста").fill("#0044ee");
  for (const style of ["Полужирный", "Курсив"]) {
    await button(style).click();
    await expect(button(style)).toHaveAttribute("aria-pressed", "true");
  }
  await button("Применить").click();
  await expect(field).toHaveCount(0);
  await expect(firstObject("Вставка")).toBeVisible();
  await expect(firstObject("ClearPDF native test")).toBeVisible();
  await button("Сохранить PDF").click();
  await expect(page.locator(".document-title")).toHaveText("Правки.pdf");
  await selectFile(target);
  await button("Изменить текст").click();
  await expect(firstObject("ClearPDF native test")).toBeVisible();
  await expect(firstObject("Вставка")).toBeVisible();
  const hasBlueText = await currentCanvas().evaluate((canvas: HTMLCanvasElement) => {
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 40 && pixels[i + 1] < 110 && pixels[i + 2] > 200) return true;
    }
    return false;
  });
  expect(hasBlueText).toBe(true);
  expect(readFileSync(filePath).equals(createTestPdf())).toBe(true);
});

async function startDraft(label: string, content?: string) {
  if (content) writeFileSync(filePath, createTestPdf(content));
  await selectFile(filePath);
  await button("Изменить текст").click();
  await firstObject(label).click();
  await expect(inlineField()).toHaveValue(label);
  return inlineField();
}

test("preflight offers DejaVu Sans for Cyrillic missing from the original Helvetica", async () => {
  const field = await startDraft("ClearPDF native test");
  const font = page.getByLabel("Шрифт", { exact: true });
  await field.fill("Привет");
  await expect(font).toHaveValue("original");
  await expect(page.locator(".draft-notice")).toBeVisible();
  await button("Выбрать DejaVu Sans").click();
  await expect(font).toHaveValue("sans");
  await expect(page.locator(".draft-notice")).toBeHidden();
  await expect(field).toBeFocused();
  await button("Применить").click();
  await expect(firstObject("Привет")).toBeVisible();
  await expect(firstObject("ClearPDF native test")).toHaveCount(0);
});

test("preflight fits two edited lines above the untouched neighbouring line", async () => {
  // At 20 pt and 1.25 leading, the new baseline is 125 pt, inside the neighbour's glyphs.
  const field = await startDraft("Heading", "BT /F1 20 Tf 24 150 Td (Heading) Tj ET\n" +
    "BT /F1 12 Tf 24 122 Td (Protected) Tj ET");
  const size = page.getByLabel("Размер шрифта", { exact: true });
  const originalSize = Number(await size.inputValue());
  await field.fill("Top");
  await field.press("End");
  await field.press("Enter");
  await page.keyboard.insertText("Next");
  await expect(page.locator(".draft-notice")).toBeVisible();
  await expect(firstSheet().locator(".draft-conflict")).toBeVisible();
  await expect(button("Применить")).toBeDisabled();
  await button("Подогнать размер").click();
  await expect.poll(async () => Number(await size.inputValue())).toBeLessThan(originalSize);
  await expect(page.locator(".draft-notice")).toBeHidden();
  await expect(field).toBeFocused();
  await button("Применить").click();
  for (const label of ["Top", "Next", "Protected"]) await expect(firstObject(label)).toBeVisible();
  await expect(firstObject("Heading")).toHaveCount(0);
  const added = await firstObject("Next").boundingBox();
  const neighbour = await firstObject("Protected").boundingBox();
  expect(added!.y + added!.height).toBeLessThanOrEqual(neighbour!.y);
});

test("preflight keeps an overflowing draft on Ctrl+Enter and clears the error after correction", async () => {
  const field = await startDraft("Seed", "BT /F1 20 Tf 24 15 Td (Seed) Tj ET");
  const notice = page.locator(".draft-notice");
  await field.fill("One\nTwo");
  await expect(notice).toBeVisible();
  await field.press("Control+Enter");
  await expect(field).toHaveValue("One\nTwo");
  await expect(notice).toBeVisible();
  await expect(button("Отменить")).toBeDisabled();
  await field.fill("One");
  await expect(notice).toBeHidden();
  await button("Применить").click();
  await expect(firstObject("One")).toBeVisible();
  await button("Отменить").click();
  await button("Изменить текст").click();
  await expect(firstObject("Seed")).toBeVisible();
  await expect(firstObject("One")).toHaveCount(0);
});

function button(name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function setupSave() {
  const target = join(directory, "Правки.pdf");
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    dialog.showMessageBoxSync = () => 1;
  }, target);
  return target;
}

test("applies multiple changes and preserves a Cyrillic note and text in the exported PDF", async () => {
  test.slow();
  const target = await setupSave();
  await selectFile(filePath);
  await button("Изменить текст").click();
  await firstObject("ClearPDF native test").click();
  await page.getByLabel("Текст фрагмента").fill("Москва");
  await page.getByLabel("Шрифт", { exact: true }).selectOption("sans");
  await button("Применить").click();
  await button("Отменить").click();
  await button("Повторить").click();
  await button("Заметка").click();
  await firstSheet().locator(".draw-layer").click({ position: { x: 80, y: 80 } });
  await page.getByLabel("Текст заметки").fill("Сверить номер");
  await button("Добавить").click();
  await button("Маркер").click();
  const bounds = await firstSheet().locator(".draw-layer").boundingBox();
  await page.mouse.move(bounds!.x + 50, bounds!.y + 140);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + 150, bounds!.y + 165);
  await page.mouse.up();
  await expect(firstSheet().locator(".draw-layer")).toHaveCount(0);
  await button("Повернуть вправо").click();
  await button("Сохранить PDF").click();
  await expect(page.locator(".document-title")).toHaveText("Правки.pdf");
  await selectFile(target);
  await expect(firstObject("Сверить номер")).toBeAttached();
  await button("Изменить текст").click();
  await expect(firstObject("Москва")).toBeVisible();
});

test("replaces a selected image and appends a second document", async () => {
  const target = await setupSave();
  const imagePath = join(directory, "Изображения.pdf");
  writeFileSync(imagePath, createImagePdf());
  await selectFile(imagePath);
  await button("Изображения").click();
  await firstObject("Изображение 1").click();
  const png = join(directory, "Голубой.png");
  const pixels = await app.evaluate(({ dialog, nativeImage }, path) => {
    const data = nativeImage.createFromBitmap(Buffer.from([255, 0, 0, 255]), { width: 1, height: 1 });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    return [...data.toPNG()];
  }, png);
  writeFileSync(png, Buffer.from(pixels));
  await button("Заменить").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, filePath);
  await button("Добавить PDF").click();
  await expect(page.getByText("1 / 4", { exact: true })).toBeVisible();
  await button("Сохранить PDF").click();
  await expect(page.locator(".document-title")).toHaveText("Правки.pdf");
  await selectFile(target);
  await expect(currentCanvas()).toBeVisible();
  const colors = await currentCanvas().evaluate((element: HTMLCanvasElement) => {
    const pixel = (x: number) => [...element.getContext("2d")!.getImageData(x * element.width, 0.3 * element.height, 1, 1).data];
    return [pixel(0.2), pixel(0.7)];
  });
  expect(colors).toEqual([[0, 0, 255, 255], [255, 0, 0, 255]]);
});

test("recovers applied edits when PDFium exits and finds the edited text", async () => {
  const target = await setupSave();
  await selectFile(filePath);
  await button("Изменить текст").click();
  await firstObject("ClearPDF native test").click();
  await page.getByLabel("Текст фрагмента").fill("Revised");
  await button("Применить").click();
  await expect(button("Отменить")).toBeEnabled();
  const pid = await app.evaluate(({ app }) => {
    const worker = app.getAppMetrics().find(metric => metric.name === "ClearPDF PDFium")!;
    process.kill(worker.pid);
    return worker.pid;
  });
  await expect.poll(() => app.evaluate(({ app }, id) => app.getAppMetrics().some(m => m.pid === id), pid)).toBe(false);
  await expect(button("Отменить")).toBeDisabled();
  await button("Следующая страница").click();
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 2");
  await button("Сохранить PDF").click();
  await expect(page.locator(".document-title")).toHaveText("Правки.pdf");
  await selectFile(target);
  await button("Следующая страница").click();
  await button("Поиск").click();
  await page.getByLabel("Найти в документе").fill("revised");
  await button("Далее").click();
  await expect(firstSheet().locator(".match")).toBeVisible();
  await expect(currentCanvas()).toHaveAttribute("aria-label", "Страница 1");
});

test("wraps a longer edit at word boundaries without requiring Enter and undoes the block", async () => {
  await selectFile(filePath);
  await button("Изменить текст").click();
  await firstObject("ClearPDF native test").click();
  const content = "A longer line of text with more words";
  await inlineField().fill(content);
  await button("Применить").click();
  await expect(inlineField()).toHaveCount(0);
  const hits = firstSheet().locator(".type-hit");
  await expect.poll(() => hits.count()).toBeGreaterThan(1);
  const lines = await hits.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
  expect(lines.join(" ")).toBe(content);
  await button("Отменить").click();
  await button("Изменить текст").click();
  await expect(firstObject("ClearPDF native test")).toBeVisible();
});

test("ignores Ctrl+S on an unchanged multi-object line", async () => {
  writeFileSync(filePath, createTestPdf("BT /F1 14 Tf 24 120 Td (One) Tj ET BT /F1 14 Tf 54 120 Td (Two) Tj ET"));
  await setupSave();
  await selectFile(filePath);
  await button("Изменить текст").click();
  await firstObject("One").click();
  const field = inlineField();
  await expect(field).toHaveValue("One Two");
  await expect(page.locator("header").getByRole("button", { name: "Сохранить PDF" })).toBeDisabled();
  await field.press("Control+s");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(page.locator(".document-title")).toHaveText("Договор.pdf");
  await expect(firstObject("One")).toBeVisible();
  await expect(firstObject("Two")).toBeVisible();
});

test("reflows a paragraph on request while preserving the other column and new hard breaks", async () => {
  const field = await startDraft("Total", "BT /F1 14 Tf 24 154 Td (Total) Tj ET\n" +
    "BT /F1 14 Tf 190 154 Td (Other) Tj ET\nBT /F1 14 Tf 24 136 Td (amount) Tj ET");
  await page.getByLabel("Область правки", { exact: true }).selectOption("paragraph");
  await expect(field).toHaveValue("Total\namount");
  await button("Объединить строки").click();
  await expect(field).toHaveValue("Total amount");
  await expect(field).toBeFocused();
  await field.press("End");
  await field.press("Enter");
  await page.keyboard.insertText("2026");
  await field.press("Control+Enter");
  await expect(firstObject("Total amount")).toBeVisible();
  await expect(firstObject("2026")).toBeVisible();
  await expect(firstObject("Other")).toBeVisible();
  await expect(firstObject("amount")).toHaveCount(0);
});

test("keeps the window toolbar and the page stable across narrow and wide editing modes", async () => {
  test.slow();
  const longName = join(directory, "Соглашение об оказании услуг и выполнении проектных работ на декабрь 2026 года.pdf");
  writeFileSync(longName, createTestPdf("BT /F1 14 Tf 24 154 Td (Total) Tj ET\nBT /F1 14 Tf 24 136 Td (amount) Tj ET"));
  await selectFile(longName);
  await expect(currentCanvas()).toBeVisible();
  for (const width of [800, 960, 1280]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 650), width);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await expect.poll(() => page.locator(".workspace").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    // The window can grow a frame before the ResizeObserver updates the fitted sheet.
    const maxSheetWidth = 820;
    const pageMargins = 56;
    const available = await page.locator(".workspace").evaluate(el => el.clientWidth);
    const fitted = Math.min(maxSheetWidth, available - pageMargins);
    await expect.poll(() => firstSheet().evaluate(el => el.clientWidth)).toBe(fitted);
    const save = page.locator("header button[title*='Ctrl+S']");
    const original = await save.boundingBox();
    const sheet = await firstSheet().boundingBox();
    await expect(page.locator("header")).toHaveCSS("height", "48px");
    await button("Изменить текст").click();
    await firstObject("Total").click();
    await page.getByLabel("Область правки", { exact: true }).selectOption("paragraph");
    await expect(save).toBeVisible();
    const arrows = await page.locator(".font-tools select").evaluateAll(nodes =>
      nodes.every(el => getComputedStyle(el).backgroundImage !== "none"));
    expect(arrows).toBe(true);
    const fitsFontName = await page.getByLabel("Шрифт", { exact: true }).evaluate(el => {
      const style = getComputedStyle(el);
      const canvas = document.createElement("canvas").getContext("2d")!;
      canvas.font = style.fontSize + " " + style.fontFamily;
      const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return canvas.measureText("PDF · DejaVu Sans").width <= available;
    });
    expect(fitsFontName).toBe(true);
    expect(await save.boundingBox()).toEqual(original);
    expect(await firstSheet().boundingBox()).toEqual(sheet);
    const overlaps = await page.evaluate(() => {
      const collisions: string[] = [];
      for (const bar of document.querySelectorAll("header, .format-bar")) {
        const controls = Array.from(bar.querySelectorAll("button, input, select"));
        const rects = controls.map(el => el.getBoundingClientRect());
        const edge = bar.matches("header") ? window.innerWidth - 135 : window.innerWidth;
        rects.forEach((rect, index) => {
          if (rect.left < 0 || rect.right > edge || (index && rect.left < rects[index - 1].right - 1)) {
            collisions.push(controls[index].getAttribute("aria-label") ?? "?");
          }
        });
      }
      return collisions;
    });
    expect(overlaps).toEqual([]);
    await inlineField().press("Escape");
    await button("Завершить правку").click();
  }
});

test("resizes an active draft with the page and retains manual zoom on subsequent resizes", async () => {
  const field = await startDraft("ClearPDF native test");
  const width = async () => (await currentCanvas().boundingBox())!.width;
  const before = await width();
  const start = await field.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  const resize = (width: number) => app.evaluate(({ BrowserWindow }, w) =>
    BrowserWindow.getAllWindows()[0].setContentSize(w, 650), width);
  await resize(800);
  await expect.poll(width).toBeLessThan(before);
  await expect.poll(async () => field.evaluate(el => parseFloat(getComputedStyle(el).fontSize)))
    .toBeCloseTo(start * (await width()) / before, 1);
  await field.press("Escape");
  await button("Увеличить масштаб").click();
  const manual = await width();
  await resize(1280);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280);
  expect(await width()).toBe(manual);
  await button("По ширине").click();
  await expect.poll(width).toBeGreaterThan(manual);
  await resize(800);
  await expect.poll(width).toBeLessThan(manual);
});

test("keeps a bottom line visible when the editor window becomes shorter", async () => {
  const field = await startDraft("Total", "BT /F1 14 Tf 24 12 Td (Total) Tj ET");
  await field.fill("Total sum");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 600));
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(600);
  await expect(field).toBeInViewport({ ratio: 0.99 });
  await expect(field).toHaveValue("Total sum");
  const select = page.getByLabel("Шрифт", { exact: true });
  await expect(select.locator("option[value='original']")).toContainText("PDF");
  await expect(select).toHaveCSS("padding-right", "23px");
});

const separateLines = "BT /F1 16 Tf 24 150 Td (First) Tj ET\nBT /F1 16 Tf 24 86 Td (Second) Tj ET";

async function clickFirstPageAt(x: number, y: number) {
  const box = await firstSheet().boundingBox();
  if (!box) throw new Error("Первая страница не отображается.");
  const pageWidth = 300;
  const pageHeight = 200;
  await page.mouse.click(box.x + x * box.width / pageWidth, box.y + (pageHeight - y) * box.height / pageHeight);
}

test("frameless editing shows a text caret without a box or a resize handle", async () => {
  const field = await startDraft("First", separateLines);
  await expect(field).toBeFocused();
  const appearance = await field.evaluate(element => {
    const control = getComputedStyle(element);
    const wrapper = element.closest(".inline-edit")!;
    const pseudo = getComputedStyle(wrapper, "::before");
    return {
      border: control.borderWidth, outline: control.outlineStyle, cursor: control.cursor,
      background: control.backgroundColor, wrapper: getComputedStyle(wrapper).backgroundColor,
      frame: pseudo.borderWidth, shadow: pseudo.boxShadow,
      handles: wrapper.querySelectorAll(".resize-text").length,
    };
  });
  expect(appearance).toEqual({
    border: "0px", outline: "none", cursor: "text", background: "rgba(0, 0, 0, 0)",
    wrapper: "rgba(0, 0, 0, 0)", frame: "0px", shadow: "none", handles: 0,
  });
});

test("frameless editing commits on a single click and undoes only the last line", async () => {
  const field = await startDraft("First", separateLines);
  await field.fill("Alpha");
  await clickFirstPageAt(36, 91);
  await expect(field).toHaveValue("Second");
  await expect(field).toBeFocused();
  await field.fill("Beta");
  await clickFirstPageAt(240, 40);
  await expect(field).toHaveCount(0);
  await expect(firstObject("Alpha")).toBeVisible();
  await expect(firstObject("Beta")).toBeVisible();
  await button("Отменить").click();
  await button("Изменить текст").click();
  await expect(firstObject("Alpha")).toBeVisible();
  await expect(firstObject("Second")).toBeVisible();
  await expect(firstObject("Beta")).toHaveCount(0);
});

test("frameless editing keeps invalid input and focus when clicking a different line", async () => {
  const field = await startDraft("First", separateLines);
  await field.fill("Привет");
  const notice = page.locator(".draft-notice");
  await expect(notice).toBeVisible();
  await clickFirstPageAt(36, 91);
  await expect(field).toHaveValue("Привет");
  await expect(notice).toBeVisible();
  await expect(field).toBeFocused();
  await expect(button("Отменить")).toBeDisabled();
});


test("frameless editing moves by arrow and saves the previous line from a clean caret", async () => {
  const field = await startDraft("First", separateLines);
  await setupSave();
  await field.fill("Alpha");
  await field.press("ArrowDown");
  await expect(field).toHaveValue("Second");
  await expect(field).toBeFocused();
  await field.press("ArrowUp");
  await expect(field).toHaveValue("Alpha");
  await field.press("Control+s");
  await expect(page.locator(".document-title")).toHaveText("Правки.pdf");
  await button("Изменить текст").click();
  await expect(firstObject("Alpha")).toBeVisible();
  await expect(firstObject("Second")).toBeVisible();
});

test("frameless editing changes the wrap width without moving focus", async () => {
  const field = await startDraft("First", separateLines);
  const width = () => field.evaluate(element => element.clientWidth);
  const initial = await width();
  await field.press("Alt+ArrowRight");
  await expect.poll(width).toBeGreaterThan(initial);
  await field.press("Alt+ArrowLeft");
  await expect.poll(width).toBe(initial);
  await expect(field).toBeFocused();
});

test("caret alignment follows the PDF origin and baseline", async () => {
  const field = await startDraft("First", separateLines);
  const position = await field.evaluate(input => {
    const sheet = input.closest(".page-sheet")!.getBoundingClientRect();
    const box = input.getBoundingClientRect();
    const style = getComputedStyle(input);
    const canvas = document.createElement("canvas").getContext("2d")!;
    canvas.font = style.fontSize + " " + style.fontFamily;
    const metrics = canvas.measureText("First");
    const baseline = (parseFloat(style.lineHeight) + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
    return {
      x: box.x - sheet.x - 24 * sheet.width / 300,
      y: box.y - sheet.y + baseline - 50 * sheet.height / 200,
    };
  });
  expect(Math.abs(position.x)).toBeLessThan(1);
  expect(Math.abs(position.y)).toBeLessThan(1);
});

test("caret width roundtrip keeps the PDF font and a clean history", async () => {
  const field = await startDraft("First", separateLines);
  await field.press("Alt+ArrowRight");
  await field.press("Alt+ArrowLeft");
  await expect(page.getByLabel("Шрифт", { exact: true })).toHaveValue("original");
  await clickFirstPageAt(240, 40);
  await expect(field).toHaveCount(0);
  await expect(button("Отменить")).toBeDisabled();
});

test("caret jumps from inserted text directly to an existing line", async () => {
  writeFileSync(filePath, createTestPdf(separateLines));
  await selectFile(filePath);
  await button("Добавить текст").click();
  await firstSheet().locator(".insert-layer").waitFor();
  await clickFirstPageAt(48, 48);
  await inlineField().fill("New");
  await clickFirstPageAt(36, 91);
  await expect(inlineField()).toHaveValue("Second");
  await inlineField().press("Escape");
  await expect(firstObject("New")).toBeVisible();
});

test("caret navigates inside a wrapped line before moving to the next PDF line", async () => {
  const field = await startDraft("First", separateLines);
  await field.fill("Alpha beta gamma");
  await field.press("Control+Home");
  await field.press("ArrowDown");
  await expect(field).toHaveValue("Alpha beta gamma");
  await field.press("Control+End");
  await field.press("ArrowDown");
  await expect(field).toHaveValue("Second");
});

test("caret on a dark PDF preserves the solid background behind white letters", async () => {
  const field = await startDraft("First", "0 0 0 rg 0 0 300 200 re f\n1 1 1 rg\n" + separateLines);
  await expect(firstSheet().locator(".edit-mask")).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(field).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(field).toBeFocused();
});

test("caret undoes a previous line on Ctrl+Z from a fresh line", async () => {
  const field = await startDraft("First", separateLines);
  await field.fill("Alpha");
  await clickFirstPageAt(36, 91);
  await expect(field).toHaveValue("Second");
  await field.press("Control+z");
  await expect(field).toHaveCount(0);
  await expect(firstObject("First")).toBeVisible();
  await expect(firstObject("Alpha")).toHaveCount(0);
  await expect(button("Повторить")).toBeEnabled();
});

test("caret restores the original style after toggling bold and italic twice", async () => {
  const field = await startDraft("First", separateLines);
  for (const key of ["b", "i", "b", "i"]) await field.press("Control+" + key);
  const font = page.getByLabel("Шрифт", { exact: true });
  await expect(font).toHaveValue("original");
  await expect(button("Применить")).toBeDisabled();
  await font.selectOption("sans");
  await field.press("Control+b");
  await field.press("Control+b");
  await expect(font).toHaveValue("sans");
  await expect(button("Применить")).toBeEnabled();
});
