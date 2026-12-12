import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Point, TextSelection } from "../../../shared/contracts";
import { position } from "./TextEditor";
import type { Viewer } from "./useDocument";

const PREVIEW_INTERVAL = 65;
const COPY_MARGIN = 56;
const COPY_WIDTH = 174;
const clamp = (value: number) => Math.min(1, Math.max(0, value));

function point(e: PointerEvent<HTMLDivElement>): Point {
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: clamp((e.clientX - rect.x) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
}

function useClipboard(selection: TextSelection | null, clear: () => void, v: Viewer) {
  const [hasCopied, setCopied] = useState(false);
  async function copy() {
    if (!selection) return;
    try {
      await navigator.clipboard.writeText(selection.text);
      setCopied(true);
    } catch {
      v.setError("Не удалось скопировать выделенный текст. Проверьте доступ к буферу обмена.");
    }
  }
  useEffect(() => {
    setCopied(false);
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") clear();
      if (e.ctrlKey && e.code === "KeyC" && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        void copy();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selection]);
  return { hasCopied, copy };
}

export function SelectText({ viewer: v }: { viewer: Viewer }) {
  const [selection, select] = useState<TextSelection | null>(null);
  const [isDragging, setDragging] = useState(false);
  const start = useRef<Point | null>(null);
  const version = useRef(0);
  const previewTime = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  function clear() {
    start.current = null;
    version.current++;
    setDragging(false);
    select(null);
  }
  const clipboard = useClipboard(selection, clear, v);
  useEffect(() => {
    const dismiss = (e: globalThis.PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) clear();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => { version.current++; document.removeEventListener("pointerdown", dismiss); };
  }, []);
  const request = createRangeRequest(v, start, version, previewTime, select, setDragging);
  return <div className="selection-layer" ref={root} onPointerDown={event => {
    if (!event.isPrimary || event.button !== 0 || v.isBusy) return;
    clear();
    start.current = point(event);
    event.currentTarget.setPointerCapture(event.pointerId);
  }} onPointerMove={event => { if (start.current) void request(point(event), false); }}
    onPointerUp={event => { if (start.current) void request(point(event), true); }}
    onPointerCancel={clear}>
    {selection?.boxes.map((box, i) => <div key={i} className="selection-box" style={position(box)} />)}
    {selection?.boxes.length && !isDragging ? <CopyButton selection={selection} {...clipboard} /> : null}
  </div>;
}

function createRangeRequest(v: Viewer, start: React.RefObject<Point | null>, version: React.RefObject<number>,
  preview: React.RefObject<number>, select: (result: TextSelection | null) => void, setDragging: (value: boolean) => void) {
  return async (to: Point, final: boolean) => {
    if (!final && performance.now() - preview.current < PREVIEW_INTERVAL) return;
    preview.current = performance.now();
    const from = start.current;
    const token = ++version.current;
    if (final) start.current = null;
    if (!from || (from.x === to.x && from.y === to.y)) {
      if (final) { select(null); setDragging(false); }
      return;
    }
    setDragging(true);
    try {
      const result = await window.clearPdf!.selection(v.document!.id, v.pageIndex, from, to);
      if (token !== version.current) return;
      if (result.ok) select(result.value);
      else if (final) v.setError(result.error);
    } catch {
      if (final && token === version.current) v.setError("Не удалось выделить текст.");
    } finally {
      if (token === version.current && final) setDragging(false);
    }
  };
}

function CopyButton({ selection, copy, hasCopied }: {
  selection: TextSelection; copy: () => void; hasCopied: boolean;
}) {
  const box = selection.boxes[0];
  const left = "min(" + box.x * 100 + "%, max(0px, 100% - " + COPY_WIDTH + "px))";
  const top = "max(0px, calc(" + box.y * 100 + "% - " + COPY_MARGIN + "px))";
  return <button className="copy-text" aria-label="Копировать текст" title="Ctrl+C" style={{ left, top }}
    onPointerDown={e => e.stopPropagation()} onClick={copy}>
    {hasCopied ? <><Check />Скопировано</> : <><Copy />Копировать</>}
  </button>;
}
