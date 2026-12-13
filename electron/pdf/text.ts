import { fontError, overflowError } from "./preview.js";
import { bounds, formatBlock, loadTypeface, outsidePage, overlapArea, textStyle } from "./format.js";
import { MAX_TEXT_LENGTH, type TextEdit, type TextObject } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";

const TEXT_OBJECT = 1;
const FILL_TEXT = 0;
const MAX_PAGE_OBJECTS = 100_000;
const MAX_TEXT_OBJECTS = 3000;
// PDFium may add CR/LF and a null terminator to an extracted line.
const MAX_TEXT_BYTES = (MAX_TEXT_LENGTH + 3) * 2;

function extract(api: PdfiumApi, textPage: unknown, object: unknown): string {
  const length = api.readText(object, textPage, null, 0);
  if (length <= 2 || length > MAX_TEXT_BYTES || length % 2 !== 0) return "";
  const buffer = Buffer.alloc(length);
  if (api.readText(object, textPage, buffer, length) !== length) return "";
  // PDFium can append a layout separator before the next text object.
  return buffer.toString("utf16le", 0, length - 2).trimEnd();
}

export function listText(api: PdfiumApi, page: unknown, includeStyle = true): TextObject[] {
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
      items.push({ index, text, ...box, style: includeStyle ? textStyle(api, page, object) : undefined });
    }
    return items;
  } finally {
    api.closeText(textPage);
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
  const font = loadTypeface(api, document, { family: "sans", bold: false, italic: false });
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

export function replaceText(api: PdfiumApi, page: unknown, edit: TextEdit, document: unknown, onTight?: () => void) {
  const items = listText(api, page, !!edit.format);
  if (edit.format) return formatBlock({ api, page, document, items, format: edit.format, onTight }, edit.text);
  const old = items.find(item => item.index === edit.index);
  if (!old) throw new Error("Выберите доступный текстовый фрагмент.");
  const source = api.objectAt(page, edit.index);
  const object = edit.substitute === true ? substituteFont(api, page, document, edit.index, source) : source;
  const bytes = Buffer.from(edit.text.trimEnd() + "\0", "utf16le");
  if (!api.setText(object, bytes)) throw fontError();
  const changed = bounds(api, page, object);
  const conflict = items.find(item =>
    item !== old && overlapArea(changed, item) > overlapArea(old, item) + Number.EPSILON);
  if (outsidePage(changed) || conflict) throw overflowError(conflict);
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
