import { sourceFont, type LineFont } from "./font-source.js";
import { fontError, overflowError } from "./preview.js";
import { readFileSync } from "node:fs";
import type { Box, TextFormat, TextObject, TextStyle } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";

const CLEARANCE_EM = 0.16;
const GRID = 1_000_000;
const TRUE_TYPE = 2;
const CID_FONT = 1;
const EDGE_TOLERANCE = 0.001;
const MAX_FONT_NAME_BYTES = 512;
const BOLD_WEIGHT = 600;
const ANGLE_TOLERANCE = 0.0001;
const OPAQUE = 255;

export function project(api: PdfiumApi, page: unknown, x: number, y: number) {
  const dx = [0], dy = [0];
  if (!api.project(page, 0, 0, GRID, GRID, 0, x, y, dx, dy)) {
    throw new Error("Не удалось определить положение текста.");
  }
  return { x: dx[0] / GRID, y: dy[0] / GRID };
}

export function bounds(api: PdfiumApi, page: unknown, object: unknown) {
  const left = [0], bottom = [0], right = [0], top = [0];
  if (!api.getBounds(object, left, bottom, right, top)) {
    throw new Error("Не удалось определить границы строки.");
  }
  const a = project(api, page, left[0], bottom[0]);
  const b = project(api, page, right[0], top[0]);
  return {
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
  };
}

export function overlapArea(a: Box, b: Box): number {
  const horizontal = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const vertical = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, horizontal) * Math.max(0, vertical);
}

export function outsidePage(box: Box) {
  return box.x < -EDGE_TOLERANCE || box.y < -EDGE_TOLERANCE ||
    box.x + box.width > 1 + EDGE_TOLERANCE || box.y + box.height > 1 + EDGE_TOLERANCE;
}

function readFace(api: PdfiumApi, object: unknown) {
  const font = api.textFont(object);
  if (!font) return undefined;
  const bytes = Buffer.alloc(MAX_FONT_NAME_BYTES);
  const length = api.baseName(font, bytes, bytes.length);
  const raw = length > 1 && length <= bytes.length ? bytes.toString("utf8", 0, length - 1) : "";
  const subset = raw.match(/^[A-Z]{6}\+/)?.[0];
  const name = raw.slice(subset?.length ?? 0);
  const familySize = api.familyName(font, bytes, bytes.length);
  const family = familySize > 1 && familySize <= bytes.length
    ? bytes.toString("utf8", 0, familySize - 1).replace(/^[A-Z]{6}\+/, "") : "";
  const angle = [0];
  return {
    subset, displayFamily: family || undefined,
    family: name.replace(/[-,](?:Bold|Italic|Oblique|Regular).*$/i, ""),
    bold: api.fontWeight(font) >= BOLD_WEIGHT || /bold|heavy|black/i.test(name),
    italic: /italic|oblique/i.test(name) || (!!api.fontAngle(font, angle) && angle[0] !== 0),
  };
}

export function textStyle(api: PdfiumApi, page: unknown, object: unknown): TextStyle | undefined {
  const rawSize = [0], red = [0], green = [0], blue = [0], alpha = [0];
  const matrix = new Float32Array(6);
  if (!api.objectMatrix(object, matrix) || !matrix.every(Number.isFinite) || !api.fontSize(object, rawSize) ||
    !api.fillColor(object, red, green, blue, alpha)) return undefined;
  const face = readFace(api, object);
  const [a, b, c, d, x, y] = matrix;
  const size = rawSize[0] * Math.hypot(c, d);
  const em = size / api.getPageHeight(page);
  if (!face || !Number.isFinite(em) || em <= 0) return undefined;
  const color = "#" + [red[0], green[0], blue[0]].map(value => value.toString(16).padStart(2, "0")).join("");
  const horizontal = api.pageRotation(page) === 0 && a > 0 && d > 0 && Math.abs(b / a) < ANGLE_TOLERANCE;
  const origin = project(api, page, x, y);
  return { ...face, size, em, color, horizontal, baseline: origin.y, originX: origin.x };
}

type Typeface = Pick<TextFormat, "family" | "bold" | "italic">;

export function loadTypeface(api: PdfiumApi, document: unknown, face: Typeface) {
  const name = { sans: "Sans", serif: "Serif", mono: "SansMono" }[face.family];
  const slant = face.family === "serif" ? "Italic" : "Oblique";
  const variant = (face.bold ? "Bold" : "") + (face.italic ? slant : "");
  const filename = "DejaVu" + name + (variant ? "-" + variant : "") + ".ttf";
  let bytes: Buffer;
  try {
    bytes = readFileSync(require.resolve("dejavu-fonts-ttf/ttf/" + filename));
  } catch (cause) {
    throw new Error("Не удалось прочитать шрифт DejaVu.", { cause });
  }
  const font = api.loadFont(document, bytes, bytes.length, TRUE_TYPE, CID_FONT);
  if (!font) throw new Error("Не удалось встроить шрифт DejaVu.");
  return font;
}

// A font returned by GetFont belongs to the source object. Keep it alive until
// the last new line has acquired its own reference, and never close it here.
export function lineFont(block: Block, first: TextObject | undefined, text: string): LineFont {
  const { api, page, document, format, items } = block;
  if (!format.preserveFont) return { handle: loadTypeface(api, document, format), isOwned: true };
  if (!first) throw fontError();
  return sourceFont(api, document, page, first, items, text, format);
}

