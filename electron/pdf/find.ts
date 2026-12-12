import type { Box } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";

const GRID = 1_000_000;
const MAX_QUERY_LENGTH = 2048;
const MAX_POSITION = 2_147_483_647;
const MAX_RECTS = 4096;
const MAX_CHARACTERS = 2_000_000;
const CASE_INSENSITIVE = 0;

type PageMatch = { index: number; length: number; boxes: Box[] };

function project(api: PdfiumApi, page: unknown, px: number, py: number) {
  const x = [0], y = [0];
  if (!api.project(page, 0, 0, GRID, GRID, 0, px, py, x, y)) {
    throw new Error("Не удалось определить положение найденного текста.");
  }
  return { x: x[0] / GRID, y: y[0] / GRID };
}

function matchBoxes(api: PdfiumApi, page: unknown, text: unknown, index: number, length: number) {
  const count = api.countRects(text, index, length);
  if (count < 0 || count > MAX_RECTS) throw new Error("Не удалось выделить найденный текст.");
  const boxes: Box[] = [];
  for (let i = 0; i < count; i++) {
    const left = [0], top = [0], right = [0], bottom = [0];
    if (!api.textRect(text, i, left, top, right, bottom) ||
      ![left[0], top[0], right[0], bottom[0]].every(Number.isFinite)) {
      throw new Error("Не удалось прочитать границы найденного текста.");
    }
    const a = project(api, page, left[0], top[0]);
    const b = project(api, page, right[0], bottom[0]);
    const x = Math.max(0, Math.min(a.x, b.x));
    const y = Math.max(0, Math.min(a.y, b.y));
    const width = Math.min(1, Math.max(a.x, b.x)) - x;
    const height = Math.min(1, Math.max(a.y, b.y)) - y;
    if (width > 0 && height > 0) boxes.push({ x, y, width, height });
  }
  return boxes;
}

function nativeMatch(api: PdfiumApi, text: unknown, query: string, start: number) {
  const pattern = Buffer.from(query + "\0", "utf16le");
  const handle = api.findStart(text, pattern, CASE_INSENSITIVE, start);
  if (!handle) throw new Error("Не удалось начать поиск по странице.");
  try {
    if (!api.findNext(handle)) return null;
    return { index: api.findIndex(handle), length: api.findLength(handle) };
  } finally {
    api.findClose(handle);
  }
}

// On Windows, PDFium's default matching may ignore case only for ASCII.
// Text offsets differ from PDFium character indices when characters are unmapped.
function unicodeMatch(api: PdfiumApi, text: unknown, query: string, start: number, count: number) {
  const buffer = Buffer.alloc((count + 1) * 2);
  const size = api.pageText(text, 0, count, buffer);
  if (size <= 0 || size > count + 1) throw new Error("Не удалось извлечь текст для поиска.");
  const content = buffer.toString("utf16le", 0, (size - 1) * 2);
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(literal.replace(/(?<=\S)\s+/g, "\\s+"), "giu");
  pattern.lastIndex = Math.max(0, api.toTextIndex(text, start));
  for (const match of content.matchAll(pattern)) {
    const index = api.toCharIndex(text, match.index);
    if (index < start) continue;
    const end = api.toCharIndex(text, match.index + match[0].length - 1);
    return { index, length: end - index + 1 };
  }
  return null;
}

function search(api: PdfiumApi, page: unknown, text: unknown, query: string, start: number): PageMatch | null {
  const count = api.countChars(text);
  if (count < 0 || count > MAX_CHARACTERS) throw new Error("Не удалось прочитать текстовый слой.");
  if (start >= count) return null;
  const native = nativeMatch(api, text, query, start);
  const folded = native?.index !== start && /[^\x00-\x7f]/u.test(query)
    ? unicodeMatch(api, text, query, start, count) : null;
  const match = folded && (!native || folded.index < native.index) ? folded : native;
  if (!match) return null;
  const { index, length } = match;
  if (index < start || length <= 0 || index + length > count) throw new Error("Недопустимый результат поиска.");
  return { index, length, boxes: matchBoxes(api, page, text, index, length) };
}

export function findOnPage(api: PdfiumApi, page: unknown, query: string, start: number): PageMatch | null {
  if (typeof query !== "string" || query.length > MAX_QUERY_LENGTH || !query.trim() || query.includes("\0")) {
    throw new Error("Проверьте текст для поиска.");
  }
  if (!Number.isInteger(start) || start < 0 || start > MAX_POSITION) {
    throw new Error("Недопустимая позиция начала поиска.");
  }
  const text = api.loadText(page);
  if (!text) throw new Error("Не удалось прочитать текст страницы.");
  try {
    return search(api, page, text, query, start);
  } finally {
    api.closeText(text);
  }
}
