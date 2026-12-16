import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";

const pageWidth = 300;
const pageHeight = 200;
const fontSize = 16;
const lineStep = fontSize * 1.25;
const topLine = 160;
const bottomLine = 14;
const tolerance = 2;
type Line = readonly [text: string, baseline: number];

let app: ElectronApplication;
let page: Page;
let directory: string;

test.beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "clearpdf-flow-"));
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

function button(name: string) {
  return page.getByRole("button", { name, exact: true });
}

function line(number: number, name: string) {
  return page.locator(`.page-sheet[data-page='${number}']`).getByRole("button", { name, exact: true });
}

async function lineTop(number: number, name: string) {
  const item = line(number, name);
  await expect(item).toBeVisible();
  return item.evaluate((element, height) => {
    const sheet = element.closest(".page-sheet")!.getBoundingClientRect();
    return (element.getBoundingClientRect().top - sheet.top) * height / sheet.height;
  }, pageHeight);
}

async function openForEditing(path: string) {
  const tabs = page.getByRole("tab");
  const before = await tabs.count();
  await app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, path);
  await button("Открыть PDF").click();
  await expect(tabs).toHaveCount(before + 1);
  await expect(page.locator(".page-sheet[data-page='1'] canvas")).toBeVisible();
  await button("Изменить текст").click();
}

async function prepare(...sheets: (readonly Line[])[]) {
  const pdf = await PDFDocument.create();
  for (const lines of sheets) {
    const sheet = pdf.addPage([pageWidth, pageHeight]);
    for (const [text, y] of lines) sheet.drawText(text, { x: 24, y, size: fontSize });
  }
  const path = join(directory, "Строки.pdf");
  writeFileSync(path, await pdf.save());
  await openForEditing(path);
}

async function appendLines(...lines: string[]) {
  const field = page.getByLabel("Текст фрагмента", { exact: true });
  await field.press("End");
  for (const text of lines) {
    await field.press("Enter");
    await page.keyboard.insertText(text);
  }
  await field.press("Control+Enter");
  await expect(field).toHaveCount(0);
}

test("pressing Enter, wrapping and changing size retain the original font in the editor and PDF", async () => {
  await prepare([["First", topLine], ["Second", topLine - lineStep]]);
  await line(1, "First").click();
  const field = page.getByLabel("Текст фрагмента", { exact: true });
  const font = page.getByLabel("Шрифт", { exact: true });
  const face = () => field.evaluate(e => getComputedStyle(e).fontFamily);
  const original = await face();
  await field.fill("A longer sequence of words that wraps");
  await expect(font).toHaveValue("original");
  expect(await face()).toEqual(original);
  await field.fill("First\nExtra");
  await expect(font).toHaveValue("original");
  await page.getByLabel("Размер шрифта", { exact: true }).fill("11");
  await expect(font).toHaveValue("original");
  expect(await face()).toEqual(original);
  await field.press("Control+Enter");
  await expect(field).toHaveCount(0);
  await line(1, "Extra").click();
  await expect(font.locator("option:checked")).toContainText("Helvetica");
  await page.getByLabel("Область правки", { exact: true }).selectOption("paragraph");
  await expect(font).toHaveValue("original");
  expect(await face()).toEqual(original);
});

test("line editing shifts the following line by one leading and supports undo and redo", async () => {
  await prepare([["First", topLine], ["Next", topLine - lineStep]]);
  const initial = await lineTop(1, "Next");
  await line(1, "First").click();
  await expect(page.getByLabel("Область правки", { exact: true })).toHaveValue("line");
  await appendLines("Middle");
  await expect(line(1, "First")).toBeVisible();
  expect(Math.abs(await lineTop(1, "Middle") - initial)).toBeLessThan(tolerance);
  const shifted = await lineTop(1, "Next");
  expect(Math.abs(shifted - initial - lineStep)).toBeLessThan(tolerance);

  await button("Отменить").click();
  await button("Изменить текст").click();
  expect(await lineTop(1, "Next")).toBeCloseTo(initial);
  await expect(line(1, "Middle")).toHaveCount(0);
  await button("Повторить").click();
  await button("Изменить текст").click();
  expect(await lineTop(1, "Next")).toBeCloseTo(shifted);
  await expect(line(1, "Middle")).toBeVisible();
});

