import type { TextFormat, TextObject } from "../../shared/contracts.js";
import { overflowError } from "./preview.js";

const INDENT_EM = 1.4;
const PARAGRAPH_INDENT_EM = 2.6;
const WORD_GAP_EM = 1.3;
const SAME_LINE_EM = 0.18;
const PARAGRAPH_GAP_EM = 5;
const BODY_SIZE_TOLERANCE = 0.16;
const TOP_MARGIN = 0.06;
const LAST_BASELINE = 0.95;
const DESCENT_EM = 0.22;
const FOOTER_START = 0.96;
const MAX_TOP = 0.28;
const TOLERANCE = 0.00001;
const MAX_PAGES = 32;
const BREAK_LOOKAHEAD = 2;

export interface Sheet {
  index: number;
  width: number;
  height: number;
  items: readonly TextObject[];
}

interface Row {
  source: number;
  items: readonly TextObject[];
  line?: string;
  baseline: number;
  gap: number;
  em: number;
}

export interface Layout {
  sheet: Sheet;
  rows: readonly Row[];
  removed: readonly TextObject[];
}

interface Column {
  first: TextObject;
  format: TextFormat;
  step: number;
  indent: number;
  em: number;
}

const base = (item: TextObject) => item.style!.baseline;

function column(sheet: Sheet, format: TextFormat) {
  const selected = format.indices.map(i => sheet.items.find(item => item.index === i));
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

function followers(sheet: Sheet, col: Column, after = 0, excluded: readonly TextObject[] = []) {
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

function start(sheet: Sheet, format: TextFormat, text: string) {
  const { data, removed, last } = column(sheet, format);
  const { first, step, em } = data;
  const lines = text.trim() ? text.split("\n") : [];
  const added: Row[] = lines.map((line, i) => ({
    source: sheet.index, items: [], line: line.trimEnd(), baseline: base(first) + step * i, gap: step, em,
  }));
  const shift = base(first) + (lines.length - 1) * step - last;
  const below = Math.abs(shift) < TOLERANCE ? [] : followers(sheet, data, last, removed);
  const rows = [...added, ...below.map(row => ({ ...row, baseline: row.baseline + shift }))];
  return { data, layout: { sheet, removed, rows }, shift, last: below.at(-1)?.baseline ?? last };
}

function fits(row: Row) {
  return row.baseline <= LAST_BASELINE + TOLERANCE && row.baseline + DESCENT_EM * row.em <= 1;
}

function stack(rows: readonly Row[], top: number): Row[] {
  let baseline = top;
  return rows.map((row, i) => {
    if (i) baseline += row.gap;
    return { ...row, baseline };
  });
}

function pushForward(first: Layout, data: Column, next: NextPage) {
  const layouts: Layout[] = [];
  let current = first;
  while (true) {
    const split = current.rows.findIndex((row, i) => !fits(row) && !(current === first && !i &&
      row.line !== undefined && row.baseline + DESCENT_EM * row.em <= 1));
    if (split < 0) return [...layouts, current];
    if ((!split && current !== first) || layouts.length >= MAX_PAGES - 1) throw overflowError();
    const rest = current.rows.slice(split);
    layouts.push({ ...current, rows: current.rows.slice(0, split) });
    const sheet = next(current.sheet.index + 1, true);
    if (!sheet) throw overflowError();
    const existing = followers(sheet, data);
    const start = existing[0]?.baseline;
    const top = start && start <= MAX_TOP ? Math.max(start, rest[0].em) : TOP_MARGIN + rest[0].em;
    const carried = stack(rest, top);
    const below = carried.at(-1)!.baseline + data.step;
    const rows = start && start > MAX_TOP && below <= start ? carried :
      [...carried, ...stack(existing, below)];
    current = { sheet, rows, removed: [] };
  }
}

function pullBack(initial: Layout, data: Column, next: NextPage, space: number, last: number) {
  const layouts: Layout[] = [];
  let current = initial;
  let previousEnd = last;
  while (layouts.length < MAX_PAGES - 1 && previousEnd + data.step * BREAK_LOOKAHEAD >= LAST_BASELINE) {
    const sheet = next(current.sheet.index + 1, false);
    if (!sheet) break;
    const following = followers(sheet, data);
    if (!following.length || following[0].baseline > MAX_TOP) break;
    const end = current.rows.at(-1)?.baseline ?? previousEnd - space;
    const candidates = stack(following, end + data.step);
    const split = candidates.findIndex(row => !fits(row) || row.baseline - end > space + TOLERANCE);
    if (split === 0) break;
    const count = split < 0 ? candidates.length : split;
    layouts.push({ ...current, rows: [...current.rows, ...candidates.slice(0, count)] });
    const rows = stack(following.slice(count), following[0].baseline);
    current = { sheet, rows, removed: [] };
    if (!rows.length) break;
    previousEnd = following.at(-1)!.baseline;
    space = previousEnd - rows.at(-1)!.baseline;
  }
  return [...layouts, current];
}

type NextPage = (index: number, create: boolean) => Sheet | undefined;

export function paginate(sheet: Sheet, format: TextFormat, text: string, next: NextPage) {
  const { data, layout, shift, last } = start(sheet, format, text);
  if (shift < -TOLERANCE) return pullBack(layout, data, next, -shift, last);
  return pushForward(layout, data, next);
}
