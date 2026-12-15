import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPdf } from "../fixtures/document";

const LONG_DOCUMENT = 250;
const MAX_MOUNTED_PAGES = 12;
const MODE = "Непрерывная прокрутка";
let app: ElectronApplication;
let page: Page;
let directory: string;

test.beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "clearpdf-reading-"));
  app = await electron.launch({
    args: [".", "--user-data-dir=" + join(directory, "profile"),
      "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
    env: { ...process.env, CLEARPDF_TEST_MODE: "1" },
  });
  page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
});

test.afterEach(async () => {
  await app?.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
});

function button(name: string) {
  return page.getByRole("button", { name, exact: true });
}

function sheet(number: number) {
  return page.locator(`.page-sheet[data-page='${number}']`);
}

async function openFile(path: string) {
  const tabs = page.getByRole("tab");
  const count = await tabs.count();
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, path);
  await button("Открыть PDF").click();
  await expect(tabs).toHaveCount(count + 1);
  await expect(sheet(1).locator("canvas")).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
}

async function openBytes(bytes: Uint8Array) {
  const path = join(directory, "Чтение.pdf");
  writeFileSync(path, bytes);
  await openFile(path);
  return path;
}

async function expectPage(number: number, total: number) {
  await expect(page.locator(".page-sheet[aria-current='page']")).toHaveAttribute("data-page", String(number));
  const canvas = sheet(number).locator("canvas");
  await expect(canvas).toHaveAttribute("aria-label", `Страница ${number}`);
  await expect(canvas).toBeInViewport();
  await expect(button(`${number} / ${total}`)).toBeVisible();
  const thumb = button("Перейти на страницу " + number);
  await expect(thumb).toHaveAttribute("aria-current", "true");
  await expect(thumb).toBeInViewport();
  await expect(page.locator(".thumbs button[aria-current=true]")).toHaveCount(1);
  await expect(page.getByRole("status")).toHaveCount(0);
}

test("scrolling the document updates the page counter and thumbnail in both directions", async () => {
  await openBytes(createTestPdf());
  await expect(button(MODE)).toHaveAttribute("aria-pressed", "true");
  await expectPage(1, 2);
  const height = await sheet(1).locator("canvas").evaluate(canvas => canvas.clientHeight);
  await page.locator(".workspace").hover();
  await page.mouse.wheel(0, height);
  await expectPage(2, 2);
  await page.mouse.wheel(0, -height);
  await expectPage(1, 2);
  await button("Перейти на страницу 2").click();
  await expectPage(2, 2);
});

test("switches between continuous and single-page reading without losing keyboard navigation", async () => {
  await openBytes(createTestPdf());
  await page.keyboard.press("PageDown");
  await expectPage(2, 2);
  await button(MODE).click();
  await expect(button(MODE)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".page-sheet")).toHaveCount(1);
  await expectPage(2, 2);
  await page.keyboard.press("PageUp");
  await expectPage(1, 2);
  await expect(sheet(2)).toHaveCount(0);
  await button(MODE).click();
  await expect(button(MODE)).toHaveAttribute("aria-pressed", "true");
  await expectPage(1, 2);
  await expect(sheet(2).locator("canvas")).toBeInViewport();
});

test("renders a bounded window of sheets at the beginning, middle and end of a long PDF", async () => {
  const document = await PDFDocument.create();
  for (let index = 0; index < LONG_DOCUMENT; index++) document.addPage([600, 800]);
  await openBytes(await document.save());
  const checkWindow = async (number: number) => {
    await expectPage(number, LONG_DOCUMENT);
    await expect.poll(() => page.locator(".page-sheet").count()).toBeLessThanOrEqual(MAX_MOUNTED_PAGES);
    await expect.poll(() => page.locator(".workspace canvas").count()).toBeLessThanOrEqual(MAX_MOUNTED_PAGES);
  };
  await checkWindow(1);
  const middle = Math.floor(LONG_DOCUMENT / 2);
  await button("1 / " + LONG_DOCUMENT).click();
  await page.getByLabel("Номер страницы").fill(String(middle));
  await page.keyboard.press("Enter");
  await checkWindow(middle);
  await expect(sheet(1)).toHaveCount(0);
  await page.keyboard.press("End");
  await checkWindow(LONG_DOCUMENT);
  await expect(sheet(middle)).toHaveCount(0);
  await page.keyboard.press("Home");
  await checkWindow(1);
  await expect(sheet(LONG_DOCUMENT)).toHaveCount(0);
});

