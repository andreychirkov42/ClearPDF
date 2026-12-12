import { readFileSync } from "node:fs";
import type { TextEdit, TextObject } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";

const TRUE_TYPE = 2;
const CID_FONT = 1;
const TEXT_OBJECT = 1;
const FILL_TEXT = 0;
const GRID = 1_000_000;
const MAX_PAGE_OBJECTS = 100_000;
const MAX_TEXT_OBJECTS = 3000;
const MAX_TEXT_BYTES = 4098;
const EDGE_TOLERANCE = 0.001;

function project(api: PdfiumApi, page: unknown, x: number, y: number) {
  const dx = [0], dy = [0];
  if (!api.project(page, 0, 0, GRID, GRID, 0, x, y, dx, dy)) {
    throw new Error("Не удалось определить положение текста.");
  }
  return { x: dx[0] / GRID, y: dy[0] / GRID };
}

function bounds(api: PdfiumApi, page: unknown, object: unknown) {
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

function extract(api: PdfiumApi, textPage: unknown, object: unknown): string {
  const length = api.readText(object, textPage, null, 0);
  if (length <= 2 || length > MAX_TEXT_BYTES || length % 2 !== 0) return "";
  const buffer = Buffer.alloc(length);
  if (api.readText(object, textPage, buffer, length) !== length) return "";
  // PDFium can append a layout separator before the next text object.
  return buffer.toString("utf16le", 0, length - 2).trimEnd();
}

export function listText(api: PdfiumApi, page: unknown): TextObject[] {
  const count = api.countObjects(page);
  if (count < 0 || count > MAX_PAGE_OBJECTS) throw new Error("Слишком сложная страница для правки текста.");
  const textPage = api.loadText(page);
  if (!textPage) throw new Error("Не удалось прочитать текст страницы.");
  try {
    const items: TextObject[] = [];
    for (let index = 0; index < count; index++) {
      const object = api.objectAt(page, index);
      if (!object || api.objectType(object) !== TEXT_OBJECT || api.textMode(object) !== FILL_TEXT) continue;
      const text = extract(api, textPage, object);
      if (!text.trim()) continue;
      const box = bounds(api, page, object);
      if (box.width <= 0 || box.height <= 0) continue;
      if (items.length >= MAX_TEXT_OBJECTS) throw new Error("Слишком много фрагментов текста на странице.");
      items.push({ index, text, ...box });
    }
    return items;
  } finally {
    api.closeText(textPage);
  }
}

function overlapArea(a: ReturnType<typeof bounds>, b: TextObject): number {
  const horizontal = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const vertical = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, horizontal) * Math.max(0, vertical);
}

function readSubstituteFont() {
  try {
    return readFileSync(require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"));
  } catch (cause) {
    throw new Error("Не удалось прочитать шрифт DejaVu Sans.", { cause });
  }
}

function createText(api: PdfiumApi, document: unknown, source: unknown) {
  const size = [0];
  const matrix = new Float32Array(6);
  const red = [0], green = [0], blue = [0], alpha = [0];
  if (!api.fontSize(source, size) || !Number.isFinite(size[0]) || size[0] <= 0 ||
    !api.objectMatrix(source, matrix) || !matrix.every(Number.isFinite) ||
    !api.fillColor(source, red, green, blue, alpha)) {
    throw new Error("Не удалось прочитать оформление текста.");
  }
  const bytes = readSubstituteFont();
  const font = api.loadFont(document, bytes, bytes.length, TRUE_TYPE, CID_FONT);
  if (!font) throw new Error("Не удалось встроить шрифт DejaVu Sans.");
  try {
    const object = api.newText(document, font, size[0]);
    if (!object) throw new Error("Не удалось создать текстовый фрагмент.");
    if (!api.setObjectMatrix(object, matrix) || !api.setFillColor(object, red[0], green[0], blue[0], alpha[0])) {
      api.destroyObject(object);
      throw new Error("Не удалось перенести оформление текста.");
    }
    return object;
  } finally {
    api.closeFont(font);
  }
}

function substituteFont(api: PdfiumApi, page: unknown, document: unknown, index: number, source: unknown) {
  const object = createText(api, document, source);
  if (!api.insertObject(page, object, index)) throw new Error("Не удалось вставить текстовый фрагмент.");
  if (!api.removeObject(page, source)) throw new Error("Не удалось убрать исходный текст.");
  api.destroyObject(source);
  return object;
}

export function replaceText(api: PdfiumApi, page: unknown, edit: TextEdit, document: unknown) {
  const items = listText(api, page);
  const old = items.find(item => item.index === edit.index);
  if (!old) throw new Error("Выберите доступный текстовый фрагмент.");
  const source = api.objectAt(page, edit.index);
  const object = edit.substitute === true ? substituteFont(api, page, document, edit.index, source) : source;
  const bytes = Buffer.from(edit.text.trimEnd() + "\0", "utf16le");
  if (!api.setText(object, bytes)) throw new Error("Не удалось изменить текст в этом шрифте.");
  const changed = bounds(api, page, object);
  const outside = changed.x < -EDGE_TOLERANCE || changed.y < -EDGE_TOLERANCE ||
    changed.x + changed.width > 1 + EDGE_TOLERANCE || changed.y + changed.height > 1 + EDGE_TOLERANCE;
  if (outside || items.some(item => item !== old && overlapArea(changed, item) > overlapArea(old, item) + Number.EPSILON)) {
    throw new Error("Текст не помещается на странице или перекрывает соседнюю строку. Сократите его.");
  }
  if (!api.generate(page)) throw new Error("Не удалось обновить страницу.");
  return items.map(item => item === old ? edit.text.trimEnd() : item.text);
}

export function withPage<T>(api: PdfiumApi, handle: unknown, index: number, use: (page: unknown) => T) {
  const page = api.loadPage(handle, index);
  if (!page) throw new Error("Не удалось загрузить страницу.");
  try {
    return use(page);
  } finally {
    api.closePage(page);
  }
}
