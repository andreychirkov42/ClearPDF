import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AlignCenter, AlignLeft, AlignRight, Bold, Check, Italic, Save, Trash2, X } from "lucide-react";
import { isTextEdit, MAX_FONT, MAX_PARAGRAPH, MIN_FONT, type TextFormat } from "../../../shared/contracts";
import { faceName, makeEdit, startModel, withText, type Draft, type Face, type Model } from "./draft";
import type { Viewer } from "./useDocument";
import type { Scope } from "./paragraph";
import "./inline.css";

interface Props { viewer: Viewer; draft: Draft }
type Patch = Partial<TextFormat>;
const LEADING = [1, 1.15, 1.25, 1.5, 2];
const alignments = [["left", "По левому краю", AlignLeft], ["center", "По центру", AlignCenter],
  ["right", "По правому краю", AlignRight]] as const;

export function InlineEditor({ viewer: v, draft }: Props) {
  const [model, set] = useState(() => startModel(draft));
  const [preparing, prepare] = useState(false);
  const { block, text, changed, format } = model;
  const isDirty = changed || text !== block.text;
  const isBusy = v.isBusy || preparing;
  const canFormat = !!draft.origin || !!draft.target?.style?.horizontal;
  useEffect(() => {
    window.clearPdf!.draftChanged(draft.id, isDirty);
    return () => window.clearPdf!.draftChanged(draft.id, false);
  }, [draft.id, isDirty]);
  const close = () => { v.setDraft(null); v.setError(null); };
  const change = (patch: Patch) => set({ ...model, original: false, changed: true, format: { ...format, ...patch } });
  const updateText = (value: string) => {
    v.setError(null);
    set(withText(draft, model, value));
  };
  const submit = async (save: boolean) => {
    if (isBusy || !isDirty) return;
    if (draft.origin && !text.trim()) return v.setError("Введите текст для вставки.");
    prepare(true);
    try {
      if (await commit(v, draft, model, save)) {
        close();
        v.setTool(save ? "view" : "text");
      }
    } catch { v.setError("Не удалось подготовить текст. Проверьте выбранный шрифт."); }
    finally { prepare(false); }
  };
  useKeys({ isBusy, close, submit, change, canFormat, format });
  return <>
    <nav className="toolbar format-bar" aria-label="Формат текста">
      <Options {...{ draft, model, set, change, isDirty, canFormat, isBusy }} />
      <div className="spacer" />
      <Actions {...{ close, submit, isBusy, isDirty }} remove={!draft.origin && !text.trim()} />
    </nav>
    {createPortal(<EditorField {...{ model, draft, isBusy, updateText, change, canFormat }} />, draft.sheet)}
  </>;
}

async function commit(v: Viewer, draft: Draft, model: Model, save: boolean) {
  const edit = await makeEdit(draft, model);
  if (!isTextEdit(edit)) {
    v.setError("Проверьте размер шрифта, ширину блока и длину текста. В блоке должно быть до 64 строк.");
    return false;
  }
  if (save) return v.run(api => api.saveEdit(edit), draft.pageIndex);
  return v.apply({ kind: "text", text: edit.text, index: edit.index, format: edit.format }, draft.pageIndex);
}

interface Commands {
  close: () => void;
  submit: (save: boolean) => void;
  isBusy: boolean;
}

function useKeys({ close, submit, isBusy, canFormat, change, format }: Commands & {
  canFormat: boolean; change: (patch: Patch) => void; format: TextFormat;
}) {
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (isBusy || event.isComposing) return;
      if (event.key === "Escape") return close();
      if (!event.ctrlKey) return;
      const actions: Record<string, () => void> = {
        Enter: () => submit(false), KeyS: () => submit(true),
        KeyB: () => canFormat && change({ bold: !format.bold }),
        KeyI: () => canFormat && change({ italic: !format.italic }),
      };
      if (actions[event.code]) { event.preventDefault(); actions[event.code](); }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [isBusy, close, submit, change, format, canFormat]);
}

interface Controls {
  draft: Draft;
  model: Model;
  change: (patch: Patch) => void;
  isBusy: boolean;
  canFormat: boolean;
}