test("overflow at the end adds a page and survives Ctrl+S and reopening", async () => {
  await prepare([["Last", bottomLine]]);
  const copy = join(directory, "Копия.pdf");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, copy);
  await line(1, "Last").click();
  await appendLines("Extra", "More");
  await expect(page.getByText(/^[12] \/ 2$/)).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.locator(".document-title")).toHaveText("Копия.pdf");
  const saved = await PDFDocument.load(readFileSync(copy));
  expect(saved.getPageCount()).toBe(2);

  await openForEditing(copy);
  await expect(line(1, "Last")).toBeVisible();
  await button("Следующая страница").click();
  const extra = await lineTop(2, "Extra");
  expect(await lineTop(2, "More")).toBeGreaterThan(extra);
  await expect(line(2, "Last")).toHaveCount(0);
});

test("explicit flow inserts overflow above existing text on page two without adding a page", async () => {
  await prepare([["Last", bottomLine]], [["Next", topLine]]);
  const initial = await lineTop(2, "Next");
  await line(1, "Last").click();
  const scope = page.getByLabel("Область правки", { exact: true });
  await expect(scope.locator("option[value='flow']")).toHaveCount(1);
  await scope.selectOption("flow");
  await appendLines("Middle");
  await expect(line(1, "Last")).toBeVisible();
  await expect(page.getByText(/^[12] \/ 2$/)).toBeVisible();
  const inserted = await lineTop(2, "Middle");
  const shifted = await lineTop(2, "Next");
  expect(Math.abs(inserted - initial)).toBeLessThan(tolerance);
  expect(Math.abs(shifted - initial - lineStep)).toBeLessThan(tolerance);
  await expect(line(1, "Middle")).toHaveCount(0);
});

test("live layout shifts a neighbour and clicking it keeps the correct caret", async () => {
  await prepare([["First", topLine], ["Next", topLine - lineStep]]);
  await line(1, "First").click();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Start\nAdded");
  await expect(page.locator(".flow-shift")).toBeVisible();
  const rect = await page.locator(".page-sheet").first().boundingBox();
  await page.mouse.click(rect!.x + 32 * rect!.width / pageWidth,
    rect!.y + (pageHeight - topLine + 2 * lineStep - 6) * rect!.height / pageHeight);
  await expect(field).toHaveValue("Next");
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect(line(1, "Added")).toBeVisible();
});

test("preview shows the continuation and can apply directly to its page", async () => {
  await prepare([["Last", bottomLine]]);
  await line(1, "Last").click();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Last\nNext");
  await button("Показать продолжение").click();
  await expect(page.locator(".flow-preview canvas")).toBeVisible();
  await expect(field).toHaveValue("Last\nNext");
  await button("Применить и перейти").click();
  await expect(line(2, "Next")).toBeInViewport();
  await expect(field).toHaveCount(0);
});

test("fixed fragment refuses overlap and leaves both lines intact on Escape", async () => {
  await prepare([["First", topLine], ["Next", topLine - lineStep]]);
  await line(1, "First").click();
  await page.getByLabel("Область правки").selectOption("fragment");
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Start\nAdded");
  await expect(page.locator(".draft-notice")).toBeVisible();
  await field.press("Escape");
  await expect(line(1, "First")).toBeVisible();
  await expect(line(1, "Next")).toBeVisible();
});

test("selecting a word in the next page preview continues typing in the moved line", async () => {
  await prepare([["Last", bottomLine]]);
  await line(1, "Last").click();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill("Last\nNext");
  await button("Показать продолжение").click();
  const preview = page.locator(".flow-preview canvas");
  await expect(preview).toBeVisible();
  const box = await preview.boundingBox();
  await page.mouse.click(box!.x + 32 * box!.width / pageWidth, box!.y + 22 * box!.height / pageHeight);
  await expect(field).toHaveValue("Next");
  await expect(field).toBeFocused();
  await field.press("End");
  await page.keyboard.insertText(" page");
  await field.press("Control+Enter");
  await expect(line(2, "Next page")).toBeVisible();
});

