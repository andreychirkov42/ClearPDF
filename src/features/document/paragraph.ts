import { windowsFamily } from "../../../shared/font-family";
import { WORD_GAP_EM } from "../../../shared/column";
import { MAX_FRAGMENTS, MAX_LINES, type Box, type TextObject } from "../../../shared/contracts";

export type Scope = "fragment" | "line" | "paragraph" | "flow";
export type Block = Box & { items: readonly TextObject[]; text: string };

const SIZE_EPSILON = 0.06;
const BASELINE_EPSILON = 0.16;
const MIN_SPACE = 0.13;
const LEFT_INDENT = 0.7;
const MIN_LEADING = 0.92;
const MAX_LEADING = 1.65;
const em = (item: TextObject) => item.style?.em || item.height;
const baseline = (item: TextObject) => item.style?.baseline ?? item.y + item.height;

function compatible(a: TextObject, b: TextObject) {
  const x = a.style;
  const y = b.style;
  if (!x?.horizontal || !y?.horizontal) return false;
  const sameFamily = x.family === y.family || (windowsFamily(x.family) ?? x.family) === (windowsFamily(y.family) ?? y.family);
  return sameFamily && x.bold === y.bold &&
    x.italic === y.italic && x.color === y.color && Math.abs(x.size - y.size) <= x.size * SIZE_EPSILON;
}

const LEADING_PRECISION = 1000;
export function sourceLeading(items: readonly TextObject[], first: TextObject, aspect: number) {
  const size = em(first);
  let nearest = Infinity;
  for (const other of items) {
    if (other === first || Math.abs(other.x - first.x) * aspect > size * LEFT_INDENT) continue;
    const distance = Math.abs(baseline(other) - baseline(first)) / size;
    if (distance < 1 || distance > MAX_LEADING || distance >= nearest) continue;
    if (compatible(first, other)) nearest = distance;
  }
  if (Number.isFinite(nearest)) return Math.round(nearest * LEADING_PRECISION) / LEADING_PRECISION;
}

function linesFor(items: readonly TextObject[], seed: TextObject, aspect: number) {
  const candidates = items.filter(item => item === seed || compatible(seed, item))
    .sort((a, b) => baseline(a) - baseline(b));
  const rows: TextObject[][] = [];
  for (const item of candidates) {
    const row = rows.at(-1);
    if (!row || baseline(item) - baseline(row[0]) > em(seed) * BASELINE_EPSILON) rows.push([item]);
    else row.push(item);
  }
  const lines: TextObject[][] = [];
  for (const row of rows) {
    let line: TextObject[] = [];
    for (const item of row.sort((a, b) => a.x - b.x)) {
      const previous = line.at(-1);
      const gap = previous && (item.x - previous.x - previous.width) * aspect / em(seed);
      if (gap === undefined || gap > WORD_GAP_EM || gap < -MIN_SPACE) {
        line = [];
        lines.push(line);
      }
      line.push(item);
    }
  }
  return lines;
}

function lineText(line: readonly TextObject[], aspect: number) {
  return line.map((item, index) => {
    const left = line[index - 1];
    if (!left) return item.text;
    const space = (item.x - left.x - left.width) * aspect > em(left) * MIN_SPACE;
    return (space && !/^\s/u.test(item.text) ? " " : "") + item.text;
  }).join("");
}

function paragraph(lines: TextObject[][], chosen: TextObject[], aspect: number) {
  const first = chosen[0];
  const column = lines.filter(([item]) => Math.abs(item.x - first.x) * aspect <= em(first) * LEFT_INDENT);
  const follows = (a: TextObject[], b: TextObject[]) => {
    const difference = (baseline(b[0]) - baseline(a[0])) / em(first);
    return difference >= MIN_LEADING && difference <= MAX_LEADING;
  };
  let start = column.indexOf(chosen);
  let end = start;
  while (start > 0 && follows(column[start - 1], column[start])) start--;
  while (end + 1 < column.length && follows(column[end], column[end + 1])) end++;
  const result = column.slice(start, end + 1);
  return result.length > MAX_LINES || result.flat().length > MAX_FRAGMENTS ? [chosen] : result;
}

// Some PDF fonts map every space to NBSP. Let the input wrap these runs at word boundaries.
function editableText(text: string) {
  return !text.includes(" ") && /\u00a0.*\u00a0/u.test(text) ? text.replaceAll("\u00a0", " ") : text;
}

export function blockFor(items: readonly TextObject[], seed: TextObject, scope: Scope, aspect: number): Block {
  if (scope === "fragment" || !seed.style?.horizontal) return { ...seed, text: editableText(seed.text), items: [seed] };
  const lines = linesFor(items, seed, aspect);
  const chosen = lines.find(line => line.includes(seed));
  if (!chosen || chosen.length > MAX_FRAGMENTS) return { ...seed, text: editableText(seed.text), items: [seed] };
  const rows = scope === "line" ? [chosen] : paragraph(lines, chosen, aspect);
  const selected = rows.flat();
  const x = Math.min(...selected.map(item => item.x));
  const y = Math.min(...selected.map(item => item.y));
  const width = Math.max(...selected.map(item => item.x + item.width)) - x;
  const height = Math.max(...selected.map(item => item.y + item.height)) - y;
  return { x, y, width, height, items: selected, text: rows.map(row => editableText(lineText(row, aspect))).join("\n") };
}

export function wrapLines(text: string, width: number, measure: (line: string) => number) {
  const result: string[] = [];
  for (const input of text.split("\n")) {
    let row = "";
    for (const token of input.match(/\s+|\S+/gu) ?? []) {
      if (row.trim() && token.trim() && measure(row + token) > width) {
        result.push(row.trimEnd());
        row = "";
      }
      if (!token.trim() || measure(row + token) <= width) {
        row += token;
        continue;
      }
      for (const char of token) {
        if (row && measure(row + char) > width) {
          result.push(row.trimEnd());
          row = "";
        }
        row += char;
      }
    }
    result.push(row.trimEnd());
  }
  return result;
}

export function joinRows(text: string) {
  const rows = text.split("\n");
  return rows.map((row, index) => {
    const next = rows[index + 1];
    const current = rows[index - 1]?.trim() ? row.trimStart() : row;
    if (next === undefined) return current;
    if (!current.trim() || !next.trim()) return current + "\n";
    const left = current.trimEnd();
    const connected = /[\p{L}\p{N}][-‐‑]$/u.test(left) || /^[,.:;!?%»)\]]/u.test(next.trimStart());
    return left + (connected ? "" : " ");
  }).join("");
}
