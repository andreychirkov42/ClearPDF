import { useEffect } from "react";
import type { FlowPreview } from "../../../shared/contracts";
import { adjacentLine, textAt, type CaretPoint } from "./caret";
import { type Draft, type Model, MIN_WIDTH } from "./draft";

const WIDTH_STEP = 0.05;
const EDGE_INSET = 0.001;

export function inputMetrics(input: HTMLTextAreaElement) {
  const style = getComputedStyle(input);
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("Не удалось измерить текст.");
  context.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
  context.fontKerning = "none";
  const metrics = context.measureText("M");
  const baseline = (parseFloat(style.lineHeight) + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
  return { baseline, measure: (value: string) => context.measureText(value).width };
}

function clickedLine(event: MouseEvent, sheet: HTMLElement, draft: Draft, model: Model, flow?: FlowPreview) {
  const rect = sheet.getBoundingClientRect();
  const point = {
    pageIndex: Number(sheet.dataset.page) - 1,
    x: (event.clientX - rect.left) / rect.width,
    y: (event.clientY - rect.top) / rect.height,
  };
  if (draft.origin || point.pageIndex !== draft.pageIndex) return point;
  if (flow?.returned.some(box => point.x >= box.x && point.x <= box.x + box.width &&
      point.y >= box.y && point.y <= box.y + box.height)) return point;
  const moves = new Map(flow?.moves.map(move => [move.index, move]));
  const visible = draft.items.flatMap(item => {
    const move = moves.get(item.index);
    if (!move) return [item];
    return move.pageIndex === draft.pageIndex ? [{ ...item, y: move.y }] : [];
  });
  const target = textAt(visible, point);
  return target && !model.block.items.includes(target) ? { ...point, sourceIndex: target.index } : null;
}

// A textarea doesn't expose caret coordinates. Measure the same wrapped text only on ↑ and ↓.
function visualCaret(input: HTMLTextAreaElement, direction: 1 | -1) {
  const style = getComputedStyle(input);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed", visibility: "hidden", pointerEvents: "none", top: "0", left: "0",
    width: input.clientWidth + "px", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
    font: style.font, lineHeight: style.lineHeight, fontKerning: "none",
    fontVariantLigatures: "none", textAlign: style.textAlign,
  });
  const text = document.createTextNode(input.value + "\u200b");
  mirror.append(text);
  document.body.append(mirror);
  try {
    const range = document.createRange();
    range.setStart(text, input.selectionStart);
    range.collapse(true);
    const caret = range.getBoundingClientRect();
    const line = parseFloat(style.lineHeight);
    const edge = direction < 0 ? 0 : mirror.getBoundingClientRect().height - line;
    return Math.abs(caret.top - edge) < line / 2 ? caret.left : undefined;
  } finally {
    mirror.remove();
  }
}

function verticalTarget(input: HTMLTextAreaElement, draft: Draft, model: Model, direction: 1 | -1) {
  if (input.selectionStart !== input.selectionEnd || !draft.target?.style?.horizontal) return;
  const offset = visualCaret(input, direction);
  if (offset === undefined) return;
  const sheet = draft.sheet.getBoundingClientRect();
  const x = (input.getBoundingClientRect().left - sheet.left + offset) / sheet.width;
  const item = adjacentLine(draft.items, model.block.items, direction, x);
  if (!item) return;
  const inside = Math.min(1 - EDGE_INSET, Math.max(EDGE_INSET, (x - item.x) / item.width));
  return { pageIndex: draft.pageIndex, sourceIndex: item.index, x: item.x + inside * item.width, y: item.y + item.height / 2 };
}

interface Flow {
  flow?: FlowPreview;
  draft: Draft;
  model: Model;
  isBusy: boolean;
  canFormat: boolean;
  leave: (point: CaretPoint | null) => void;
  change: (patch: { width: number }) => void;
}

export function useTextFlow({ draft, model, flow, isBusy, canFormat, leave, change }: Flow) {
  useEffect(() => {
    function click(event: MouseEvent) {
      const target = event.target;
      if (event.button !== 0 || !(target instanceof Element) || !target.closest(".workspace")) return;
      if (target.closest(".inline-edit, button, input, .progress, .hint")) return;
      if (target.matches(".workspace")) {
        const bounds = target.getBoundingClientRect();
        if (event.clientX - bounds.left >= target.clientWidth || event.clientY - bounds.top >= target.clientHeight) return;
      }
      event.preventDefault();
      if (isBusy) return;
      const sheet = target.closest<HTMLElement>(".page-sheet");
      draft.sheet.querySelector("textarea")?.focus({ preventScroll: true });
      leave(sheet ? clickedLine(event, sheet, draft, model, flow) : null);
    }
    function key(event: KeyboardEvent) {
      if (isBusy || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey) return;
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      if (event.altKey) {
        if (!canFormat || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const right = 1 - (model.block.items[0]?.x ?? model.block.x);
        const step = event.key === "ArrowRight" ? WIDTH_STEP : -WIDTH_STEP;
        const width = Math.min(right, Math.max(MIN_WIDTH, model.format.width + step));
        if (width !== model.format.width) change({ width });
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const point = verticalTarget(event.target, draft, model, event.key === "ArrowDown" ? 1 : -1);
      if (!point) return;
      event.preventDefault();
      leave(point);
    }
    document.addEventListener("mousedown", click, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", click, true);
      document.removeEventListener("keydown", key);
    };
  }, [draft, model, flow, isBusy, canFormat, leave, change]);
}
