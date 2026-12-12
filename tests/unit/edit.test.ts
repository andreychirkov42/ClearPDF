import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { PdfDocument } from "../../electron/pdf/document";

const directory = mkdtempSync(join(tmpdir(), "clearpdf-edit-"));
const source = join(directory, "Оригинал.pdf");
const copy = join(directory, "Копия.pdf");
let pdf: PdfDocument;

beforeAll(() => {
  writeFileSync(source, createTestPdf());
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
});

afterAll(() => {
  pdf?.dispose();
  rmSync(directory, { recursive: true, force: true });
});

it("maps text to the displayed page including its rotation", () => {
  const { id } = pdf.open(source);
  const [normal] = pdf.textObjects(id, 0);
  const [rotated] = pdf.textObjects(id, 1);
  expect(normal.text).toBe("ClearPDF native test");
  expect(normal.x).toBeCloseTo(0.08, 1);
  expect(normal.y).toBeLessThan(0.4);
  expect(rotated.y).toBeCloseTo(normal.x, 3);
  expect(rotated.width).toBeCloseTo(normal.height, 3);
  expect(rotated.height).toBeCloseTo(normal.width, 3);
  expect(() => pdf.textObjects(id, 2)).toThrow();
});

it("replaces a real text object and reopens the independent copy", () => {
  const { id } = pdf.open(source);
  const [item] = pdf.textObjects(id, 0);
  const before = pdf.render(id, 0, 300);
  const info = pdf.saveEdit({ documentId: id, pageIndex: 0, index: item.index, text: "Invoice 2026" }, copy);
  expect(info.name).toBe("Копия.pdf");
  expect(() => pdf.textObjects(id, 0)).toThrow();
  expect(Buffer.from(pdf.render(info.id, 0, 300).pixels).equals(before.pixels)).toBe(false);
  const reopened = pdf.open(copy);
  expect(pdf.textObjects(reopened.id, 0).map(object => object.text)).toEqual(["Invoice 2026"]);
  expect(pdf.textObjects(reopened.id, 1)[0].text).toBe(item.text);
  expect(readFileSync(source)).toEqual(createTestPdf());
});

it("keeps the active page and disk contents intact on refusal or write failure", () => {
  const { id } = pdf.open(source);
  const edit = { documentId: id, pageIndex: 0, index: 0, text: "Short" };
  expect(() => pdf.saveEdit(edit, source)).toThrow();
  expect(() => pdf.saveEdit(edit, join(directory, "missing", "out.pdf"))).toThrow();
  expect(() => pdf.saveEdit({ ...edit, text: "W".repeat(200) }, copy)).toThrow(/помещается/);
  expect(() => pdf.saveEdit({ ...edit, index: 9 }, copy)).toThrow();
  expect(() => pdf.saveEdit({ ...edit, text: "a\0b" }, copy)).toThrow();
  expect(() => pdf.saveEdit({ ...edit, documentId: "old" }, copy)).toThrow();
  expect(pdf.textObjects(id, 0)[0].text).toBe("ClearPDF native test");
  expect(readFileSync(source)).toEqual(createTestPdf());
});

it("reads pages on demand and detects changes to the opened file before saving", () => {
  const path = join(directory, "Изменённый.pdf");
  writeFileSync(path, createTestPdf());
  const { id } = pdf.open(path);
  const bytesBefore = process.memoryUsage().arrayBuffers;
  writeFileSync(path, "changed");
  expect(() => pdf.textObjects(id, 0)).toThrow(/изменился/);
  expect(() => pdf.saveEdit({ documentId: id, index: 0, pageIndex: 0, text: "New" }, copy)).toThrow(/изменился/);
  expect(process.memoryUsage().arrayBuffers - bytesBefore).toBeLessThan(1024 * 1024);
});

it("refuses a collision with an adjacent label and skips hidden text and graphics", () => {
  const path = join(directory, "labels.pdf");
  writeFileSync(path, createTestPdf([
    "0 0 10 10 re f",
    "BT /F1 16 Tf 10 120 Td (Date) Tj ET",
    "BT /F1 16 Tf 100 120 Td (Total) Tj ET",
    "BT /F1 16 Tf 3 Tr 20 80 Td (Hidden) Tj ET",
  ].join("\n")));
  const { id } = pdf.open(path);
  const items = pdf.textObjects(id, 0);
  expect(items.map(item => item.text)).toEqual(["Date", "Total"]);
  const edit = { documentId: id, pageIndex: 0, index: items[0].index, text: "December 2026" };
  expect(() => pdf.saveEdit(edit, join(directory, "collision.pdf"))).toThrow(/перекрывает/);
  const next = pdf.saveEdit({ ...edit, text: "Time" }, join(directory, "labels2.pdf"));
  const [first, second] = pdf.textObjects(next.id, 0);
  expect([first.text, second.text]).toEqual(["Time", "Total"]);
  const final = pdf.saveEdit({ ...edit, documentId: next.id, index: second.index, text: "Price" },
    join(directory, "labels3.pdf"));
  expect(pdf.textObjects(final.id, 0).map(item => item.text)).toEqual(["Time", "Price"]);
});

it("rejects unavailable characters instead of publishing unreadable text", () => {
  const { id } = pdf.open(source);
  const edit = { documentId: id, pageIndex: 0, index: 0, text: "Москва" };
  expect(() => pdf.saveEdit(edit, join(directory, "unsupported.pdf"))).toThrow();
  expect(pdf.textObjects(id, 0)[0].text).toBe("ClearPDF native test");
});

it("skips empty text and paths on pages without editable content", () => {
  const path = join(directory, "drawing.pdf");
  writeFileSync(path, createTestPdf("20 20 10 10 re f BT /F1 16 Tf 10 120 Td (   ) Tj ET"));
  const { id } = pdf.open(path);
  expect(pdf.textObjects(id, 0)).toEqual([]);
});

it("blocks growth into a neighbour when the original boxes already touch", () => {
  const path = join(directory, "kerning.pdf");
  writeFileSync(path, createTestPdf("BT /F1 20 Tf 10 120 Td (AAA) Tj ET BT /F1 20 Tf 48 120 Td (BBB) Tj ET"));
  const { id } = pdf.open(path);
  const [left, right] = pdf.textObjects(id, 0);
  expect(left.x + left.width).toBeGreaterThan(right.x);
  const edit = { documentId: id, pageIndex: 0, index: left.index, text: "AAAAAAA" };
  expect(() => pdf.saveEdit(edit, join(directory, "kerning-copy.pdf"))).toThrow(/перекрывает/);
});
