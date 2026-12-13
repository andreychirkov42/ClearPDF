import { useEffect, useRef, useState } from "react";
import type { CaretPoint } from "./caret";
import type { Draft } from "./draft";
import type { Change, ClearPdfApi, Result, SessionInfo } from "../../../shared/contracts";
import { PAGE_WIDTH } from "./layout";

const STEP = 0.25;
const MIN = 0.25;
const MAX = 4;
const PAGE_MARGIN = 56;
export type Tool = "view" | "insert" | "text" | "image" | "note" | "highlight" | "search";
type Operation = (api: ClearPdfApi) => Promise<Result<SessionInfo | null>>;
export type Viewer = ReturnType<typeof useDocument>;

export function useDocument() {
  const [document, setDocument] = useState<SessionInfo | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoomMode, setZoom] = useState<"auto" | "width" | number>("auto");
  const [viewportWidth, setViewportWidth] = useState(PAGE_WIDTH + PAGE_MARGIN);
  const fitted = Math.max(MIN, Math.min(MAX, (viewportWidth - PAGE_MARGIN) / PAGE_WIDTH));
  const zoom = typeof zoomMode === "number" ? zoomMode : zoomMode === "width" ? fitted : Math.min(1, fitted);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingCaret, queueCaret] = useState<CaretPoint | null>(null);
  const [tool, setTool] = useState<Tool>("view");
  const [isWorking, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => window.clearPdf?.onInterruption(id => {
    setDocument(doc => doc?.id === id && (doc.canUndo || doc.canRedo) ?
      { ...doc, canUndo: false, canRedo: false } : doc);
  }), []);
  const [isContinuous, setContinuous] = useState(true);
  const [jump, setJump] = useState({ index: 0 });
  const lock = useRef(false);
  const id = document?.id ?? "";
  const count = document?.pageCount ?? 1;
  const go = (value: number) => {
    const index = Math.max(0, Math.min(count - 1, value));
    setJump({ index });
    setPageIndex(index);
  };
  const scale = (value: number) => setZoom(Math.max(MIN, Math.min(MAX, value)));
  const run = createRunner({ lock, setWorking, setError, setDocument, setPageIndex, setTool });
  const open = async () => { if (await run(api => api.openDocument(), 0)) { setZoom("auto"); go(0); } };
  const save = () => run(api => api.saveCopy(id), pageIndex);
  const apply = (change: Change, index = pageIndex) => {
    const target = change.kind === "pages" && change.action === "move" ? change.target : undefined;
    return run(api => api.apply({ documentId: id, pageIndex: index, change }), target ?? index);
  };
  const history = (direction: "undo" | "redo") => run(api => api.history(id, direction), pageIndex);
  const fit = () => setZoom("width");
  const begin = (value: Draft) => {
    if (isWorking || draft || value.id !== document?.id || document.isReadOnly) return;
    setError(null);
    setDraft(value);
    setPageIndex(value.pageIndex);
    setTool("text");
  };
  useEffect(() => {
    if (tool !== "text" || draft) queueCaret(null);
  }, [tool, draft]);
  const viewer = {
    begin, draft, setDraft, pendingCaret, queueCaret, setViewportWidth, isFitted: zoomMode === "width",
    jump, setPageIndex, isContinuous, setContinuous, cssWidth: Math.round(PAGE_WIDTH * zoom),
    document, pageIndex, zoom, error, open, apply, save, history, run, tool, setTool, setError, go,
    previous: () => go(pageIndex - 1), next: () => go(pageIndex + 1), fit, reset: () => scale(1),
    zoomIn: () => scale(zoom + STEP), zoomOut: () => scale(zoom - STEP),
    canZoomIn: zoom < MAX, canZoomOut: zoom > MIN, isBusy: isWorking,
  };
  useShortcuts(viewer);
  return viewer;
}

interface State {
  lock: { current: boolean };
  setWorking: (value: boolean) => void;
  setError: (value: string | null) => void;
  setDocument: (value: SessionInfo) => void;
  setPageIndex: (index: number) => void;
  setTool: (tool: Tool) => void;
}

function createRunner(state: State) {
  return async (operation: Operation, index: number) => {
    if (state.lock.current) return false;
    state.lock.current = true;
    state.setWorking(true);
    state.setError(null);
    try {
      if (!window.clearPdf) throw new Error("Missing preload");
      const result = await operation(window.clearPdf);
      if (!result.ok) state.setError(result.error);
      else if (result.value) {
        state.setDocument(result.value);
        state.setPageIndex(Math.min(result.value.pageCount - 1, index));
        state.setTool("view");
        return true;
      }
    } catch {
      state.setError("Связь с приложением прервалась. Попробуйте открыть файл повторно.");
    } finally {
      state.lock.current = false;
      state.setWorking(false);
    }
    return false;
  };
}

function useShortcuts(v: Viewer) {
  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (v.draft || document.querySelector("dialog[open]") || v.isBusy) return;
      if (event.code === "Escape") v.setTool("view");
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      const doc = v.document;
      if (event.ctrlKey && event.code === "KeyO") return void v.open();
      if (!doc) return;
      const actions: Record<string, () => unknown> = {
        KeyS: () => !doc.isReadOnly && v.save(), KeyF: () => v.setTool("search"),
        KeyZ: () => doc.canUndo && v.history("undo"), KeyY: () => doc.canRedo && v.history("redo"),
        Equal: v.zoomIn, Minus: v.zoomOut, Digit0: v.reset,
      };
      const navigation: Record<string, () => void> = {
        PageUp: v.previous, PageDown: v.next, Home: () => v.go(0), End: () => v.go(doc.pageCount - 1),
      };
      const action = (event.ctrlKey ? actions : navigation)[event.code];
      if (!action) return;
      event.preventDefault();
      action();
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [v]);
}