function Options({ draft, model, set, change, isDirty, canFormat, isBusy }: Controls & {
  set: (model: Model) => void; isDirty: boolean;
}) {
  const { format, scope, original } = model;
  const updateFace = (family: Face) => {
    if (family !== "original") return change({ family });
    const base = startModel(draft, scope);
    set(withText(draft, base, model.text));
  };
  return <fieldset disabled={isBusy || !canFormat} className="font-tools">
    {!draft.origin && <select aria-label="Область правки" title="Область правки" value={scope}
      disabled={isDirty} onChange={e => set(startModel(draft, e.target.value as Scope))}>
      <option value="fragment">Фрагмент</option><option value="line">Строка</option>
      <option value="paragraph">Абзац</option>
    </select>}
    <select aria-label="Шрифт" title="Шрифт" value={original ? "original" : format.family}
      onChange={e => updateFace(e.target.value as Face)}>
      {model.block.items.length === 1 && !model.text.includes("\n") &&
        <option value="original">{draft.target?.style?.family || "Исходный"}</option>}
      <option value="sans">DejaVu Sans</option><option value="serif">DejaVu Serif</option>
      <option value="mono">DejaVu Mono</option>
    </select>
    <input type="number" aria-label="Размер шрифта" title="Размер шрифта, пт" min={MIN_FONT} max={MAX_FONT}
      step="0.5" value={format.size || ""} onChange={e => change({ size: Number(e.target.value) })} />
    <div className="divider" />
    <button aria-pressed={format.bold} title="Полужирный · Ctrl+B" aria-label="Полужирный"
      onClick={() => change({ bold: !format.bold })}><Bold /></button>
    <button aria-pressed={format.italic} title="Курсив · Ctrl+I" aria-label="Курсив"
      onClick={() => change({ italic: !format.italic })}><Italic /></button>
    <input type="color" aria-label="Цвет текста" title="Цвет текста" value={format.color}
      onChange={e => change({ color: e.target.value })} />
    <div className="divider" />
    {alignments.map(([key, title, Icon]) => <button key={key} aria-pressed={format.align === key}
      title={title} aria-label={title} onClick={() => change({ align: key })}><Icon /></button>)}
    <select value={format.lineHeight} aria-label="Межстрочный интервал" title="Межстрочный интервал"
      onChange={e => change({ lineHeight: Number(e.target.value) })}>
      {LEADING.map(n => <option key={n} value={n}>{n}×</option>)}
    </select>
  </fieldset>;
}

function Actions({ close, submit, isBusy, isDirty, remove }: Commands & { isDirty: boolean; remove: boolean }) {
  return <>
    <button disabled={isBusy} onClick={close} title="Отмена · Esc" aria-label="Отмена"><X /></button>
    <button disabled={isBusy || !isDirty} onClick={() => submit(true)} title="Сохранить копию · Ctrl+S"
      aria-label="Сохранить копию"><Save /></button>
    <button className="primary" disabled={isBusy || !isDirty} title="Ctrl+Enter"
      aria-label={remove ? "Удалить текст" : "Применить"} onClick={() => submit(false)}>
      {remove ? <Trash2 /> : <Check />}<span>{remove ? "Удалить текст" : "Применить"}</span>
    </button>
  </>;
}

function fieldStyle(draft: Draft, model: Model): CSSProperties {
  const { format, block } = model;
  const scale = draft.sheet.clientWidth / draft.pageWidth;
  const fontSize = Math.max(MIN_FONT, Math.min(format.size, MAX_FONT)) * scale;
  const first = block.items[0];
  const x = first?.x ?? block.x;
  const y = first?.style?.horizontal ? first.style.baseline * draft.sheet.clientHeight - fontSize : block.y * draft.sheet.clientHeight;
  const top = Math.max(0, y - (format.lineHeight - 1) * fontSize / 2);
  return {
    top, left: Math.max(0, x) * 100 + "%", width: format.width * 100 + "%",
    fontSize, fontFamily: '"' + faceName(model) + '"', fontWeight: format.bold ? 700 : 400,
    fontStyle: format.italic ? "italic" : "normal", lineHeight: format.lineHeight,
    color: format.color, textAlign: format.align,
    maxHeight: Math.max(fontSize * format.lineHeight, draft.sheet.clientHeight - top),
  };
}

function EditorField({ model, draft, isBusy, updateText, change, canFormat }: Controls & {
  updateText: (text: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const handle = useRef<number | null>(null);
  const { block, format } = model;
  useLayoutEffect(() => {
    const input = field.current!;
    const start = model.text.indexOf(draft.target?.text ?? "");
    const offset = Math.round((draft.offset ?? 0) * (draft.target?.text.length ?? 0));
    input.focus({ preventScroll: true });
    input.setSelectionRange(start + offset, start + offset);
  }, [model.scope]);
  const style = fieldStyle(draft, model);
  useLayoutEffect(() => {
    const input = field.current!;
    const resize = () => {
      if (!input.isConnected) return;
      input.style.height = "auto";
      input.style.height = Math.max(input.scrollHeight, block.height * draft.sheet.clientHeight) + "px";
    };
    resize();
    if (document.fonts.status === "loading") void document.fonts.ready.then(resize);
  }, [block, draft, model.text, format, model.original]);
  return <>
    {block.items.map(item => <div key={item.index} className="edit-mask"
      style={{ left: item.x * 100 + "%", top: item.y * 100 + "%", width: item.width * 100 + "%", height: item.height * 100 + "%" }} />)}
    <div className="inline-edit" style={style}>
      <textarea ref={field} aria-label="Текст фрагмента" autoComplete="off" spellCheck={false} rows={1}
        maxLength={MAX_PARAGRAPH} readOnly={isBusy} value={model.text}
        onChange={e => updateText(e.target.value.replaceAll("\t", "    "))} />
      {canFormat && <div className="resize-text" title="Потяните, чтобы изменить ширину блока"
        onPointerDown={e => { handle.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={e => {
          if (handle.current === null || isBusy) return;
          const delta = (e.clientX - handle.current) / draft.sheet.clientWidth;
          handle.current = e.clientX;
          const right = 1 - (block.items[0]?.x ?? block.x);
          change({ width: Math.min(right, Math.max(0.06, format.width + delta)) });
        }} onLostPointerCapture={() => { handle.current = null; }} />}
    </div>
  </>;
}
