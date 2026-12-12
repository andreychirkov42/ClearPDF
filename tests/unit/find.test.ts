import { afterAll, beforeAll, expect, it } from "vitest";
import { resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { loadPdfium } from "../../electron/pdf/bindings";
import { findOnPage } from "../../electron/pdf/find";
import { listText, replaceText, withPage } from "../../electron/pdf/text";
import { serialize } from "../../electron/pdf/save";

const api = loadPdfium(resolve("vendor/pdfium/bin/pdfium.dll"));
const sample = createTestPdf([
  "BT /F1 14 Tf 12 160 Td (Alpha beta ALPHA) Tj ET",
  "BT /F1 14 Tf 12 120 Td (gamma) Tj ET",
  "BT /F1 14 Tf 3 Tr 30 75 Td (OCR Alpha) Tj ET",
].join("\n"));

beforeAll(() => api.initialize());
afterAll(() => api.destroy());

function readPage<T>(bytes: Buffer, index: number, use: (page: unknown, document: unknown) => T) {
  const document = api.loadDocument(bytes, bytes.length, null);
  if (!document) throw new Error("Cannot open fixture");
  try {
    return withPage(api, document, index, page => use(page, document));
  } finally {
    api.closeDocument(document);
  }
}

it("returns consecutive case-insensitive matches with zero-based offsets", () => {
  readPage(sample, 0, page => {
    const next = (start: number) => findOnPage(api, page, "alphA", start);
    const first = next(0)!;
    expect(first.index).toBe(0);
    expect(first.length).toBe(5);
    expect(first.boxes).toHaveLength(1);
    const second = next(first.index + first.length)!;
    expect(second.index).toBe(11);
    expect(second.boxes[0].x).toBeGreaterThan(first.boxes[0].x + first.boxes[0].width);
    const third = next(second.index + second.length)!;
    expect(third.index).toBeGreaterThan(second.index);
    expect(next(third.index + third.length)).toBeNull();
    expect(next(2_147_483_647)).toBeNull();
    expect(findOnPage(api, page, "not found", 0)).toBeNull();
  });
});

it("finds OCR text omitted from the editable objects and rotates its rectangles", () => {
  const match = (index: number) => readPage(sample, index, page => {
    expect(listText(api, page).some(item => item.text.includes("OCR"))).toBe(false);
    return findOnPage(api, page, "ocr alpha", 0)!;
  });
  const a = match(0).boxes[0];
  const b = match(1).boxes[0];
  expect(a.x).toBeCloseTo(0.1, 1);
  expect(a.y).toBeGreaterThan(0.5);
  expect(b.x).toBeCloseTo(1 - a.y - a.height, 4);
  expect(b.y).toBeCloseTo(a.x, 4);
  expect(b.width).toBeCloseTo(a.height, 4);
  expect(b.height).toBeCloseTo(a.width, 4);
});

it("matches a phrase across lines and returns both rectangles", () => {
  readPage(sample, 0, page => {
    const match = findOnPage(api, page, "alpha gamma", 0)!;
    expect(match.index).toBe(11);
    expect(match.boxes).toHaveLength(2);
    expect(match.boxes[0].y).toBeLessThan(match.boxes[1].y);
  });
});

it("matches Cyrillic across case changes after the file is saved and reopened", () => {
  const bytes = readPage(createTestPdf(), 0, (page, document) => {
    replaceText(api, page, { documentId: "test", pageIndex: 0, index: 0, text: "МОСКВА", substitute: true }, document);
    return serialize(api, document);
  });
  readPage(bytes, 0, page => {
    const match = findOnPage(api, page, "Москва", 0);
    expect(match).toMatchObject({ index: 0, length: 6 });
  });
});

it("handles an empty text layer and rejects unsafe native arguments", () => {
  readPage(createTestPdf("10 10 5 5 re f"), 0, page => {
    expect(findOnPage(api, page, "Label", 0)).toBeNull();
    for (const query of ["", "  ", "a\0b", "A".repeat(2049)]) {
      expect(() => findOnPage(api, page, query, 0)).toThrow();
    }
    for (const start of [-1, 1.5, 2_147_483_648, Infinity, NaN]) {
      expect(() => findOnPage(api, page, "Label", start)).toThrow();
    }
  });
});

it("finds earlier mixed-case Cyrillic before an exact-case hit and treats punctuation literally", () => {
  const bytes = readPage(createTestPdf(), 0, (page, document) => {
    replaceText(api, page, { documentId: "test", pageIndex: 0, index: 0, text: "Ёж(1) ёж(1)", substitute: true }, document);
    return serialize(api, document);
  });
  readPage(bytes, 0, page => {
    expect(findOnPage(api, page, "ёж(1)", 0)).toMatchObject({ index: 0, length: 5 });
    expect(findOnPage(api, page, "ЁЖ(1)", 5)).toMatchObject({ index: 6, length: 5 });
    expect(findOnPage(api, page, "ЁЖ(1)", 7)).toBeNull();
    expect(findOnPage(api, page, "ЁЖ.*", 0)).toBeNull();
  });
});

it("rejects native failures and invalid result ranges without leaking the search or text handle", () => {
  const cases = [
    ["loadText", 0], ["countChars", -1], ["findStart", 0], ["findIndex", -1],
    ["findLength", 0], ["findLength", 900], ["countRects", -1], ["countRects", 4097],
    ["textRect", 0], ["project", 0],
  ] as const;
  readPage(sample, 0, page => {
    for (const [name, value] of cases) {
      const closed: string[] = [];
      const failing = new Proxy(api, { get(target, key) {
        if (key === name) return () => value;
        if (key === "closeText" || key === "findClose") {
          return (handle: unknown) => { closed.push(key); target[key](handle); };
        }
        return Reflect.get(target, key);
      } });
      expect(() => findOnPage(failing, page, "Alpha", 0)).toThrow();
      const expected = name === "loadText" ? [] :
        name === "countChars" || name === "findStart" ? ["closeText"] : ["findClose", "closeText"];
      expect(closed).toEqual(expected);
    }
  });
});
