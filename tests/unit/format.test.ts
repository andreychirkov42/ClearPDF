import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { loadPdfium } from "../../electron/pdf/bindings";
import { replaceText, withPage } from "../../electron/pdf/text";
import { PdfDocument } from "../../electron/pdf/document";
import type { TextFormat } from "../../shared/contracts";

const folder = mkdtempSync(join(tmpdir(), "clearpdf-format-"));
const source = join(folder, "Образец.pdf");
const drawing = join(folder, "Графика.pdf");
const sample = createTestPdf([
  "0 0 10 10 re f",
  "BT /F1 14 Tf 12 175 Td (Before) Tj ET",
  "0.2 0.4 0.6 rg BT /F1 16 Tf 30 134 Td (First) Tj ET",
  "BT /F1 16 Tf 30 108 Td (Second) Tj ET",
  "BT /F1 14 Tf 30 45 Td (After) Tj ET",
].join("\n"));
const format: TextFormat = {
  indices: [2, 3], family: "serif", size: 15, bold: true, italic: true,
  color: "#cc3300", align: "left", width: 0.7, lineHeight: 1.5,
};
let pdf: PdfDocument;

beforeAll(() => {
  writeFileSync(source, sample);
  writeFileSync(drawing, createTestPdf("10 10 4 4 re f"));
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
});

afterAll(() => {
  pdf?.dispose();
  rmSync(folder, { recursive: true, force: true });
});

function apply(documentId: string, text: string, style = format, pageIndex = 0) {
  return pdf.apply({
    documentId, pageIndex, change: { kind: "text", index: style.indices[0] ?? 0, text, format: style },
  });
}

it("uses the source face for a multi-object block and reports missing glyphs without substituting", async () => {
  const { id } = pdf.open(source);
  const before = pdf.textObjects(id, 0)[1];
  const style = { ...format, preserveFont: true as const, bold: false, italic: false };
  expect(pdf.preview({ documentId: id, index: before.index, pageIndex: 0, text: "Два\nСлова", format: style }))
    .toMatchObject({ kind: "font" });
  const updated = await apply(id, "Two\nWords", style);
  const items = pdf.textObjects(updated.id, 0);
  for (const item of items.slice(1, 3)) {
    expect(item.style!.family).toBe(before.style!.family);
    expect(item.style!.originX).toBeCloseTo(before.style!.originX!, 5);
  }
});

it("reads font and baseline in page units and reports original dimensions separately from the bitmap", () => {
  const { id } = pdf.open(source);
  const old = pdf.textObjects(id, 0)[1];
  expect(old.style).toMatchObject({
    size: 16, em: 0.08, color: "#336699", bold: false, italic: false, horizontal: true,
  });
  expect(old.style!.baseline).toBeCloseTo(1 - 134 / 200, 5);
  expect(old.style!.family).toMatch(/Helvetica/i);
  expect(pdf.textObjects(id, 1)[1].style?.horizontal).toBe(false);
  expect(pdf.render(id, 1, 400)).toMatchObject({ width: 400, height: 600, pageWidth: 200, pageHeight: 300 });
});

it("replaces a block with Cyrillic and preserves its order, styling and line spacing after reopening", async () => {
  const { id } = pdf.open(source);
  const before = pdf.textObjects(id, 0);
  const changed = await apply(id, "Пример № 1\nСтрока 2\nФинал");
  const path = join(folder, "Результат.pdf");
  pdf.saveCopy(changed.id, path);
  const copy = pdf.open(path);
  const items = pdf.textObjects(copy.id, 0);
  expect(items.map(item => item.text)).toEqual(["Before", "Пример № 1", "Строка 2", "Финал", "After"]);
  expect(items[1].style).toMatchObject({ size: 15, color: "#cc3300", bold: true, italic: true, horizontal: true });
  expect(items[1].style?.family).toMatch(/Serif/i);
  expect(items[1].style!.baseline).toBeCloseTo(before[1].style!.baseline, 4);
  expect(items[2].style!.baseline - items[1].style!.baseline).toBeCloseTo(15 * 1.5 / 200, 4);
  expect(items[1].x).toBeCloseTo(before[1].x, 4);
  expect(pdf.find(copy.id, 0, "First", 0)).toBeNull();
  expect(pdf.find(copy.id, 0, "Second", 0)).toBeNull();
  expect(pdf.textObjects(copy.id, 1).map(item => item.text)).toEqual(before.map(item => item.text));
  expect(readFileSync(source)).toEqual(sample);
});

