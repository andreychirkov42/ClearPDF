import { afterAll, beforeAll, expect, it } from "vitest";
import { resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { loadPdfium } from "../../electron/pdf/bindings";
import { listText, replaceText, withPage } from "../../electron/pdf/text";
import { serialize } from "../../electron/pdf/save";

const api = loadPdfium(resolve("vendor/pdfium/bin/pdfium.dll"));
const sample = [
  "0 0 10 10 re f",
  "BT /F1 14 Tf 10 160 Td (Before) Tj ET",
  "0.2 0.4 0.6 rg BT /F1 18 Tf 30 110 Td (Example) Tj ET",
  "BT /F1 14 Tf 60 60 Td (After) Tj ET",
].join("\n");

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

function change(bytes: Buffer, text: string, pageIndex: number) {
  return readPage(bytes, pageIndex, (page, document) => {
    const original = listText(api, page);
    const edit = { documentId: "test", pageIndex, index: original[1].index, text, substitute: true };
    const expected = replaceText(api, page, edit, document);
    return { original, expected, bytes: serialize(api, document) };
  });
}

it.each([0, 1])("replaces a text object with Cyrillic and preserves its order on page %i", pageIndex => {
  const { bytes, original, expected } = change(createTestPdf(sample), "Москва № 5", pageIndex);
  expect(expected).toEqual(["Before", "Москва № 5", "After"]);
  const items = readPage(bytes, pageIndex, page => listText(api, page));
  expect(items.map(item => item.text)).toEqual(expected);
  expect(items.some(item => item.text.includes("Example"))).toBe(false);
  expect(items[1].index).toBe(original[1].index);
  expect(items[1].x).toBeCloseTo(original[1].x, 1);
  expect(items[1].y).toBeCloseTo(original[1].y, 1);
  const untouched = readPage(bytes, 1 - pageIndex, page => listText(api, page));
  expect(untouched.map(item => item.text)).toEqual(["Before", "Example", "After"]);
});

it("keeps a substituted text editable and applies the same page overflow checks", () => {
  const first = change(createTestPdf(sample), "Первый", 0);
  const second = change(first.bytes, "Второй", 0);
  const texts = readPage(second.bytes, 0, page => listText(api, page).map(item => item.text));
  expect(texts).toEqual(["Before", "Второй", "After"]);
  expect(() => change(second.bytes, "Ш".repeat(100), 0)).toThrow(/помещается/);
});

function appearance(bytes: Buffer) {
  return readPage(bytes, 0, page => {
    const object = api.objectAt(page, 2);
    const size = [0], red = [0], green = [0], blue = [0], alpha = [0];
    const matrix = new Float32Array(6);
    expect(api.fontSize(object, size)).toBe(1);
    expect(api.objectMatrix(object, matrix)).toBe(1);
    expect(api.fillColor(object, red, green, blue, alpha)).toBe(1);
    return { size, matrix, red, green, blue, alpha };
  });
}

it("preserves fill, font size and position after embedding the substitute font", () => {
  const source = createTestPdf(sample);
  const changed = change(source, "Иркутск", 0);
  expect(appearance(changed.bytes)).toEqual(appearance(source));
});

it("does not load the alternate font unless explicitly requested", () => {
  const originalOnly = new Proxy(api, { get(target, key) {
    return key === "loadFont" ? () => { throw new Error("Unexpected font substitution"); } : Reflect.get(target, key);
  } });
  readPage(createTestPdf(sample), 0, (page, document) => {
    const edit = { documentId: "test", pageIndex: 0, index: 2, text: "Short" };
    expect(replaceText(originalOnly, page, edit, document)).toEqual(["Before", "Short", "After"]);
  });
});

it("reports native failures without publishing an incomplete replacement", () => {
  const cases = [
    ["loadText", "прочитать текст"], ["getBounds", "границы"], ["project", "положение"],
    ["fontSize", "оформление"], ["fillColor", "оформление"], ["objectMatrix", "оформление"],
    ["loadFont", "встроить"], ["newText", "создать"], ["setObjectMatrix", "перенести"],
    ["setFillColor", "перенести"], ["removeObject", "убрать"], ["setText", "изменить"],
    ["generate", "обновить"],
  ] as const;
  const edit = { documentId: "test", pageIndex: 0, index: 2, text: "Россия", substitute: true };
  for (const [name, message] of cases) {
    const failing = new Proxy(api, { get(target, key) {
      return key === name ? () => 0 : Reflect.get(target, key);
    } });
    readPage(createTestPdf(sample), 0, (page, document) => {
      expect(() => replaceText(failing, page, edit, document)).toThrow(message);
    });
  }
});
