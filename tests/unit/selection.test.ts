import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { PdfDocument } from "../../electron/pdf/document";
import type { PdfiumApi } from "../../electron/pdf/bindings";
import type { Point } from "../../shared/contracts";

const directory = mkdtempSync(join(tmpdir(), "clearpdf-selection-"));
const source = join(directory, "Текст.pdf");
const empty = join(directory, "Графика.pdf");
const content = [
  "BT /F1 14 Tf 12 160 Td (Alpha beta) Tj ET",
  "BT /F1 14 Tf 12 120 Td (gamma) Tj ET",
  "BT /F1 14 Tf 3 Tr 30 75 Td (OCR) Tj ET",
].join("\n");
let pdf: PdfDocument;

beforeAll(() => {
  writeFileSync(source, createTestPdf(content));
  writeFileSync(empty, createTestPdf("10 10 5 5 re f"));
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
});

afterAll(() => {
  pdf?.dispose();
  rmSync(directory, { recursive: true, force: true });
});

function endpoints(id: string, pageIndex: number, word: string) {
  const box = pdf.find(id, pageIndex, word, 0)!.boxes[0];
  const point = (fraction: number) => ({
    x: box.x + box.width * (pageIndex === 0 ? fraction : 0.5),
    y: box.y + box.height * (pageIndex === 0 ? 0.5 : fraction),
  });
  return { box, from: point(0.06), to: point(0.94) };
}

it("reads page size ratios in batches including rotation and a short final batch", () => {
  const { id } = pdf.open(source);
  expect(pdf.dimensions(id, 0, 2)).toEqual([200 / 300, 300 / 200]);
  expect(pdf.dimensions(id, 1, 128)).toEqual([300 / 200]);
  expect(pdf.dimensions(id, 0, 1)).toEqual([200 / 300]);
});

it("rejects malformed ranges and stale document ids", () => {
  const { id } = pdf.open(source);
  for (const [start, count] of [[-1, 1], [1.1, 1], [2, 1], [0, 0], [0, -1], [0, 1.1], [0, 129], [0, NaN]]) {
    expect(() => pdf.dimensions(id, start, count)).toThrow();
  }
  expect(() => pdf.dimensions("old", 0, 1)).toThrow();
});

it("returns zero for individual unreadable or malformed page dimensions", () => {
  const { id } = pdf.open(source);
  const api: PdfiumApi = Reflect.get(pdf, "api");
  const actual = api.pageSize;
  const substitute = (document: unknown, index: number, size: Float32Array) => {
    if (index === 0) return 0;
    size.set([Infinity, 0]);
    return 1;
  };
  try {
    Reflect.set(api, "pageSize", substitute);
    expect(pdf.dimensions(id, 0, 2)).toEqual([0, 0]);
  } finally {
    Reflect.set(api, "pageSize", actual);
  }
  expect(pdf.dimensions(id, 0, 2)).toEqual([200 / 300, 300 / 200]);
});

it.each([0, 1])("selects visible and OCR text in both directions on page %i", pageIndex => {
  const { id } = pdf.open(source);
  for (const text of ["Alpha", "beta", "OCR"]) {
    const { box, from, to } = endpoints(id, pageIndex, text);
    expect(pdf.selection(id, pageIndex, from, to)).toEqual({ text, boxes: [box] });
    expect(pdf.selection(id, pageIndex, to, from)).toEqual({ text, boxes: [box] });
    expect(pdf.selection(id, pageIndex, from, from)?.text).toBe(text[0]);
  }
});

it("preserves line breaks and separate highlight rectangles", () => {
  const { id } = pdf.open(source);
  const { from } = endpoints(id, 0, "beta");
  const { to } = endpoints(id, 0, "gamma");
  const selected = pdf.selection(id, 0, from, to);
  expect(selected?.text).toMatch(/^beta\r?\ngamma$/u);
  expect(selected?.boxes).toHaveLength(2);
});

it("returns null for whitespace away from the text and for empty text layers", () => {
  const { id } = pdf.open(source);
  const { from } = endpoints(id, 0, "Alpha");
  const blank = { x: 1, y: 1 };
  expect(pdf.selection(id, 0, from, blank)).toBeNull();
  expect(pdf.selection(id, 0, blank, from)).toBeNull();
  expect(pdf.selection(pdf.open(empty).id, 0, from, blank)).toBeNull();
});

it("rejects malformed points before passing coordinates to native code", () => {
  const { id } = pdf.open(source);
  const { from, to } = endpoints(id, 0, "Alpha");
  const invalid = [null, undefined, {}, { x: NaN, y: 0 }, { x: 0, y: Infinity }, { x: -0.01, y: 0 },
    { x: 0, y: 1.01 }, { x: "0", y: 0 }];
  for (const point of invalid) {
    expect(() => pdf.selection(id, 0, point as Point, to)).toThrow();
    expect(() => pdf.selection(id, 0, from, point as Point)).toThrow();
  }
  expect(() => pdf.selection("old", 0, from, to)).toThrow();
  expect(() => pdf.selection(id, -1, from, to)).toThrow();
  expect(pdf.selection(id, 0, from, to)?.text).toBe("Alpha");
});
