import { draftMoves } from "../../../shared/column";
import type { Model } from "./draft";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ChevronDown, ChevronUp } from "lucide-react";
import type { CaretPoint } from "./caret";
import type { FlowPreview } from "../../../shared/contracts";
import type { Draft } from "./draft";
import { PageCanvas } from "./PageCanvas";

const BLEED = 1;

export function useTypingFlow(draft: Draft, model: Model, lines: number, checked?: FlowPreview) {
  const { format, scope, block } = model;
  const local = useMemo((): FlowPreview | undefined => {
    if (!lines || draft.origin || scope === "fragment" || !format.size ||
        !block.items.length || block.items.some(item => !item.style?.horizontal)) return;
    if (lines === 1 && !block.text.includes("\n")) return;
    const sheet = { index: draft.pageIndex, width: draft.pageWidth, height: draft.pageHeight, items: draft.items };
    const moves = draftMoves(sheet, { ...format, flow: scope === "flow" ? "column" : "auto" }, lines);
    if (!moves.length) return;
    return { moves, moved: moves.length, returned: [], addedPages: 0, lastPage: sheet.index };
  }, [draft, block, format, scope, lines]);
  if (!checked || !local) return checked ?? local;
  // Browser wrapping can take an extra row at fractional zoom. Keep that row clear while editing.
  const first = local.moves[0];
  const move = checked.moves.find(item => item.index === first.index);
  if (!move || move.pageIndex > draft.pageIndex ||
      (first.pageIndex === draft.pageIndex && move.y >= first.y)) return checked;
  return { ...checked, moves: local.moves };
}

function paintReturned(context: CanvasRenderingContext2D, flow: FlowPreview) {
  const page = flow.previous;
  if (!page) return;
  const snapshot = document.createElement("canvas");
  snapshot.width = page.width;
  snapshot.height = page.height;
  const pixels = new ImageData(new Uint8ClampedArray(page.pixels), page.width, page.height);
  snapshot.getContext("2d")?.putImageData(pixels, 0, 0);
  const { width, height } = context.canvas;
  for (const box of flow.returned) {
    const x = box.x * page.width - BLEED, y = box.y * page.height - BLEED;
    const w = box.width * page.width + BLEED * 2, h = box.height * page.height + BLEED * 2;
    context.drawImage(snapshot, x, y, w, h, x * width / page.width, y * height / page.height,
      w * width / page.width, h * height / page.height);
  }
}

function ShiftedLines({ draft, flow }: { draft: Draft; flow: FlowPreview }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const source = draft.sheet.querySelector<HTMLCanvasElement>("canvas[aria-label]");
    const canvas = ref.current;
    if (!source || !canvas) return;
    canvas.width = source.width;
    canvas.height = source.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    const items = new Map(draft.items.map(item => [item.index, item]));
    const regions = flow.moves.flatMap(move => {
      const item = items.get(move.index);
      if (!item) return [];
      const x = Math.floor(item.x * canvas.width) - BLEED;
      const y = Math.floor(item.y * canvas.height) - BLEED;
      const width = Math.ceil(item.width * canvas.width) + BLEED * 2;
      const height = Math.ceil(item.height * canvas.height) + BLEED * 2;
      context.fillStyle = draft.background(item);
      context.fillRect(x, y, width, height);
      return move.pageIndex === draft.pageIndex ? [{ x, y, width, height, top: move.y }] : [];
    });
    for (const { x, y, width, height, top } of regions) {
      const target = Math.floor(top * canvas.height) - BLEED;
      context.drawImage(source, x, y, width, height, x, target, width, height);
    }
    paintReturned(context, flow);
  }, [draft, flow]);
  return <canvas aria-hidden="true" ref={ref} className="flow-shift" />;
}

interface Props {
  draft: Draft;
  flow: FlowPreview;
  isBusy: boolean;
  onContinue: (target?: CaretPoint) => void;
}

export function FlowPreviewBar({ draft, flow, isBusy, onContinue }: Props) {
  const [isOpen, toggle] = useState(false);
  const next = flow.continuation;
  return <>
    {(flow.moves.length > 0 || flow.returned.length > 0) && createPortal(<ShiftedLines {...{ draft, flow }} />, draft.sheet)}
    {flow.returned.length > 0 && <div role="status" className="flow-status">
      Текст вернётся со стр. {draft.pageIndex + 2}
    </div>}
    {next && <div className="flow-status">
      <ArrowDownToLine aria-hidden="true" />
      <span role="status">Перенос на стр. {next.pageIndex + 1}{flow.addedPages ? " · +" + flow.addedPages + " стр." : ""}</span>
      <button aria-label="Показать продолжение" aria-expanded={isOpen} onClick={() => toggle(!isOpen)}>
        {isOpen ? "Скрыть" : "Показать продолжение"}{isOpen ? <ChevronDown /> : <ChevronUp />}
      </button>
      <button className="primary" disabled={isBusy} onClick={() => onContinue()}>Применить и перейти</button>
      {isOpen && <div className="flow-preview" title="Щёлкните по тексту, чтобы продолжить ввод" onClick={event => {
        if (!(event.target instanceof HTMLCanvasElement)) return;
        const box = event.target.getBoundingClientRect();
        onContinue({ pageIndex: next.pageIndex, x: (event.clientX - box.left) / box.width,
          y: (event.clientY - box.top) / box.height });
      }}>
        <PageCanvas frame={next} cssWidth={next.width} />
      </div>}
    </div>}
  </>;
}
