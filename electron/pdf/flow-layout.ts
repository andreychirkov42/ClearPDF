import type { TextFormat, TextObject } from "../../shared/contracts.js";
import {
  columnRows, DESCENT_EM, fits, followers, LAST_BASELINE, TOLERANCE, type Column, type Row, type Sheet,
} from "../../shared/column.js";
import { overflowError } from "./preview.js";

export type { Sheet };

const TOP_MARGIN = 0.06;
const MAX_TOP = 0.28;
const MAX_PAGES = 32;
const BREAK_LOOKAHEAD = 2;

export interface Layout {
  sheet: Sheet;
  rows: readonly Row[];
  removed: readonly TextObject[];
}

function start(sheet: Sheet, format: TextFormat, text: string) {
  const lines = text.trim() ? text.split("\n") : [];
  const { data, removed, rows, shift, last } = columnRows(sheet, format, lines.length);
  const { first, step, em } = data;
  const added: Row[] = lines.map((line, i) => ({
    source: sheet.index, items: [], line: line.trimEnd(), baseline: first.style!.baseline + step * i, gap: step, em,
  }));
  return { data, layout: { sheet, removed, rows: [...added, ...rows] }, shift, last };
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
