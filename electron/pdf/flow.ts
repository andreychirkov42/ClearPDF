import type { Box, FlowMove, FlowPreview, TextEdit, TextFormat, TextObject } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";
import { bounds, createLine, lineFont, outsidePage, overlapArea, placement, project } from "./format.js";
import { paginate, type Layout, type Sheet } from "./flow-layout.js";
import { fontError, matchesText, overflowError } from "./preview.js";
import { listText, withPage } from "./text.js";

const SIZE_EPSILON = 0.01;
const POSITION_EPSILON = 0.0005;
const MAX_OBSTACLES = 5000;
const HAIRLINE = 0.0005;
const OPAQUE = 255;

interface NativeSheet extends Sheet { page: unknown }
interface Context {
  api: PdfiumApi;
  document: unknown;
  format: TextFormat;
  sheets: Map<number, NativeSheet>;
  first: TextObject;
  font?: ReturnType<typeof lineFont>;
}
interface Entry {
  text: string;
  box: Box;
  index: number;
  object?: unknown;
  append?: boolean;
}

export interface CheckedPages {
  count: number;
  pages: { index: number; items: readonly Box[]; text: string[] }[];
}

function readSheet(api: PdfiumApi, page: unknown, index: number): NativeSheet {
  const width = api.getPageWidth(page);
  const height = api.getPageHeight(page);
  if (!Number.isFinite(width + height) || width <= 0 || height <= 0 || api.pageRotation(page)) {
    throw new Error("Для переноса нужны страницы без поворота.");
  }
  return { page, width, height, index, items: listText(api, page) };
}

function loadNext(ctx: Context, initial: Sheet, index: number, create: boolean) {
  const { api, document, sheets, format } = ctx;
  if (index < api.getPageCount(document)) {
    const page = api.loadPage(document, index);
    if (!page) throw new Error("Не удалось открыть следующую страницу.");
    try {
      if (!api.pageRotation(page) && Math.abs(api.getPageWidth(page) - initial.width) < SIZE_EPSILON &&
          Math.abs(api.getPageHeight(page) - initial.height) < SIZE_EPSILON) {
        const sheet = readSheet(api, page, index);
        sheets.set(index, sheet);
        return sheet;
      }
    } finally {
      if (!sheets.has(index)) api.closePage(page);
    }
    if (format.flow !== "column") return undefined;
  }
  if (!create) return undefined;
  const page = api.newPage(document, index, initial.width, initial.height);
  if (!page) throw new Error("Не удалось добавить страницу для продолжения текста.");
  const sheet = { ...initial, page, index, items: [] };
  sheets.set(index, sheet);
  return sheet;
}

function obstacles(api: PdfiumApi, sheet: NativeSheet, affected: readonly TextObject[]) {
  const { page, items } = sheet;
  const count = api.countObjects(page);
  const annotations = api.annotationCount(page);
  if (count - items.length + annotations > MAX_OBSTACLES || annotations < 0) {
    throw new Error("Слишком сложная страница для переноса. Выберите «Фрагмент».");
  }
  const known = new Set(items.map(item => item.index));
  const result: Box[] = [];
  for (let i = 0; i < count; i++) {
    if (known.has(i)) continue;
    const object = api.objectAt(page, i);
    if (!object) throw new Error("Не удалось проверить содержимое страницы.");
    const box = bounds(api, page, object);
    result.push({ ...box, width: Math.max(HAIRLINE, box.width), height: Math.max(HAIRLINE, box.height) });
  }
  for (let i = 0; i < annotations; i++) {
    const note = api.annotationAt(page, i);
    if (!note) throw new Error("Не удалось проверить позицию аннотации.");
    try {
      const rect = new Float32Array(4);
      if (!api.annotationRect(note, rect) || !rect.every(Number.isFinite)) throw overflowError();
      const a = project(api, page, rect[0], rect[1]);
      const b = project(api, page, rect[2], rect[3]);
      const area = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
        width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
      if (affected.some(item => overlapArea(item, area) > Number.EPSILON)) {
        throw new Error("На строке есть ссылка или аннотация. Перенос изменит её привязку.");
      }
      result.push(area);
    } finally { api.closeAnnotation(note); }
  }
  return result;
}

