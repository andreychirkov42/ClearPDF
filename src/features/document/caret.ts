import type { Point, TextObject } from "../../../shared/contracts";
import type { Block } from "./paragraph";

export interface CaretPoint extends Point { pageIndex: number; sourceIndex?: number }
const segmenter = new Intl.Segmenter("ru", { granularity: "grapheme" });
const SAME_ROW = 0.45;

export function characterAt(text: string, fraction: number, measure: (text: string) => number) {
  if (!text || fraction <= 0) return 0;
  if (fraction >= 1) return text.length;
  const goal = measure(text) * fraction;
  const boundaries = [...segmenter.segment(text)].map(part => part.index);
  boundaries.push(text.length);
  let low = 0;
  let high = boundaries.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const left = measure(text.slice(0, boundaries[mid]));
    const right = measure(text.slice(0, boundaries[mid + 1]));
    if (goal < (left + right) / 2) high = mid;
    else low = mid + 1;
  }
  return boundaries[low];
}

export function fragmentStart(block: Block, target?: TextObject) {
  if (!target) return 0;
  let cursor = 0;
  for (const item of block.items) {
    const start = block.text.indexOf(item.text, cursor);
    if (start < 0) break;
    if (item.index === target.index) return start;
    cursor = start + item.text.length;
  }
  return 0;
}

export function textAt(items: readonly TextObject[], point: Point) {
  return items.find(item => point.x >= item.x && point.x <= item.x + item.width &&
    point.y >= item.y && point.y <= item.y + item.height);
}

const middle = (item: TextObject) => item.y + item.height / 2;

export function adjacentLine(items: readonly TextObject[], selected: readonly TextObject[], direction: 1 | -1, x: number) {
  if (!selected.length) return undefined;
  const left = Math.min(...selected.map(item => item.x));
  const right = Math.max(...selected.map(item => item.x + item.width));
  const current = Math.max(...selected.map(item => direction * middle(item)));
  const tolerance = Math.min(...selected.map(item => item.height)) * SAME_ROW;
  const rows = items.filter(item => item.x < right && item.x + item.width > left &&
    direction * middle(item) > current + tolerance && item.style?.horizontal !== false);
  const nearest = Math.min(...rows.map(item => direction * middle(item)));
  const distance = (item: TextObject) => Math.max(item.x - x, x - item.x - item.width, 0);
  return rows.filter(item => direction * middle(item) <= nearest + tolerance)
    .sort((a, b) => distance(a) - distance(b))[0];
}
