import { useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from "react";
import { anchorTop, buildLayout, currentPage, mountedPages, fitsViewport, MAX_PAGES, pageTop, type Layout } from "./layout";
import type { Viewer } from "./useDocument";

const BATCH = 32;
const OVERLAP = 24;
const INITIAL_HEIGHT = 760;
type Geometry = { id: string; ratios: readonly number[] };
type Position = { layout: Layout; index: number; top: number; jump: Viewer["jump"]; id: string; single: boolean };

function useGeometry(v: Viewer, viewport: number) {
  const { id, pageCount } = v.document!;
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const isHuge = pageCount > MAX_PAGES;
  const block = Math.floor(v.pageIndex / BATCH) * BATCH;
  const first = isHuge ? v.pageIndex : Math.max(0, block - OVERLAP);
  const end = isHuge ? first + 1 : Math.min(pageCount, block + BATCH + OVERLAP);
  const count = end - first;
  const key = isHuge ? id + ":" + first : id;
  const ratios = useMemo(() => geometry?.id === key ? geometry.ratios :
    Array<number>(isHuge ? 1 : pageCount).fill(0), [geometry, key, pageCount, isHuge]);
  const offset = isHuge ? 0 : first;
  useEffect(() => {
    if (ratios.slice(offset, offset + count).every(Boolean)) return;
    let cancelled = false;
    window.clearPdf!.dimensions(id, first, count).then(result => {
      if (cancelled) return;
      if (!result.ok) return v.setError(result.error);
      const next = ratios.map((value, i) => i >= offset && i < offset + count ?
        result.value[i - offset] || -1 : value);
      setGeometry({ id: key, ratios: next });
    }).catch(() => { if (!cancelled) v.setError("Не удалось получить размеры страниц."); });
    return () => { cancelled = true; };
  }, [id, first, count, key, offset, ratios, v.setError]);
  const all = useMemo(() => buildLayout(ratios, v.cssWidth), [ratios, v.cssWidth]);
  const canScroll = useMemo(() => !isHuge && fitsViewport(all, viewport), [all, isHuge, viewport]);
  const single = !v.isContinuous || !canScroll;
  const ratio = ratios[isHuge ? 0 : v.pageIndex];
  const layout = useMemo(() => single ? buildLayout([ratio], v.cssWidth) : all, [single, ratio, v.cssWidth, all]);
  return { layout, single, canScroll, ratios, isHuge };
}

type Pivot = { x: number; y: number; fraction: number; slot: number };

function useZoomWheel(root: React.RefObject<HTMLElement | null>, v: Viewer, single: boolean) {
  const pivot = useRef<Pivot | null>(null);
  useEffect(() => {
    const node = root.current!;
    function zoom(event: WheelEvent) {
      if (!event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const larger = event.deltaY < 0;
      if (v.draft || v.isBusy || !(larger ? v.canZoomIn : v.canZoomOut)) return;
      const sheet = event.target instanceof Element ? event.target.closest<HTMLElement>(".page-sheet") : null;
      const frame = node.getBoundingClientRect();
      if (sheet) {
        const bounds = sheet.getBoundingClientRect();
        pivot.current = { x: event.clientX - frame.x, y: event.clientY - frame.y,
          fraction: (event.clientX - bounds.x) / bounds.width,
          slot: single ? 0 : Number(sheet.dataset.page) - 1 };
      }
      if (larger) v.zoomIn();
      else v.zoomOut();
    }
    node.addEventListener("wheel", zoom, { passive: false });
    return () => node.removeEventListener("wheel", zoom);
  }, [root, v, single]);
  return pivot;
}

function targetTop(old: Position | undefined, next: Position, viewport: number, cursor: Pivot | null) {
  const index = next.single ? 0 : next.index;
  const target = pageTop(next.layout, index);
  if (!old || old.jump !== next.jump || old.index !== next.index) return target;
  const previous = old.single ? 0 : old.index;
  const before = old.layout;
  if (old.single !== next.single) {
    return target + Math.max(0, old.top - pageTop(before, previous));
  }
  if (cursor && cursor.slot < next.layout.tops.length) {
    return anchorTop(before, next.layout, cursor.slot, old.top + cursor.y) - cursor.y;
  }
  const pivot = old.top <= 0 || before.width === next.layout.width ? 0 : viewport / 2;
  return anchorTop(before, next.layout, index, old.top + pivot) - pivot;
}

export function useViewport(v: Viewer) {
  const [height, setHeight] = useState(INITIAL_HEIGHT);
  const { layout, single, canScroll, ratios, isHuge } = useGeometry(v, height);
  const id = v.document!.id;
  const root = useRef<HTMLElement>(null);
  const pivot = useZoomWheel(root, v, single);
  const position = useRef<Position | undefined>(undefined);
  const [pages, setPages] = useState(() => mountedPages(layout, 0, INITIAL_HEIGHT));
  useLayoutEffect(() => {
    const node = root.current!;
    const measure = () => {
      setHeight(node.clientHeight);
      v.setViewportWidth(node.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [v.setViewportWidth]);
  useLayoutEffect(() => {
    const node = root.current!;
    const old = position.current;
    const next = { layout, single, jump: v.jump, index: v.pageIndex, id, top: 0 };
    if (old?.layout !== layout || old.jump !== v.jump || old.id !== id || old.single !== single ||
        (old.index !== v.pageIndex && single)) {
      const cursor = pivot.current;
      node.scrollTop = targetTop(old, next, node.clientHeight, cursor);
      if (cursor) {
        node.scrollLeft = (node.scrollWidth - layout.width) / 2 + cursor.fraction * layout.width - cursor.x;
        pivot.current = null;
      } else if (old?.layout.width !== layout.width || old?.id !== id && old?.jump !== v.jump) {
        node.scrollLeft = (node.scrollWidth - node.clientWidth) / 2;
      }
    }
    position.current = { ...next, top: node.scrollTop };
    if (!single) setPages(mountedPages(layout, node.scrollTop, node.clientHeight));
  }, [layout, height, id, single, v.jump, v.pageIndex, pivot]);

  const onScroll = (event: UIEvent<HTMLElement>) => {
    const { scrollTop: top, clientHeight } = event.currentTarget;
    const old = position.current;
    if (!old || Math.abs(old.top - top) < 1) return;
    const index = v.draft?.pageIndex ?? (single ? v.pageIndex : currentPage(layout, top, clientHeight));
    position.current = { ...old, top, index };
    if (single) return;
    const range = mountedPages(layout, top, clientHeight);
    setPages(last => last[0] === range[0] && last.length === range.length ? last : range);
    if (index !== v.pageIndex) v.setPageIndex(index);
  };
  return { root, onScroll, layout, canScroll, single, ratios, isHuge, pages: single ? [v.pageIndex] : pages };
}
