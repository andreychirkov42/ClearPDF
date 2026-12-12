import { useEffect, useState, type PointerEvent } from "react";
import { MessageSquareText } from "lucide-react";
import type { NoteObject } from "../../../shared/contracts";
import type { Viewer } from "./useDocument";
import { Modal, position } from "./TextEditor";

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
  const isNote = v.tool === "note";
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!start || isNote) return;
    const box = rect(start, point(event));
    setStart(null);
    setEnd(null);
    if (box.width >= MIN_SIZE && box.height >= MIN_SIZE) void v.apply({ ...box, kind: "highlight" });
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
      {start && end && <div className="mark" style={position(rect(start, end))} />}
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