function copyText(ctx: Context, source: unknown, text: string) {
  const { api, document } = ctx;
  const size = [0], red = [0], green = [0], blue = [0], alpha = [0];
  const face = api.textFont(source);
  if (!face || !api.fontSize(source, size) || !Number.isFinite(size[0]) || size[0] <= 0 ||
      !api.fillColor(source, red, green, blue, alpha) || alpha[0] !== OPAQUE) throw fontError();
  const copy = api.newText(document, face, size[0]);
  if (!copy) throw fontError();
  if (!api.setFillColor(copy, red[0], green[0], blue[0], alpha[0]) ||
      !api.setText(copy, Buffer.from(text + "\0", "utf16le"))) {
    api.destroyObject(copy);
    throw fontError();
  }
  return copy;
}

function moveItem(ctx: Context, dest: NativeSheet, source: number, item: TextObject, shift: number, owned: Set<unknown>) {
  const { api, document, format } = ctx;
  const old = api.objectAt(ctx.sheets.get(source)!.page, item.index);
  const matrix = new Float32Array(6);
  if (!old || !api.objectMatrix(old, matrix) || !matrix.every(Number.isFinite)) throw overflowError();
  const copy = source !== dest.index;
  const object = copy ? copyText(ctx, old, item.text) : old;
  if (copy) owned.add(object);
  const style = item.style!;
  const target = { ...item, x: style.originX ?? item.x, style: { ...style, baseline: style.baseline + shift } };
  const anchor = placement({ ...dest, api, document, format }, target);
  const updated = new Float32Array([matrix[0], matrix[1], matrix[2], matrix[3], anchor.x, anchor.baseline]);
  if (!api.setObjectMatrix(object, updated)) throw new Error("Не удалось сдвинуть строку.");
  const box = bounds(api, dest.page, object);
  if (Math.abs(box.width - item.width) > POSITION_EPSILON || Math.abs(box.x - item.x) > POSITION_EPSILON) {
    throw new Error("При переносе меняются размеры исходного текста. Выберите «Фрагмент».");
  }
  return { text: item.text, box, index: item.index, object: copy ? object : undefined, append: source > dest.index };
}

function prepareRows(ctx: Context, layout: Layout, owned: Set<unknown>) {
  const { api, format, document, first, font } = ctx;
  const dest = ctx.sheets.get(layout.sheet.index)!;
  const block = { ...dest, api, format, document };
  const entries: Entry[] = [];
  for (const row of layout.rows) {
    if (row.line) {
      const anchor = placement(block, { ...first, style: { ...first.style!, baseline: row.baseline } });
      const created = createLine(block, font!, anchor, 0, row.line);
      owned.add(created.object);
      entries.push({ ...created, index: first.index, text: row.line });
    }
    if (!row.items.length) continue;
    const shift = row.baseline - row.items[0].style!.baseline;
    for (const item of row.items) entries.push(moveItem(ctx, dest, row.source, item, shift, owned));
  }
  return entries;
}

function validate(entries: Entry[], fixed: readonly Box[]) {
  const occupied = [...fixed];
  for (const { box } of entries) {
    const conflict = occupied.find(item => overlapArea(item, box) > Number.EPSILON);
    if (outsidePage(box) || conflict) throw overflowError(conflict);
    occupied.push(box);
  }
}

function insertAt(api: PdfiumApi, page: unknown, entries: Entry[], start: number, owned: Set<unknown>) {
  for (const [i, entry] of entries.entries()) {
    owned.delete(entry.object);
    if (!api.insertObject(page, entry.object, start + i)) throw new Error("Не удалось вставить строку.");
  }
}

