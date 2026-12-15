import type { FlowMove, TextFormat, TextObject } from "./contracts.js";

const INDENT_EM = 1.4;
const PARAGRAPH_INDENT_EM = 2.6;
export const WORD_GAP_EM = 0.8;
const SAME_LINE_EM = 0.18;
const PARAGRAPH_GAP_EM = 5;
const BODY_SIZE_TOLERANCE = 0.16;
export const LAST_BASELINE = 0.95;
export const DESCENT_EM = 0.22;
const FOOTER_START = 0.96;
export const TOLERANCE = 0.00001;

export interface Sheet {
  index: number;
  width: number;
  height: number;
  items: readonly TextObject[];
}

export interface Row {
  source: number;
  items: readonly TextObject[];
  line?: string;
  baseline: number;
  gap: number;
  em: number;
}

export interface Column {
  first: TextObject;
  format: TextFormat;
  step: number;
  indent: number;
  em: number;
}

const base = (item: TextObject) => item.style!.baseline;

function column(sheet: Sheet, format: TextFormat) {
  const items = new Map(sheet.items.map(item => [item.index, item]));
  const selected = format.indices.map(i => items.get(i));
  if (!selected.length || selected.some(item => !item?.style?.horizontal)) {
    throw new Error("Для переноса нужен горизонтальный текст.");
  }
  const removed = selected as TextObject[];
  const first = removed[0];
  const em = format.size / sheet.height;
  const indent = first.style!.size / sheet.width;
  const data = { first, format, step: em * format.lineHeight, indent, em };
  return { data, removed, last: Math.max(...removed.map(base)) };
}

function inColumn(items: TextObject[], { first, indent }: Column) {
  const offset = first.x - items[0].x;
  const last = items.at(-1)!;
  return Math.abs(offset) <= INDENT_EM * indent ||
    (offset > 0 && offset <= PARAGRAPH_INDENT_EM * indent && last.x + last.width >= first.x);
}

function columnSegment(row: TextObject[], col: Column) {
  const groups: TextObject[][] = [];
  for (const item of [...row].sort((a, b) => a.x - b.x)) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (!last || !group || item.x - last.x - last.width > col.indent * WORD_GAP_EM) groups.push([item]);
    else group.push(item);
  }
  const distance = (group: TextObject[]) => Math.abs(group[0].x - col.first.x);
  return groups.filter(group => inColumn(group, col)).sort((a, b) => distance(a) - distance(b)).slice(0, 1);
}

function segments(sheet: Sheet, col: Column, after: number, excluded: readonly TextObject[]) {
  const { first } = col;
  const items = sheet.items.filter(item => item.style?.horizontal && !excluded.includes(item) &&
    base(item) > after + first.style!.em * SAME_LINE_EM && base(item) < FOOTER_START)
    .sort((a, b) => base(a) - base(b));
  const groups: TextObject[][] = [];
  for (const item of items) {
    const row = groups.at(-1);
    if (row && base(item) - base(row[0]) <= first.style!.em * SAME_LINE_EM) row.push(item);
    else groups.push([item]);
  }
  return groups.flatMap(row => columnSegment(row, col));
}

export function followers(sheet: Sheet, col: Column, after = 0, excluded: readonly TextObject[] = []) {
  const rows: Row[] = [];
  const { first, format, step } = col;
  let previous = after;
  for (const items of segments(sheet, col, after, excluded)) {
    const lead = items[0];
    const em = lead.style!.em;
    const baseline = base(lead);
    const gap = previous ? baseline - previous : step;
    if (format.flow === "auto" && Math.abs(em / first.style!.em - 1) > BODY_SIZE_TOLERANCE) break;
    if (gap > PARAGRAPH_GAP_EM * Math.max(first.style!.em, em)) break;
    rows.push({ source: sheet.index, baseline, gap, em, items });
    previous = baseline;
  }
  return rows;
}

export function fits(row: Row) {
  return row.baseline <= LAST_BASELINE + TOLERANCE && row.baseline + DESCENT_EM * row.em <= 1;
}

export function columnRows(sheet: Sheet, format: TextFormat, count: number) {
  const { data, removed, last } = column(sheet, format);
  const shift = base(data.first) + (count - 1) * data.step - last;
  const below = Math.abs(shift) < TOLERANCE ? [] : followers(sheet, data, last, removed);
  const rows = below.map(row => ({ ...row, baseline: row.baseline + shift }));
  return { data, removed, rows, shift, last: below.at(-1)?.baseline ?? last };
}

// Only the current page is available during typing. PDFium resolves page breaks on the working copy.
export function draftMoves(sheet: Sheet, format: TextFormat, count: number): FlowMove[] {
  const { rows } = columnRows(sheet, format, count);
  const split = rows.findIndex(row => !fits(row));
  return rows.flatMap((row, i) => {
    const shift = row.baseline - base(row.items[0]);
    const pageIndex = split >= 0 && i >= split ? sheet.index + 1 : sheet.index;
    return row.items.map(item => ({ index: item.index, pageIndex, y: item.y + shift }));
  });
}
