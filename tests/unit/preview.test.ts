import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { PdfDocument } from "../../electron/pdf/document";
import { matchesText } from "../../electron/pdf/preview";
import type { PdfiumApi } from "../../electron/pdf/bindings";
import type { TextFormat } from "../../shared/contracts";

it("accepts PDF space aliases, but still rejects missing letters and merged words", () => {
  const box = { index: 0, x: 0, y: 0, width: 1, height: 1 };
  const actual = [{ ...box, text: "рынка\u00a0ещё" }];
  expect(matchesText(actual, ["рынка ещё"])).toBe(true);
  expect(matchesText(actual, ["рынкаещё"])).toBe(false);
  expect(matchesText(actual, ["рынка еще"])).toBe(false);
});

const folder = mkdtempSync(join(tmpdir(), "clearpdf-preview-"));
const source = join(folder, "Черновик.pdf");
const narrow = join(folder, "Соседние строки.pdf");
const format: TextFormat = {
  indices: [0], family: "sans", bold: false, italic: false, size: 15,
  align: "left", lineHeight: 1.25, color: "#222222", width: 0.8,
};
let pdf: PdfDocument;
let api: PdfiumApi;

beforeAll(() => {
  writeFileSync(source, createTestPdf());
  writeFileSync(narrow, createTestPdf([
    "BT /F1 14 Tf 10 150 Td (Date) Tj ET",
    "BT /F1 14 Tf 90 150 Td (Total) Tj ET",
  ].join("\n")));
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  api = Reflect.get(pdf, "api");
});

afterEach(() => vi.restoreAllMocks());

afterAll(() => {
  pdf?.dispose();
  rmSync(folder, { recursive: true, force: true });
});

function draft(documentId: string, text = "Invoice") {
  return { documentId, pageIndex: 0, index: 0, text };
}

it("checks actual glyphs without saving a PDF or touching the opened document", () => {
  const { id } = pdf.open(source);
  const old = pdf.textObjects(id, 0);
  const save = vi.spyOn(api, "save");
  const close = vi.spyOn(api, "closeDocument");
  expect(pdf.preview(draft(id))).toEqual({ kind: "ok" });
  expect(pdf.preview(draft(id, "Привет"))).toEqual({ kind: "font" });
  expect(pdf.preview({ ...draft(id, "Привет"), substitute: true })).toEqual({ kind: "ok" });
  expect(pdf.preview({ ...draft(id, "Привет\nМир"), format })).toEqual({ kind: "ok" });
  expect(pdf.preview({ ...draft(id, "Слово   с пробелами"), format })).toEqual({ kind: "ok" });
  expect(pdf.preview({ ...draft(id, ""), format })).toEqual({ kind: "ok" });
  expect(save).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(6);
  expect(pdf.textObjects(id, 0)).toEqual(old);
  expect(pdf.snapshot()).toBeUndefined();
  expect(() => pdf.history(id, "undo")).toThrow();
  expect(readFileSync(source)).toEqual(createTestPdf());
});

it("distinguishes page overflow from intersections without leaking neighbour text", () => {
  const { id } = pdf.open(narrow);
  const { x, y, width, height } = pdf.textObjects(id, 0)[1];
  const collision = { kind: "overflow", conflict: { x, y, width, height } };
  expect(pdf.preview(draft(id, "December 2026"))).toEqual(collision);
  expect(pdf.preview({ ...draft(id, "Декабрь 2026"), format })).toEqual(collision);
  const plain = pdf.open(source);
  expect(pdf.preview(draft(plain.id, "W".repeat(90)))).toEqual({ kind: "overflow" });
  const insert = { ...format, indices: [], origin: { x: 0, y: 0.98 } };
  expect(pdf.preview({ ...draft(plain.id, "Строка"), format: insert })).toEqual({ kind: "overflow" });
  expect(pdf.preview(draft(plain.id))).toEqual({ kind: "ok" });
});