function updateSheet(ctx: Context, layout: Layout, layouts: Layout[], entries: Entry[], owned: Set<unknown>) {
  const { api } = ctx;
  const { index, items } = layout.sheet;
  const { page } = ctx.sheets.get(index)!;
  const outgoing = layouts.flatMap(dest => dest.rows.filter(row => row.source === index && dest !== layout)
    .flatMap(row => row.items));
  const removed = [...layout.removed, ...outgoing].sort((a, b) => b.index - a.index);
  const kept = items.filter(item => !removed.includes(item));
  const moved = new Map(entries.filter(entry => !entry.object).map(entry => [entry.index, entry]));
  const fixed = kept.filter(item => !moved.has(item.index));
  const affected = [...removed, ...kept.filter(item => moved.has(item.index))];
  for (const item of affected) {
    const path = api.clipPath(api.objectAt(page, item.index));
    if (path && api.clipCount(path) > 0) throw new Error("Перенос текста с обрезкой пока недоступен.");
  }
  const barriers = obstacles(api, ctx.sheets.get(index)!, affected);
  validate(entries, [...fixed, ...barriers]);
  for (const item of removed) {
    const object = api.objectAt(page, item.index);
    if (!object || !api.removeObject(page, object)) throw new Error("Не удалось убрать строку.");
    api.destroyObject(object);
  }
  const insert = entries.filter(entry => entry.object && !entry.append);
  const append = entries.filter(entry => entry.append);
  const anchor = layout.removed[0]?.index ?? items[0]?.index ?? Infinity;
  const start = Math.min(api.countObjects(page), anchor - removed.filter(item => item.index < anchor).length);
  insertAt(api, page, insert, start, owned);
  insertAt(api, page, append, api.countObjects(page), owned);
  if (!api.generate(page)) throw new Error("Не удалось записать перенос текста.");
  const remaining = kept.map(item => moved.get(item.index) ?? { text: item.text, box: item });
  const split = kept.filter(item => item.index < anchor).length;
  const expected = [...remaining.slice(0, split), ...insert, ...remaining.slice(split), ...append];
  return { index, text: expected.map(e => e.text), items: expected.map(e => e.box) };
}

function checkPage(api: PdfiumApi, page: unknown, expected: CheckedPages["pages"][number]) {
  const actual = listText(api, page, false);
  if (!matchesText(actual, expected.text)) throw fontError();
  const keys = ["x", "y", "width", "height"] as const;
  if (actual.some((item, i) => keys.some(key => Math.abs(item[key] - expected.items[i][key]) > POSITION_EPSILON))) {
    throw new Error("После переноса изменилась вёрстка. Правка отменена.");
  }
}

export function checkFlow(api: PdfiumApi, handle: unknown, expected: CheckedPages) {
  if (api.getPageCount(handle) !== expected.count) throw new Error("При переносе изменилось число страниц.");
  for (const page of expected.pages) withPage(api, handle, page.index, loaded => checkPage(api, loaded, page));
}

function summary(layouts: Layout[], addedPages: number, returned: Box[]): FlowPreview {
  const moves: FlowMove[] = [];
  let moved = 0;
  for (const { sheet, rows } of layouts) {
    for (const row of rows) {
      moved += row.items.length;
      if (!row.items.length || row.source !== layouts[0].sheet.index) continue;
      const shift = row.baseline - row.items[0].style!.baseline;
      for (const item of row.items) moves.push({ index: item.index, pageIndex: sheet.index, y: item.y + shift });
    }
  }
  return { moved, addedPages, moves, returned, lastPage: layouts.at(-1)!.sheet.index };
}

export function reflow(api: PdfiumApi, document: unknown, edit: TextEdit) {
  const format = edit.format!;
  const count = api.getPageCount(document);
  const page = api.loadPage(document, edit.pageIndex);
  if (!page) throw new Error("Не удалось открыть страницу для правки.");
  const sheets = new Map<number, NativeSheet>();
  const owned = new Set<unknown>();
  let font: ReturnType<typeof lineFont> | undefined;
  try {
    const initial = readSheet(api, page, edit.pageIndex);
    sheets.set(edit.pageIndex, initial);
    const first = initial.items.find(item => item.index === edit.index);
    if (!first) throw new Error("Не найден исходный текст.");
    if (edit.text.trim()) font = lineFont({ ...initial, api, document, format }, first, edit.text);
    const ctx = { api, document, format, font, first, sheets };
    const layouts = paginate(initial, format, edit.text, (index, create) => loadNext(ctx, initial, index, create));
    const entries = layouts.map(layout => prepareRows(ctx, layout, owned));
    const pages = layouts.map((layout, i) => updateSheet(ctx, layout, layouts, entries[i], owned));
    for (const expected of pages) checkPage(api, sheets.get(expected.index)!.page, expected);
    const returned = entries[0].filter(entry => entry.append).map(entry => entry.box);
    const flow = summary(layouts, api.getPageCount(document) - count, returned);
    return { expected: { count: count + flow.addedPages, pages }, flow };
  } finally {
    for (const object of owned) api.destroyObject(object);
    if (font?.isOwned) api.closeFont(font.handle);
    if (!sheets.size) api.closePage(page);
    for (const sheet of sheets.values()) api.closePage(sheet.page);
  }
}
