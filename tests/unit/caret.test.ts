import { expect, it } from "vitest";
import type { TextObject } from "../../shared/contracts";
import { adjacentLine, characterAt, fragmentStart, textAt } from "../../src/features/document/caret";

const first = { index: 0, text: "Wide", x: 0.1, y: 0.1, width: 0.3, height: 0.03 };
const next = { ...first, index: 1, y: 0.16, width: 0.18 };
const other = { ...first, index: 2, x: 0.68, y: 0.15 };
const bottom = { ...first, index: 3, y: 0.22 };
const objects: TextObject[] = [other, bottom, next, first];

it("positions a caret by measured advances instead of character count", () => {
  const width = (s: string) => Array.from(s).reduce((sum, char) => sum + (char === "W" ? 9 : 1), 0);
  expect(characterAt("Wiii", 0.33, width)).toBe(0);
  expect(characterAt("Wiii", 0.55, width)).toBe(1);
  expect(characterAt("Wiii", 1, width)).toBe(4);
  expect(characterAt("😀Я", 0.5, width)).toBe(2);
  expect(characterAt("е\u0308т", 0.65, width)).toBe(2);
  expect(characterAt("", 0, width)).toBe(0);
});

it("finds the clicked occurrence even when text is repeated on different lines", () => {
  const block = { ...first, items: [first, next, bottom], text: "Wide Wide\nWide" };
  expect(fragmentStart(block, next)).toBe(5);
  expect(fragmentStart(block, bottom)).toBe(10);
  expect(fragmentStart(block)).toBe(0);
});

it("moves vertically within the column and excludes already edited lines", () => {
  expect(adjacentLine(objects, [first], 1, 0.25)).toEqual(next);
  expect(adjacentLine(objects, [first, next], 1, 0.25)).toEqual(bottom);
  expect(adjacentLine(objects, [bottom], -1, 0.3)).toEqual(next);
  expect(adjacentLine(objects, [bottom], 1, 0.2)).toBeUndefined();
  expect(adjacentLine(objects, [], -1, 0.2)).toBeUndefined();
  expect(adjacentLine([first, other], [first], 1, 0.24)).toBeUndefined();
});

it("chooses the fragment nearest the caret when multiple fragments share a row", () => {
  const secondWord = { ...next, index: 7, x: 0.29, width: 0.1 };
  expect(adjacentLine([...objects, secondWord], [first], 1, 0.36)).toEqual(secondWord);
  expect(textAt(objects, { x: 0.2, y: 0.17 })).toBe(next);
  expect(textAt(objects, { x: 0.5, y: 0.18 })).toBeUndefined();
});