it.each(["left", "center", "right"] as const)("inserts aligned text on a textless page (%s)", async align => {
  const { id } = pdf.open(drawing);
  const origin = { x: 0.15, y: 0.1 };
  const modified = await apply(id, "Один\n\nДва", {
    ...format, indices: [], family: "mono", origin, align, color: "#123456", bold: false,
  });
  const [first, second] = pdf.textObjects(modified.id, 0);
  expect(first.style).toMatchObject({ bold: false, italic: true, color: "#123456" });
  expect(first.style!.family).toMatch(/Mono/i);
  expect(first.style!.baseline).toBeCloseTo(origin.y + format.size / 200, 4);
  expect(second.style!.baseline - first.style!.baseline).toBeCloseTo(2 * format.size * format.lineHeight / 200, 4);
  const factor = { left: 0, center: 0.5, right: 1 }[align];
  for (const item of [first, second]) {
    expect(item.x).toBeCloseTo(origin.x + factor * (format.width - item.width), 4);
  }
  expect(pdf.history(modified.id, "undo").id).toBe(id);
  expect(pdf.textObjects(id, 0)).toEqual([]);
});

it("deletes only selected fragments and keeps the remaining text editable", async () => {
  const { id } = pdf.open(source);
  const changed = await apply(id, "", { ...format, indices: [1, 3] });
  expect(pdf.textObjects(changed.id, 0).map(item => item.text)).toEqual(["First", "After"]);
  const index = pdf.textObjects(changed.id, 0)[0].index;
  const again = await apply(changed.id, "Готово", { ...format, indices: [index], family: "sans", italic: false });
  expect(pdf.textObjects(again.id, 0).map(item => item.text)).toEqual(["Готово", "After"]);
  const cleared = await apply(again.id, "", { ...format, indices: pdf.textObjects(again.id, 0).map(item => item.index) });
  expect(pdf.textObjects(cleared.id, 0)).toEqual([]);
});

it("refuses invalid targets, rotated pages, collisions and overflow without changing the open document", async () => {
  const { id } = pdf.open(source);
  const originals = pdf.textObjects(id, 0);
  await expect(apply(id, "Ошибка", { ...format, indices: [0] })).rejects.toThrow();
  await expect(apply(id, "Ошибка", { ...format, indices: [2, 9999] })).rejects.toThrow();
  await expect(apply(id, "Поворот", format, 1)).rejects.toThrow(/поворот|повёрнут/);
  await expect(apply(id, "W".repeat(90))).rejects.toThrow(/помещается/);
  await expect(apply(id, "1\n2\n3\n4\n5")).rejects.toThrow(/перекрывает/);
  await expect(apply(id, "Внизу", { ...format, indices: [], origin: { x: 0, y: 0.99 } })).rejects.toThrow(/помещается/);
  await expect(apply(id, "Москва", { ...format, indices: [], origin: { x: 0.1, y: 0.25 } })).rejects.toThrow(/перекрывает/);
  expect(pdf.textObjects(id, 0)).toEqual(originals);
});

it("extracts visible size after a matrix transformation and blocks advanced changes to tilted objects", async () => {
  const path = join(folder, "Масштаб.pdf");
  writeFileSync(path, createTestPdf([
    "BT /F1 8 Tf 2 0 0 2 30 134 Tm (Scaled) Tj ET",
    "BT /F1 14 Tf 0 1 -1 0 180 100 Tm (Tilt) Tj ET",
  ].join("\n")));
  const { id } = pdf.open(path);
  const items = pdf.textObjects(id, 0);
  expect(items[0].style).toMatchObject({ size: 16, em: 0.08, horizontal: true });
  expect(items[1].style?.horizontal).toBe(false);
  await expect(apply(id, "Текст", { ...format, indices: [1] })).rejects.toThrow(/повёрнут/);
});