interface Block {
  readonly api: PdfiumApi;
  readonly page: unknown;
  readonly document: unknown;
  readonly format: TextFormat;
  readonly items: readonly TextObject[];
  readonly onTight?: () => void;
}

export function placement({ api, page, format }: Block, first?: TextObject) {
  const originX = format.preserveFont ? first?.style?.originX : undefined;
  const x = originX ?? first?.x ?? format.origin!.x;
  const y = first?.style?.baseline ?? format.origin!.y + format.size / api.getPageHeight(page);
  const px = [0], py = [0];
  if (!api.unproject(page, 0, 0, GRID, GRID, 0, Math.round(x * GRID), Math.round(y * GRID), px, py)) {
    throw new Error("Не удалось определить позицию блока.");
  }
  const width = format.width * api.getPageWidth(page);
  if (![px[0], py[0], width].every(Number.isFinite) || width <= 0) throw new Error("Неверные размеры страницы.");
  return { x: px[0], baseline: py[0], width };
}

function positionLine(block: Block, object: unknown, anchor: ReturnType<typeof placement>, row: number, hasIndent: boolean) {
  const { api, page, format } = block;
  const left = [0], right = [0];
  if (!api.getBounds(object, left, [0], right, [0])) throw new Error("Не удалось измерить строку.");
  const start = hasIndent || (format.preserveFont && format.align === "left") ? 0 : left[0];
  const offset = (anchor.width - (right[0] - start)) * { left: 0, center: 0.5, right: 1 }[format.align];
  const x = anchor.x + offset - start;
  const y = anchor.baseline - row * format.size * format.lineHeight;
  const matrix = new Float32Array([1, 0, 0, 1, x, y]);
  if (!matrix.every(Number.isFinite) || !api.setObjectMatrix(object, matrix)) throw new Error("Не удалось разместить строку.");
  return bounds(api, page, object);
}

export function createLine(block: Block, font: LineFont, anchor: ReturnType<typeof placement>, row: number, line: string) {
  const { api, document, format } = block;
  const object = api.newText(document, font.handle, format.size);
  if (!object) throw new Error("Не удалось создать строку.");
  try {
    const color = Buffer.from(format.color.slice(1), "hex");
    if (!api.setFillColor(object, color[0], color[1], color[2], OPAQUE)) {
      throw new Error("Не удалось задать цвет строки.");
    }
    const encoded = font.useNbsp ? line.replaceAll(" ", "\u00a0") : line;
    if (!api.setText(object, Buffer.from(encoded + "\0", "utf16le"))) throw fontError();
    const box = positionLine(block, object, anchor, row, line.startsWith(" "));
    return { object, box };
  } catch (error) {
    api.destroyObject(object);
    throw error;
  }
}

function addLines(block: Block, first: TextObject | undefined, index: number, lines: string[], others: TextObject[]) {
  const { api, page, format } = block;
  const anchor = placement(block, first);
  const gap = CLEARANCE_EM * format.size / api.getPageHeight(page);
  const font = lineFont(block, first, lines.join("\n"));
  const added: Box[] = [];
  try {
    for (const [row, line] of lines.entries()) {
      if (!line) continue;
      const { object, box } = createLine(block, font, anchor, row, line);
      const conflict = others.find(other => overlapArea(box, other) > Number.EPSILON);
      if (outsidePage(box) || conflict || added.some(other => overlapArea(box, other) > Number.EPSILON)) {
        api.destroyObject(object);
        throw overflowError(conflict);
      }
      if (block.onTight) {
        const padded = { ...box, y: box.y - gap, height: box.height + 2 * gap };
        if (others.some(other => overlapArea(padded, other) > Number.EPSILON)) block.onTight();
      }
      if (!api.insertObject(page, object, index + added.length)) throw new Error("Не удалось вставить строку.");
      added.push(box);
    }
  } finally {
    if (font.isOwned) api.closeFont(font.handle);
  }
}

export function formatBlock(block: Block, text: string) {
  const { api, page, format, items } = block;
  const selected = new Set(format.indices);
  const originals = items.filter(item => selected.has(item.index));
  if (originals.length !== format.indices.length || (!originals.length && !format.origin)) {
    throw new Error("Выберите доступные фрагменты текста.");
  }
  if (api.pageRotation(page) !== 0 || originals.some(item => !item.style?.horizontal)) {
    throw new Error("Форматирование повёрнутого текста пока недоступно.");
  }
  const first = originals.find(item => item.index === format.indices[0]);
  const anchorIndex = first?.index ?? api.countObjects(page);
  const others = items.filter(item => !selected.has(item.index));
  const lines = text.split("\n").map(line => line.trimEnd());
  const removed = originals.map(item => api.objectAt(page, item.index));
  if (lines.some(Boolean)) addLines(block, first, anchorIndex, lines, others);
  for (const object of removed) {
    if (!object || !api.removeObject(page, object)) throw new Error("Не удалось убрать исходную строку.");
    api.destroyObject(object);
  }
  if (!api.generate(page)) throw new Error("Не удалось обновить страницу.");
  const before = others.filter(item => item.index < anchorIndex);
  return [...before.map(item => item.text), ...lines.filter(Boolean), ...others.slice(before.length).map(item => item.text)];
}