test("pullback from page two previews the returned text and supports a click", async () => {
  await prepare([["One", 36], ["Two", 16]], [["Tail", topLine]]);
  await line(1, "One").click();
  await page.getByLabel("Область правки").selectOption("paragraph");
  const field = page.getByLabel("Текст фрагмента");
  await expect(field).toHaveValue("One\nTwo");
  await field.fill("Short");
  await expect(page.getByText("Текст вернётся со стр. 2")).toBeVisible();
  const area = await page.locator(".page-sheet").first().boundingBox();
  await page.mouse.click(area!.x + 32 * area!.width / pageWidth, area!.y + 178 * area!.height / pageHeight);
  await expect(field).toHaveValue("Tail");
  await field.press("Escape");
  await expect(line(1, "Short")).toBeVisible();
  await expect(line(2, "Tail")).toHaveCount(0);
});

test("continuous typing wraps over multiple pages without Enter and preserves every word", async () => {
  await prepare([["Last", bottomLine]]);
  const content = Array.from({ length: 28 }, (_, i) => "Договор" + (i + 1)).join(" ");
  await line(1, "Last").click();
  const field = page.getByLabel("Текст фрагмента");
  await field.fill(content);
  // Standard Helvetica has no Cyrillic. A wrap must not silently switch families.
  await expect(page.getByLabel("Шрифт", { exact: true })).toHaveValue("original");
  await button("Выбрать DejaVu Sans").click();
  await expect(page.locator(".flow-status")).toBeVisible();
  await field.press("Control+Enter");
  await expect(field).toHaveCount(0);
  const words: string[] = [];
  for (let number = 1; number <= 5; number++) {
    const sheet = page.locator(`.page-sheet[data-page='${number}']`);
    const labels = sheet.locator(".type-hit");
    await expect(labels.first()).toBeVisible();
    words.push(...await labels.evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label")!)));
    if (await button("Следующая страница").isDisabled()) break;
    await button("Следующая страница").click();
    await expect(page.locator(`.page-sheet[data-page='${number + 1}']`)).toHaveAttribute("aria-current", "page");
  }
  expect(words.join(" ")).toBe(content);
  await button("Отменить").click();
  await button("Изменить текст").click();
  await expect(line(1, "Last")).toBeVisible();
  await expect(button("Следующая страница")).toBeDisabled();
});

test("moves neighbours in the input frame on Enter, soft wrap, continued typing and deletion", async () => {
  await prepare([["First", topLine], ["Next", topLine - lineStep]]);
  await line(1, "First").click();
  const field = page.getByLabel("Текст фрагмента");
  const frames = await field.evaluate((input: HTMLTextAreaElement, geometry) => {
    const sheet = input.closest(".page-sheet")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    const measure = (value: string) => {
      // Inspect the frame synchronously, before the next PDFium request can run.
      setValue.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const rows = Math.round(input.scrollHeight / parseFloat(getComputedStyle(input).lineHeight));
      const canvas = sheet.querySelector<HTMLCanvasElement>(".flow-shift");
      if (!canvas) return { rows, covered: false, moved: false };
      const scale = canvas.height / geometry.pageHeight;
      const x = Math.round(30 * canvas.width / geometry.pageWidth);
      const old = (geometry.pageHeight - geometry.topLine + geometry.lineStep - 6) * scale;
      const ctx = canvas.getContext("2d")!;
      const pixel = ctx.getImageData(x, Math.round(old), 1, 1).data;
      const y = old + (rows - 1) * geometry.lineStep * scale;
      const dest = ctx.getImageData(x, Math.floor(y - 4 * scale), Math.ceil(20 * scale), Math.ceil(8 * scale)).data;
      return { rows, covered: pixel[3] === 255 && pixel[0] > 240,
        moved: dest.some((byte, i) => i % 4 === 3 && byte === 255 && dest[i - 3] < 128) };
    };
    return ["First\n", "First\nMore", "First\nMore\nLast", "First\nMore", "Alpha beta gamma delta", "First"].map(measure);
  }, { pageWidth, pageHeight, topLine, lineStep });
  expect(frames.slice(0, 4).map(frame => frame.rows)).toEqual([2, 2, 3, 2]);
  expect(frames[4].rows).toBeGreaterThan(1);
  for (const frame of frames.slice(0, -1)) expect(frame).toMatchObject({ covered: true, moved: true });
  expect(frames.at(-1)).toEqual({ rows: 1, covered: false, moved: false });
  await field.press("Escape");
  await expect(line(1, "Next")).toBeVisible();
});
