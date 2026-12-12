import { describe, expect, it } from "vitest";
import { anchorTop, buildLayout, currentPage, fitsViewport, mountedPages, pageTop, renderWidth } from "../../src/features/document/layout";

describe("variable page heights", () => {
  const size = buildLayout([1.5, 0.75, 2], 800);
  it("uses each rotated page's own aspect ratio and fits the outer margins", () => {
    expect(size.heights).toEqual([1200, 600, 1600]);
    expect(size.tops[1]).toBeGreaterThan(1200);
    expect(size.height).toBeGreaterThan(size.tops[2] + 1600);
  });

  it("follows scrolling and selects the last short page at the bottom", () => {
    expect(currentPage(size, 0, 700)).toBe(0);
    expect(currentPage(size, size.tops[1], 700)).toBe(1);
    expect(currentPage(size, size.tops[2], 700)).toBe(2);
    const short = buildLayout([2, 0.25], 800);
    expect(currentPage(short, short.height - 700, 700)).toBe(1);
  });

  it("preserves the position within the current page on zoom or late metadata", () => {
    const changed = buildLayout([0.75, 0.75, 2], 1600);
    const half = size.tops[1] + 300;
    expect(anchorTop(size, changed, 1, half)).toBeCloseTo(changed.tops[1] + 600);
    expect(anchorTop(size, changed, 1, size.tops[1] - 12)).toBe(changed.tops[1] - 12);
  });

  it("only requests nearby pages for a long scan", () => {
    const scan = buildLayout(Array(300).fill(1.4), 820);
    const indices = mountedPages(scan, scan.tops[150] + 860, 850);
    expect(indices).toEqual(expect.arrayContaining([150, 151]));
    expect(indices.length).toBeLessThanOrEqual(5);
    expect(mountedPages(scan, 0, 700)[0]).toBe(0);
    expect(mountedPages(scan, scan.height - 700, 700).at(-1)).toBe(299);
  });

  it("uses safe fallback geometry and limits bitmap area at high DPI", () => {
    const fallback = buildLayout([0, NaN, -2, Infinity], 1000);
    expect(fallback.heights.every(height => height > 0 && Number.isFinite(height))).toBe(true);
    expect(renderWidth(820, 1, 2)).toBe(1640);
    expect(renderWidth(3280, 2, 2) ** 2 * 2).toBeLessThanOrEqual(16 * 1024 * 1024);
    expect(renderWidth(3280, 0.4, 2)).toBe(4096);
  });
});

it("keeps all visible narrow strips before scheduling overscan pages", () => {
  const strips = buildLayout(Array(100).fill(0.1), 205);
  const top = strips.tops[55];
  const mounted = mountedPages(strips, top, 760);
  expect(mounted).toContain(55);
  expect(mounted).toContain(74);
  expect(mounted.length).toBeLessThanOrEqual(24);
});

it("keeps long roll paper proportional instead of displaying it as an A4 sheet", () => {
  const roll = buildLayout([150, 1], 400);
  expect(roll.heights[0]).toBe(60_000);
  expect(roll.tops[1]).toBeGreaterThan(60_000);
});

it("allows continuous viewing when all visible pages fit the budget", () => {
  const size = buildLayout([1, 0.5], 820);
  expect(pageTop(size, 0)).toBe(0);
  expect(pageTop(size, 1)).toBeGreaterThan(820);
  expect(fitsViewport(size, 760)).toBe(true);
  expect(fitsViewport(buildLayout(Array(100).fill(0.1), 205), 760)).toBe(true);
});

it("falls back to single sheets for dense strips and excessively tall documents", () => {
  expect(fitsViewport(buildLayout(Array(60).fill(0.01), 205), 760)).toBe(false);
  expect(fitsViewport(buildLayout(Array(1000).fill(40), 1000), 760)).toBe(false);
});