test("edits only the second of two simultaneously visible sheets and reopens the saved PDF", async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const text of ["First sheet", "Second sheet"]) {
    document.addPage([600, 145]).drawText(text, { x: 45, y: 65, size: 22, font });
  }
  const bytes = await document.save();
  const original = await openBytes(bytes);
  const target = join(directory, "Изменено.pdf");
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, target);
  await expect(sheet(1)).toBeInViewport({ ratio: 0.95 });
  await expect(sheet(2)).toBeInViewport({ ratio: 0.95 });
  const object = (number: number, name: string) => sheet(number).getByRole("button", { name, exact: true });
  await button("Изменить текст").click();
  await expect(object(1, "First sheet")).toBeVisible();
  await object(2, "Second sheet").click();
  const field = page.locator("textarea[aria-label='Текст фрагмента']");
  await expect(field).toHaveValue("Second sheet");
  await expect(page.locator(".format-bar")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await field.fill("Edited sheet");
  await button("Применить").click();
  await expect(button("Отменить")).toBeEnabled();
  await expect(button("Завершить правку")).toHaveAttribute("aria-pressed", "true");
  await expect(object(2, "Edited sheet")).toBeVisible();
  await button("Сохранить PDF").click();
  await expect(page.locator(".document-title")).toHaveText("Изменено.pdf");
  expect(readFileSync(original).equals(bytes)).toBe(true);
  await openFile(target);
  await button("Изменить текст").click();
  await expect(object(1, "First sheet")).toBeVisible();
  await expect(object(2, "Edited sheet")).toBeVisible();
  await expect(object(2, "Second sheet")).toHaveCount(0);
});

test("dragging across PDF text in reading mode shows a selection and copy action", async () => {
  await openBytes(createTestPdf());
  await expect(button("Просмотр")).toHaveAttribute("aria-pressed", "true");
  const selection = sheet(1).locator(".selection-box");
  await expect(selection).toHaveCount(0);
  await expect(button("Копировать текст")).toHaveCount(0);
  const canvas = await sheet(1).locator("canvas").boundingBox();
  if (!canvas) throw new Error("Не видна страница для выделения текста");
  // The fixture uses a 20 pt font with its baseline 120 pt up a 200 pt page.
  const baseline = canvas.y + canvas.height * 0.365;
  await page.mouse.move(canvas.x + canvas.width * 0.1, baseline);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.55, baseline, { steps: 12 });
  await page.mouse.up();
  await expect(selection.first()).toBeVisible();
  await expect(sheet(2).locator(".selection-box")).toHaveCount(0);
  await expect(button("Копировать текст")).toBeVisible();
  await expect(button("Копировать текст")).toBeEnabled();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text: string) => {
        document.documentElement.dataset.lastCopy = text;
      },
    } });
  });
  await page.keyboard.press("Control+c");
  await expect(page.locator("html")).toHaveAttribute("data-last-copy", /learPDF native/);
  await page.evaluate(() => { delete document.documentElement.dataset.lastCopy; });
  await button("Копировать текст").click();
  await expect(page.locator("html")).toHaveAttribute("data-last-copy", /learPDF native/);
  await page.keyboard.press("Escape");
  await expect(selection).toHaveCount(0);
});

test("Ctrl and wheel zoom around the pointer on the second sheet", async () => {
  await openBytes(createTestPdf());
  await page.keyboard.press("PageDown");
  await expectPage(2, 2);
  const target = sheet(2);
  const anchor = { x: 725, y: 430 };
  const measure = async () => {
    const rect = await target.boundingBox();
    if (!rect) throw new Error("Не видна страница для проверки масштаба");
    return { x: (anchor.x - rect.x) / rect.width, y: (anchor.y - rect.y) / rect.height };
  };
  const before = await measure();
  await page.mouse.move(anchor.x, anchor.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await expect(button("125%")).toBeVisible();
  await expectPage(2, 2);
  const after = await measure();
  expect(after.y).toBeCloseTo(before.y, 2);
  expect(after.x).toBeCloseTo(before.x, 2);
});

test("resolves real dimensions after jumping over a block of pages", async () => {
  const pdf = await PDFDocument.create();
  for (let n = 0; n < 100; n++) pdf.addPage([600, n % 2 ? 300 : 800]);
  await openBytes(await pdf.save());
  for (const number of [2, 70, 40]) {
    const current = page.locator(".navigation button[title='Перейти на страницу']");
    await current.click();
    await page.getByLabel("Номер страницы").fill(String(number));
    await page.keyboard.press("Enter");
    await expectPage(number, 100);
    await expect.poll(() => sheet(number).evaluate(element => element.clientHeight / element.clientWidth))
      .toBeCloseTo(0.5, 2);
  }
});

test("scrolls during a draft, keeping its caret and the new viewport on Escape", async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 0; n < 8; n++) pdf.addPage([600, 800]).drawText("Draft", { x: 45, y: 680, size: 20, font });
  await openBytes(await pdf.save());
  await button("Изменить текст").click();
  await sheet(1).getByRole("button", { name: "Draft" }).click();
  const field = page.locator("textarea[aria-label='Текст фрагмента']");
  await field.fill("Not applied yet");
  const workspace = page.locator(".workspace");
  await field.hover();
  await page.mouse.wheel(0, 4800);
  await expect(sheet(5)).toBeInViewport();
  await expect(sheet(1)).not.toBeInViewport();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Not applied yet");
  const scrolled = await workspace.evaluate(el => el.scrollTop);
  await page.keyboard.press("Escape");
  await expectPage(5, 8);
  expect(await workspace.evaluate(el => el.scrollTop)).toBe(scrolled);
  await expect(field).toHaveCount(0);
  await expect(page.locator(".format-bar")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button("Отменить")).toBeDisabled();
});

