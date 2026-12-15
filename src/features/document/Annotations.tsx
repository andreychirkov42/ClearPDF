import { createContext, useContext, useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Check, ChevronDown, Highlighter, MessageSquareText, Palette } from "lucide-react";
import {
  DEFAULT_MARKER, MAX_MARKER_OPACITY, MIN_MARKER_OPACITY, type MarkerStyle, type NoteObject,
} from "../../../shared/contracts";
import "./marker.css";
import type { Viewer } from "./useDocument";
import { Modal, position } from "./TextEditor";

const MarkerContext = createContext<{
  marker: MarkerStyle;
  setMarker: (style: MarkerStyle) => void;
} | null>(null);

export function MarkerProvider({ children }: { children: ReactNode }) {
  const [marker, setMarker] = useState(DEFAULT_MARKER);
  return <MarkerContext.Provider value={{ marker, setMarker }}>{children}</MarkerContext.Provider>;
}

function useMarker() {
  const value = useContext(MarkerContext);
  if (!value) throw new Error("Missing MarkerProvider");
  return value;
}

const palette = [
  ["Жёлтый", DEFAULT_MARKER.color], ["Оранжевый", "#ff9348"], ["Розовый", "#ff7297"],
  ["Зелёный", "#5bd58b"], ["Синий", "#419cff"], ["Фиолетовый", "#b794ff"],
] as const;
const OPACITY_STEP = 5;

function MarkerSettings({ id }: { id: string }) {
  const { marker, setMarker } = useMarker();
  return <div id={id} role="group" aria-label="Настройки маркера" className="marker-palette">
    <div className="marker-colors">
      {palette.map(([title, color]) => <button key={color} title={title} aria-label={title}
        aria-pressed={marker.color === color} style={{ backgroundColor: color }}
        onClick={() => setMarker({ ...marker, color })}>{marker.color === color && <Check />}</button>)}
      <label title="Другой цвет" className="marker-custom">
        <Palette />
        <input aria-label="Другой цвет" type="color" value={marker.color}
          onChange={event => setMarker({ ...marker, color: event.target.value })} />
      </label>
    </div>
    <label className="marker-opacity">Непрозрачность<span>{marker.opacity}%</span>
      <input type="range" min={MIN_MARKER_OPACITY} max={MAX_MARKER_OPACITY} step={OPACITY_STEP}
        aria-label="Непрозрачность" aria-valuetext={marker.opacity + "%"} value={marker.opacity}
        onChange={event => setMarker({ ...marker, opacity: event.target.valueAsNumber })} />
    </label>
  </div>;
}

export function MarkerButton({ viewer: v }: { viewer: Viewer }) {
  const { marker } = useMarker();
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const isActive = v.tool === "highlight";
  useEffect(() => {
    if (!isOpen) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !host.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, [isOpen]);
  return <div ref={host} className="marker-tools" onKeyDown={event => {
    if (event.key !== "Escape" || !isOpen) return;
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  }}>
    <button data-tool="highlight" aria-label="Маркер" title="Маркер" disabled={v.isBusy} aria-pressed={isActive}
      onClick={() => { setOpen(false); v.setTool(isActive ? "view" : "highlight"); }}>
      <i style={{ borderColor: marker.color }}><Highlighter /></i><span>Маркер</span>
    </button>
    <button ref={trigger} className="marker-config" aria-label="Настройки маркера" title="Настройки маркера"
      disabled={v.isBusy} aria-expanded={isOpen} aria-controls={isOpen ? id : undefined}
      onClick={() => { v.setTool("highlight"); setOpen(!isOpen); }}><ChevronDown /></button>
    {isOpen && <MarkerSettings id={id} />}
  </div>;
}

type Point = { x: number; y: number };
const MIN_SIZE = 0.002;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function point(event: PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: clamp((event.clientX - rect.x) / rect.width), y: clamp((event.clientY - rect.y) / rect.height) };
}

function rect(a: Point, b: Point) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function DrawLayer({ viewer: v }: { viewer: Viewer }) {
  const [start, setStart] = useState<Point | null>(null);
  const [end, setEnd] = useState<Point | null>(null);
  const [text, setText] = useState("");
  const { marker } = useMarker();
  const isNote = v.tool === "note";
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!start || isNote) return;
    const box = rect(start, point(event));
    setStart(null);
    setEnd(null);
    if (box.width >= MIN_SIZE && box.height >= MIN_SIZE) void v.apply({ ...box, ...marker, kind: "highlight" });
    else v.setError("Зажмите кнопку мыши и выделите область на странице.");
  }
  const close = () => { setStart(null); v.setError(null); };
  return <>
    <div className="draw-layer" onPointerDown={e => {
      if (v.isBusy || e.button !== 0 || !e.isPrimary) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setStart(point(e));
    }} onPointerMove={e => { if (start && !isNote) setEnd(point(e)); }}
      onPointerUp={finish} onPointerCancel={() => { setStart(null); setEnd(null); }}>
      {start && end && <div className="mark" style={{
        ...position(rect(start, end)), backgroundColor: marker.color, opacity: marker.opacity / MAX_MARKER_OPACITY,
      }} />}
    </div>
    {isNote && start && <Modal viewer={v} title="Новая заметка" close={close}>
      <label>Текст заметки<textarea value={text} autoFocus rows={5} maxLength={2048}
        onChange={e => setText(e.target.value)} /></label>
      <div className="dialog-actions">
        <button onClick={close} disabled={v.isBusy}>Отмена</button>
        <button className="primary" disabled={v.isBusy || !text.trim()}
          onClick={() => v.apply({ kind: "note", ...start, text })}>Добавить</button>
      </div>
    </Modal>}
  </>;
}

export function Notes({ viewer: v }: { viewer: Viewer }) {
  const [notes, setNotes] = useState<readonly NoteObject[]>([]);
  const [current, select] = useState<NoteObject | null>(null);
  const id = v.document!.id;
  useEffect(() => {
    let isCancelled = false;
    window.clearPdf!.notes(id, v.pageIndex).then(result => {
      if (isCancelled) return;
      if (result.ok) setNotes(result.value);
      else v.setError(result.error);
    }).catch(() => { if (!isCancelled) v.setError("Не удалось прочитать заметки."); });
    return () => { isCancelled = true; };
  }, [id, v.pageIndex, v.setError]);
  return <>
    {notes.map(note => <button className="note" key={note.index} title={note.text}
      aria-label={note.text} onClick={() => select(note)}
      style={{ left: note.x * 100 + "%", top: note.y * 100 + "%" }}><MessageSquareText /></button>)}
    {current && <Modal viewer={v} title="Заметка" close={() => select(null)}>
      <p className="note-text">{current.text}</p>
      <div className="dialog-actions"><button onClick={() => select(null)}>Закрыть</button></div>
    </Modal>}
  </>;
}