it("does not mutate undo or redo state while previewing edited in-memory versions", async () => {
  const { id } = pdf.open(source);
  const apply = (documentId: string, text: string) => pdf.apply({
    documentId, pageIndex: 0, change: { kind: "text", index: 0, text },
  });
  const first = await apply(id, "First");
  const second = await apply(first.id, "Second");
  pdf.history(second.id, "undo");
  const snapshot = pdf.snapshot()!;
  const bytes = Buffer.from(snapshot.bytes);
  const save = vi.spyOn(api, "save");
  expect(pdf.preview(draft(first.id, "New"))).toEqual({ kind: "ok" });
  expect(pdf.preview(draft(first.id, "Привет"))).toEqual({ kind: "font" });
  expect(pdf.preview(draft(first.id, "W".repeat(80)))).toEqual({ kind: "overflow" });
  expect(() => pdf.preview({ ...draft(first.id), index: 99 })).toThrow();
  expect(pdf.snapshot()).toEqual(snapshot);
  expect(Buffer.from(pdf.snapshot()!.bytes)).toEqual(bytes);
  expect(pdf.textObjects(first.id, 0)[0].text).toBe("First");
  expect(save).not.toHaveBeenCalled();
  expect(pdf.history(first.id, "redo").id).toBe(second.id);
  expect(pdf.history(second.id, "undo").id).toBe(first.id);
  expect(pdf.history(first.id, "undo").id).toBe(id);
});

it("validates the draft and read-only state before opening the temporary copy", () => {
  const { id } = pdf.open(source);
  const load = vi.spyOn(api, "loadCustom");
  expect(() => pdf.preview(draft("stale"))).toThrow(/закрыт/);
  expect(() => pdf.preview({ ...draft(id), pageIndex: 2 })).toThrow(/Страница/);
  expect(() => pdf.preview(draft(id, "\0"))).toThrow(/Проверьте/);
  expect(() => pdf.preview({ ...draft(id), format: { ...format, size: NaN } })).toThrow(/Проверьте/);
  vi.spyOn(api, "signatureCount").mockReturnValueOnce(1);
  expect(() => pdf.preview(draft(id))).toThrow(/просмотр/);
  vi.spyOn(api, "securityRevision").mockReturnValueOnce(4);
  expect(() => pdf.preview(draft(id))).toThrow(/просмотр/);
  expect(load).not.toHaveBeenCalled();
});

it("propagates operational failures and closes temporary PDFium handles on every path", () => {
  const { id } = pdf.open(source);
  const close = vi.spyOn(api, "closeDocument");
  vi.spyOn(api, "loadCustom").mockReturnValueOnce(null);
  expect(() => pdf.preview(draft(id))).toThrow(/копию/);
  expect(close).not.toHaveBeenCalled();
  vi.spyOn(api, "generate").mockReturnValueOnce(0);
  expect(() => pdf.preview(draft(id))).toThrow(/обновить/);
  vi.spyOn(api, "setFillColor").mockReturnValueOnce(0);
  expect(() => pdf.preview({ ...draft(id), format })).toThrow(/цвет/);
  vi.spyOn(api, "setText").mockReturnValueOnce(0);
  expect(pdf.preview(draft(id))).toEqual({ kind: "font" });
  expect(pdf.preview(draft(id))).toEqual({ kind: "ok" });
  expect(close).toHaveBeenCalledTimes(4);
});

it("rejects unavailable glyphs even with the fallback font and preserves other edit errors", () => {
  const { id } = pdf.open(source);
  expect(pdf.preview({ ...draft(id, "東京"), format })).toEqual({ kind: "font" });
  expect(() => pdf.preview({ ...draft(id), pageIndex: 1, format })).toThrow(/повёрнут/);
  expect(pdf.preview({ ...draft(id), pageIndex: 1 })).toEqual({ kind: "ok" });
  vi.spyOn(api, "setText").mockReturnValueOnce(0);
  expect(pdf.preview({ ...draft(id, "Пример"), format })).toEqual({ kind: "font" });
  expect(pdf.textObjects(id, 0)[0].text).toBe("ClearPDF native test");
});

it("reports an externally changed file before attempting a native edit", () => {
  const path = join(folder, "Внешнее изменение.pdf");
  writeFileSync(path, createTestPdf());
  const { id } = pdf.open(path);
  const load = vi.spyOn(api, "loadCustom");
  writeFileSync(path, "changed");
  expect(() => pdf.preview(draft(id))).toThrow(/изменился/);
  expect(load).not.toHaveBeenCalled();
});

it("flags a tight gap for automatic fitting but still accepts a manual size", () => {
  const path = join(folder, "Интервал.pdf");
  writeFileSync(path, createTestPdf("BT /F1 20 Tf 24 150 Td (Heading) Tj ET\n" +
    "BT /F1 12 Tf 24 122 Td (Protected) Tj ET"));
  const { id } = pdf.open(path);
  const check = (size: number) => pdf.preview({ ...draft(id, "Раздел\nСумма"), format: { ...format, size } });
  expect(check(13)).toEqual({ kind: "ok", tight: true });
  expect(check(11)).toEqual({ kind: "ok" });
  expect(check(18).kind).toBe("overflow");
});
