const MARGIN = 24;
const GAP = 18;
const A4_RATIO = Math.SQRT2;
export const MAX_RATIO = 1000;
const MAX_MOUNTED = 24;
const PREFETCH = 0.65;
const READING_POINT = 0.35;
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_WIDTH = 4096;
export const MAX_HEIGHT = 30_000_000;
export const MAX_PAGES = 10_000;
export const PAGE_WIDTH = 820;
export const pageTop = (layout: Layout, index: number) => layout.tops[index] - MARGIN;

export interface Layout {
  readonly tops: readonly number[];
  readonly heights: readonly number[];
  readonly height: number;
  readonly width: number;
}

export function buildLayout(ratios: readonly number[], width: number): Layout {
  const tops: number[] = [];
  const heights: number[] = [];
  let y = MARGIN;
  for (const ratio of ratios) {
    const safe = ratio > 0 && ratio <= MAX_RATIO ? ratio : A4_RATIO;
    const height = Math.max(1, Math.round(width * safe));
    heights.push(height);
    tops.push(y);
    y += height + GAP;
  }
  return { tops, heights, height: y - GAP + MARGIN, width };
}

function at(layout: Layout, y: number) {
  let left = 0;
  let right = layout.tops.length - 1;
  while (left < right) {
    const mid = Math.ceil((left + right) / 2);
    if (layout.tops[mid] - GAP / 2 > y) right = mid - 1;
    else left = mid;
  }
  return left;
}

export function currentPage(layout: Layout, top: number, viewport: number) {
  if (top <= 0) return 0;
  if (top + viewport >= layout.height - 1) return layout.heights.length - 1;
  return at(layout, top + viewport * READING_POINT);
}

export function mountedPages(layout: Layout, top: number, viewport: number) {
  const extra = viewport * PREFETCH;
  const bottom = at(layout, top + viewport);
  const first = Math.max(at(layout, top - extra), bottom - MAX_MOUNTED + 1);
  const last = Math.min(at(layout, top + viewport + extra), first + MAX_MOUNTED - 1);
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

export function anchorTop(before: Layout, after: Layout, index: number, y: number) {
  const distance = y - before.tops[index];
  const relative = distance > 0 ? distance * after.heights[index] / before.heights[index] : distance;
  return after.tops[index] + relative;
}

export function fitsViewport(layout: Layout, viewport: number) {
  if (layout.height >= MAX_HEIGHT) return false;
  return layout.tops.every((top, index) => {
    if (index < MAX_MOUNTED) return true;
    const start = index - MAX_MOUNTED;
    return top - layout.tops[start] - layout.heights[start] >= viewport;
  });
}

export function renderWidth(cssWidth: number, ratio: number, density: number) {
  const cap = Math.floor(Math.sqrt((MAX_PIXELS - MAX_WIDTH) / ratio));
  return Math.max(1, Math.min(MAX_WIDTH, cap, Math.round(cssWidth * density)));
}
