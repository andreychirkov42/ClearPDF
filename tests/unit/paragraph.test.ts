import { describe, expect, it } from "vitest";
import { isTextEdit, type TextObject, type TextFormat } from "../../shared/contracts";
import { startModel, faceName, type Draft } from "../../src/features/document/draft";
import { restyle } from "../../src/features/document/suggestions";
import { blockFor, wrapLines, joinRows } from "../../src/features/document/paragraph";

const format: TextFormat = {
  indices: [1, 2], family: "sans", color: "#0033ff", size: 12, bold: true, italic: false,
  lineHeight: 1.25, width: 0.6, align: "center",
};
const edit = { documentId: "demo", pageIndex: 0, index: 1, text: "Раз\nДва", format };

describe("editing a PDF paragraph", () => {
  it("accepts new lines, scoped deletion and insertion", () => {
    expect(isTextEdit(edit)).toBe(true);
    expect(isTextEdit({ ...edit, text: "" })).toBe(true);
    expect(isTextEdit({ ...edit, index: 0, format: { ...format, indices: [], origin: { x: 0.1, y: 0.1 } } })).toBe(true);
    expect(isTextEdit({ ...edit, format: undefined })).toBe(false);
  });

  it("rejects malformed, oversized or ambiguous requests", () => {
    for (const patch of [{ size: NaN }, { size: 999 }, { width: -1 }, { family: "unknown" },
      { lineHeight: 0 }, { indices: [] }, { indices: [2, 1] }, { indices: [1, 1] },
      { indices: [1, -2] }, { color: "red" }, { origin: { x: 0, y: 0 } }, { bold: "false" }]) {
      expect(isTextEdit({ ...edit, format: { ...format, ...patch } })).toBe(false);
    }
    for (const text of ["x".repeat(2049), "a\n".repeat(70), "null\0byte", "a\tb"]) {
      expect(isTextEdit({ ...edit, text })).toBe(false);
    }
    expect(isTextEdit({ ...edit, index: 0, format: { ...format, indices: [], origin: { x: 0.9, y: 0 } } })).toBe(false);
  });

  it("wraps words, explicit line breaks, blank lines and long tokens", () => {
    const measure = (value: string) => Array.from(value).length;
    expect(wrapLines("Слово и два\n\n123456789", 7, measure)).toEqual(["Слово и", "два", "", "1234567", "89"]);
    expect(wrapLines("👍👍👍👍👍", 3, measure)).toEqual(["👍👍👍", "👍👍"]);
    expect(wrapLines("   Текст", 10, measure)).toEqual(["   Текст"]);
    expect(wrapLines("", 10, measure)).toEqual([""]);
  });

  it("groups compatible fragments without joining distant columns or a heading", () => {
    const object = (index: number, x: number, y: number, text: string): TextObject => ({
      index, x, y, text, width: 0.1, height: 0.02,
      style: { size: 12, family: "Arial", em: 0.025, baseline: y + 0.02, horizontal: true,
        color: "#000000", bold: index === 4, italic: false },
    });
    const items = [object(0, 0.1, 0.1, "Новый"), object(1, 0.209, 0.1, "текст"),
      object(2, 0.7, 0.1, "Сумма"), object(3, 0.1, 0.132, "строка"), object(4, 0.1, 0.164, "Итого")];
    const block = blockFor(items, items[1], "paragraph", 0.75);
    expect(block.items.map(item => item.index)).toEqual([0, 1, 3]);
    expect(block.text).toBe("Новый текст\nстрока");
    expect(blockFor(items, items[1], "line", 0.75).text).toBe("Новый текст");
    expect(blockFor(items, items[1], "fragment", 0.75).text).toBe("текст");
  });
});

it("keeps a Word subset and its edited continuation in one Times New Roman paragraph", () => {
  const style = { family: "TimesNewRomanPSMT", displayFamily: "Chrome Serif", color: "#000000", size: 14.125,
    em: 0.02, baseline: 0.2, horizontal: true, bold: false, italic: false };
  const top = { x: 0.1, y: 0.18, width: 0.6, height: 0.02, index: 0, text: "непосильно,", style };
  const next = { ...top, y: 0.207, index: 1, text: "рынка ещё",
    style: { ...style, family: "Times New Roman Regular", displayFamily: "Times New Roman", baseline: 0.227 } };
  const draft = { pageWidth: 595, pageHeight: 700, target: top, items: [top, next] } as unknown as Draft;
  const model = startModel(draft, "paragraph");
  expect(faceName(model)).toBe("Times New Roman");
  expect(model.text).toBe("непосильно,\nрынка ещё");
  expect(model.format.size).toBe(14.125);
  expect(model.format.lineHeight).toBeCloseTo(1.35);
  expect(startModel(draft).format.lineHeight).toBeCloseTo(1.35);
  expect(faceName(restyle(model, { bold: true }))).toBe("Times New Roman");
  expect(faceName(restyle(model, { family: "sans" }))).toBe("Clear Sans");
});

it("joins selected lines without removing hyphens, punctuation or paragraph breaks", () => {
  expect(joinRows("  Смета  \n  на май\n2026 года")).toBe("  Смета на май 2026 года");
  expect(joinRows("северо-\nзападный\n, регион")).toBe("северо-западный, регион");
  expect(joinRows("Итого\n\nНовая\nстрока")).toBe("Итого\n\nНовая строка");
  expect(joinRows("15 000\nруб.")).toBe("15 000 руб.");
});

it("wraps extracted PDF word separators without breaking a whole word in the textarea", () => {
  const seed = { index: 0, x: 0.1, y: 0.2, width: 0.7, height: 0.02,
    text: "Слово\u00a0в\u00a0длинной\u00a0строке" };
  expect(blockFor([seed], seed, "line", 1).text).toBe("Слово в длинной строке");
  const mixed = { ...seed, text: "Текст на 20\u00a0страницах" };
  expect(blockFor([mixed], mixed, "line", 1).text).toBe(mixed.text);
});