it.each(["sans", "serif", "mono"] as const)("reopens normal, bold, italic and bold-italic variants of %s", async family => {
  const { id } = pdf.open(drawing);
  for (const [bold, italic] of [[false, false], [true, false], [false, true], [true, true]]) {
    const next = await apply(id, "Кириллица", { ...format, family, bold, italic, indices: [], origin: { x: 0.1, y: 0.1 } });
    const [item] = pdf.textObjects(next.id, 0);
    expect(item.text).toBe("Кириллица");
    expect(item.style).toMatchObject({ bold, italic });
    pdf.history(next.id, "undo");
  }
});

it("respects object order when the layout order of the selection differs from the PDF object order", async () => {
  const path = join(folder, "Порядок.pdf");
  writeFileSync(path, createTestPdf([
    "BT /F1 14 Tf 30 108 Td (Second) Tj ET",
    "BT /F1 14 Tf 12 175 Td (Before) Tj ET",
    "BT /F1 14 Tf 30 134 Td (First) Tj ET",
    "BT /F1 14 Tf 30 45 Td (After) Tj ET",
  ].join("\n")));
  const { id } = pdf.open(path);
  const first = await apply(id, "Правка\nТекста", { ...format, indices: [2, 0] });
  const result = pdf.textObjects(first.id, 0);
  expect(result.map(item => item.text)).toEqual(["Before", "Правка", "Текста", "After"]);
  const second = await apply(first.id, "Вновь", { ...format, indices: [result[1].index, result[2].index] });
  expect(pdf.textObjects(second.id, 0).map(item => item.text)).toEqual(["Before", "Вновь", "After"]);
});

it("rejects native failures during block creation and always releases the embedded font", () => {
  const api = loadPdfium(resolve("vendor/pdfium/bin/pdfium.dll"));
  const bytes = createTestPdf("10 10 5 5 re f");
  const style = { ...format, indices: [], origin: { x: 0.1, y: 0.1 } };
  const edit = { documentId: "test", pageIndex: 0, index: 0, text: "Новый текст", format: style };
  const errors = [
    ["unproject", "позицию"], ["getPageWidth", "размеры"], ["loadFont", "встроить"],
    ["newText", "создать"], ["setFillColor", "цвет"], ["setText", "текст"],
    ["getBounds", "измерить"], ["setObjectMatrix", "разместить"], ["generate", "обновить"],
  ] as const;
  for (const [name, message] of errors) {
    const released: string[] = [];
    const failing = new Proxy(api, { get(target, key) {
      if (key === name) return () => 0;
      if (key === "closeFont" || key === "destroyObject") {
        return (handle: unknown) => { released.push(key); target[key](handle); };
      }
      return Reflect.get(target, key);
    } });
    const handle = api.loadDocument(bytes, bytes.length, null);
    try {
      const run = () => withPage(api, handle, 0, page => replaceText(failing, page, edit, handle));
      expect(run).toThrow(message);
      const shouldReleaseFont = !["unproject", "getPageWidth", "loadFont"].includes(name);
      const shouldDestroyObject = ["setFillColor", "setText", "getBounds", "setObjectMatrix"].includes(name);
      expect(released.includes("closeFont")).toBe(shouldReleaseFont);
      expect(released.includes("destroyObject")).toBe(shouldDestroyObject);
    } finally {
      api.closeDocument(handle);
    }
  }
});

it("keeps the visual indent and verifies text despite PDFium collapsing repeated spaces", async () => {
  const { id } = pdf.open(drawing);
  const style = { ...format, indices: [], family: "mono" as const, origin: { x: 0.1, y: 0.1 } };
  const modified = await apply(id, "    One    Two\nOne Two", style);
  const [indented, plain] = pdf.textObjects(modified.id, 0);
  expect(indented.text.trim()).toBe(plain.text);
  // PDFium includes blank glyphs in the object's box. Compare the ink on each line.
  const frame = pdf.render(modified.id, 0, 300);
  const firstPixel = (top: number, bottom: number) => {
    for (let x = 0; x < frame.width; x++) {
      for (let y = top; y < bottom; y++) {
        if (frame.pixels[(frame.width * y + x) * 4 + 1] < 180) return x;
      }
    }
    throw new Error("Missing rendered line");
  };
  expect(firstPixel(20, 40) - firstPixel(43, 64)).toBeGreaterThan(30);
  expect(indented.width).toBeGreaterThan(plain.width);
});