test("fit width toggles back to the previous manual zoom", async () => {
  await openBytes(createTestPdf());
  await button("Увеличить масштаб").click();
  await expect(button("125%")).toBeVisible();
  const fit = button("По ширине");
  const width = () => sheet(1).evaluate(el => el.clientWidth);
  const manual = await width();
  await fit.click();
  await expect(fit).toHaveAttribute("aria-pressed", "true");
  await expect.poll(width).not.toBe(manual);
  await fit.click();
  await expect(fit).toHaveAttribute("aria-pressed", "false");
  await expect.poll(width).toBe(manual);
  await expect(button("125%")).toBeVisible();
});

test("repaints edit and undo in place without dropping the canvas or changing zoom", async () => {
  await openBytes(createTestPdf("BT /F1 14 Tf 24 120 Td (First) Tj ET"));
  await button("По ширине").click();
  await button("Изменить текст").click();
  const canvas = sheet(1).locator("canvas[aria-label]");
  await expect(page.getByRole("status")).toHaveCount(0);
  const initial = await canvas.evaluate(el => {
    el.dataset.initialCanvas = "yes";
    return { width: el.clientWidth, top: el.getBoundingClientRect().top };
  });
  const stable = async () => {
    await expect(canvas).toHaveAttribute("data-initial-canvas", "yes");
    expect(await canvas.evaluate(el => ({
      width: el.clientWidth, top: el.getBoundingClientRect().top,
    }))).toEqual(initial);
  };
  await sheet(1).getByRole("button", { name: "First" }).click();
  await stable();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Other");
  await field.press("Control+Enter");
  await expect(sheet(1).getByRole("button", { name: "Other" })).toBeVisible();
  await stable();
  await button("Отменить").click();
  await expect(button("Повторить")).toBeEnabled();
  await button("Изменить текст").click();
  await expect(sheet(1).getByRole("button", { name: "First" })).toBeVisible();
  await stable();
});

test("grabbing a scrollbar does not submit the open draft", async () => {
  await openBytes(createTestPdf());
  await button("Изменить текст").click();
  await sheet(1).getByRole("button", { name: "ClearPDF native test" }).click();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Pending");
  const browserHandlesDrag = await page.locator(".workspace").evaluate(node => {
    const rect = node.getBoundingClientRect();
    return node.dispatchEvent(new MouseEvent("mousedown", {
      bubbles: true, cancelable: true, clientX: rect.left + node.clientWidth, clientY: rect.top + 10,
    }));
  });
  expect(browserHandlesDrag).toBe(true);
  await expect(field).toHaveValue("Pending");
  await field.press("Escape");
});

test("restores manual zoom and both scroll offsets when returning to a tab", async () => {
  await openBytes(createTestPdf());
  await button("Увеличить масштаб").click();
  await button("Увеличить масштаб").click();
  await expect(button("150%")).toBeVisible();
  const workspace = page.locator(".workspace");
  await workspace.evaluate(node => node.scrollTo(68, 420));
  const offsets = () => workspace.evaluate(node => [node.scrollLeft, node.scrollTop]);
  await expect.poll(offsets).toEqual([68, 420]);
  const path = join(directory, "Сосед.pdf");
  writeFileSync(path, createTestPdf());
  await openFile(path);
  await expect(page.getByRole("tab", { name: "Сосед.pdf" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Чтение.pdf" }).click();
  await expect(button("150%")).toBeVisible();
  await expect.poll(offsets).toEqual([68, 420]);
});
