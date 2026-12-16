import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AlignCenter, AlignLeft, AlignRight, Bold, Check, Italic, Trash2, WrapText, X } from "lucide-react";
import { windowsFamily } from "../../../shared/font-family";
import { SaveButton } from "./SaveButton";
import { type SaveMode, type TextEdit, MAX_FONT, MAX_PARAGRAPH, MIN_FONT, type TextFormat } from "../../../shared/contracts";
import { faceName, startModel, type Draft, type Face, type Model } from "./draft";
import type { Viewer } from "./useDocument";
import { joinRows, type Scope } from "./paragraph";
import { FlowPreviewBar, useTypingFlow } from "./FlowPreview";
import { useDraftPreview } from "./DraftPreview";
import { restyle } from "./suggestions";
import { characterAt, fragmentStart, type CaretPoint } from "./caret";
import { inputMetrics, useTextFlow } from "./useTextFlow";
import "./inline.css";

interface Props { dirtyChanged: (dirty: boolean) => void; viewer: Viewer; draft: Draft; saveHost: HTMLDivElement | null }
type Patch = Partial<TextFormat>;
const LEADING = [1, 1.15, 1.25, 1.5, 2];
const alignments = [["left", "По левому краю", AlignLeft], ["center", "По центру", AlignCenter],
  ["right", "По правому краю", AlignRight]] as const;

export function InlineEditor({ viewer: v, draft, saveHost, dirtyChanged }: Props) {
  const [model, set] = useState(() => startModel(draft));
  const [lines, setLines] = useState(0);
  const [preparing, prepare] = useState(false);
  const { text, format } = model;
  const isDirty = model.changed || text !== model.block.text;
  const isBusy = v.isBusy || preparing;
  const canFormat = !!draft.origin || !!draft.target?.style?.horizontal;
  const preview = useDraftPreview(draft, model, canFormat, isDirty, set);
  const flow = useTypingFlow(draft, model, lines, preview.flow);
  useEffect(() => {
    window.clearPdf!.draftChanged(draft.id, isDirty);
    dirtyChanged(isDirty);
  }, [draft.id, isDirty, dirtyChanged]);
  const close = () => { window.clearPdf!.draftChanged(draft.id, false); dirtyChanged(false); v.setDraft(null); v.setError(null); };
  const change = (patch: Patch) => {
    set(restyle(model, patch));
  };
  const updateText = (value: string) => {
    v.setError(null);
    set({ ...model, text: value });
  };
  const submit = useSubmission(v, isDirty, isBusy, prepare, preview, close);
  useTextFlow({ draft, model, flow, isBusy, canFormat, change, leave: point => void submit(false, point) });
  useKeys({ isBusy, close, submit, change, canFormat, format, viewer: v, isDirty });
  return <>
    <nav className="toolbar format-bar" aria-label="Формат текста">
      <Options {...{ draft, model, set, change, isDirty, canFormat, isBusy }} />
      <div className="spacer" />
      <Actions {...{ close, submit, isBusy }} isDirty={isDirty && !preview.hasIssue} remove={!draft.origin && !text.trim()} />
    </nav>
    {saveHost && createPortal(<SaveButton disabled={isBusy || (!isDirty && !v.document.isDirty) || preview.hasIssue}
      save={mode => submit(true, undefined, false, mode)} />, saveHost)}
    {preview.banner}
    {flow && <FlowPreviewBar draft={draft} flow={flow} isBusy={isBusy}
      onContinue={point => void submit(false, point, !point)} />}
    {createPortal(<EditorField cssWidth={v.cssWidth} {...{ model, draft, isBusy, updateText, setLines }} />, draft.sheet)}
  </>;
}

function useSubmission(v: Viewer, isDirty: boolean, isBusy: boolean, prepare: (value: boolean) => void,
  preview: ReturnType<typeof useDraftPreview>, close: () => void) {
  const pending = useRef(false);
  return async (save: boolean, point?: CaretPoint | null, shouldContinue = false, mode: SaveMode = "as") => {
    if (pending.current || isBusy || preview.hasIssue) return;
    if (!isDirty && (save ? !v.document?.isDirty : point === undefined)) return;
    pending.current = true;
    prepare(true);
    try {
      const report = isDirty ? await preview.submitEdit() : undefined;
      if (report) {
        if (!report.edit || !await commit(v, report.edit, save, mode)) return;
      } else if (save && !await v.save(mode)) return;
      close();
      v.setTool(save ? "view" : "text");
      if (shouldContinue && report?.flow?.continuation) {
        v.setPageIndex(report.flow.continuation.pageIndex);
      } else if (point) {
        const move = report?.flow?.moves.find(item => item.index === point.sourceIndex);
        const item = v.draft?.items.find(i => i.index === point.sourceIndex);
        const target = move && item ? { ...point, pageIndex: move.pageIndex, y: move.y + item.height / 2 } : point;
        v.setPageIndex(target.pageIndex);
        v.queueCaret(target);
      }
    } catch {
      v.setError("Не удалось подготовить текст. Проверьте выбранный шрифт.");
    } finally {
      pending.current = false;
      prepare(false);
    }
  };
}

async function commit(v: Viewer, edit: TextEdit, save: boolean, mode: SaveMode) {
  if (save) return v.run(api => api.saveEdit(edit, mode), edit.pageIndex);
  return v.apply({ kind: "text", text: edit.text, index: edit.index, format: edit.format }, edit.pageIndex);
}

interface Commands {
  close: () => void;
  submit: (save: boolean) => void;
  isBusy: boolean;
}

function useKeys({ close, submit, isBusy, canFormat, change, format, viewer, isDirty }: Commands & {
  viewer: Viewer; isDirty: boolean;
  canFormat: boolean; change: (patch: Patch) => void; format: TextFormat;
}) {
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (isBusy || event.isComposing) return;
      if (event.key === "Escape") return close();
      if (!event.ctrlKey) return;
      if (event.code === "KeyZ" && !event.shiftKey && !isDirty && viewer.document?.canUndo &&
          event.target instanceof HTMLTextAreaElement) {
        event.preventDefault();
        close();
        void viewer.history("undo").then(ok => { if (ok) viewer.setTool("text"); });
        return;
      }
      const actions: Record<string, () => void> = {
        Enter: () => submit(false), KeyS: () => submit(true),
        KeyB: () => canFormat && change({ bold: !format.bold }),
        KeyI: () => canFormat && change({ italic: !format.italic }),
      };
      if (actions[event.code]) { event.preventDefault(); actions[event.code](); }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [isBusy, close, submit, change, format, canFormat, viewer, isDirty]);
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
  const pdfName = draft.target?.style?.family ?? "";
  const displayName = windowsFamily(pdfName) ?? pdfName.replace(/^DejaVu(?=Sans|Serif)/i, "DejaVu ");
  const updateFace = (family: Face) => {
    if (family !== "original") return change({ family });
    const base = startModel(draft, scope);
    set({ ...base, text: model.text });
  };
  return <fieldset disabled={isBusy || !canFormat} className="font-tools"
    onMouseDown={event => { if ((event.target as Element).closest("button")) event.preventDefault(); }}>
    {!draft.origin && <select aria-label="Область правки" title="Область правки" value={scope}
      disabled={isDirty} onChange={e => set(startModel(draft, e.target.value as Scope))}>
      <option value="fragment">Фрагмент</option><option value="line">Строка</option>
      <option value="paragraph">Абзац</option><option value="flow">Колонка</option>
    </select>}
    <select aria-label="Шрифт" title={original ? (displayName || "Исходный шрифт") : "Шрифт"} value={original ? "original" : format.family}
      onChange={e => updateFace(e.target.value as Face)}>
      {model.block.items.length > 0 &&
        <option value="original">PDF · {displayName || "Исходный"}</option>}
      <option value="sans">DejaVu Sans</option><option value="serif">DejaVu Serif</option>
      <option value="mono">DejaVu Mono</option>
    </select>
    <div className="point-size"><input type="number" aria-label="Размер шрифта" title="Размер шрифта, пт" min={MIN_FONT} max={MAX_FONT}
      step="0.5" value={format.size || ""} onChange={e => change({ size: Number(e.target.value) })} /><span>пт</span></div>
    <div className="divider" />
    <button aria-pressed={format.bold} title="Полужирный · Ctrl+B" aria-label="Полужирный"
      onClick={() => change({ bold: !format.bold })}><Bold /></button>
    <button aria-pressed={format.italic} title="Курсив · Ctrl+I" aria-label="Курсив"
      onClick={() => change({ italic: !format.italic })}><Italic /></button>
    <label className="text-color" title="Цвет текста">
      <span aria-hidden="true">A</span><i style={{ backgroundColor: format.color }} />
      <input type="color" aria-label="Цвет текста" value={format.color} onChange={e => change({ color: e.target.value })} />
    </label>
    <div className="divider" />
    {alignments.map(([key, title, Icon]) => <button key={key} aria-pressed={format.align === key}
      title={title} aria-label={title} onClick={() => change({ align: key })}><Icon /></button>)}
    <select value={format.lineHeight} aria-label="Межстрочный интервал" title="Межстрочный интервал"
      onChange={e => change({ lineHeight: Number(e.target.value) })}>
      {model.sourceFormat && !LEADING.includes(model.sourceFormat.lineHeight) &&
        <option value={model.sourceFormat.lineHeight}>{Number(model.sourceFormat.lineHeight.toFixed(2))}×</option>}
      {LEADING.map(n => <option key={n} value={n}>{n}×</option>)}
    </select>
    {scope === "paragraph" && model.text.includes("\n") &&
      <button className="join-lines" title="Объединить строки и переносить слова автоматически"
        aria-label="Объединить строки" onClick={() => {
          set({ ...model, text: joinRows(model.text) });
          draft.sheet.querySelector("textarea")?.focus({ preventScroll: true });
        }}><WrapText /><span>Объединить строки</span></button>}
  </fieldset>;
}

function Actions({ close, submit, isBusy, isDirty, remove }: Commands & { isDirty: boolean; remove: boolean }) {
  return <>
    <button disabled={isBusy} onClick={close} title="Отмена · Esc" aria-label="Отмена"><X /><span>Отмена</span></button>
    <button className={remove ? "primary remove-text" : "primary"} disabled={isBusy || !isDirty} title={remove ? "Удалить текст · Ctrl+Enter" : "Применить · Ctrl+Enter"}
      aria-label={remove ? "Удалить текст" : "Применить"} onClick={() => submit(false)}>
      {remove ? <Trash2 /> : <Check />}<span>{remove ? "Удалить текст" : "Применить"}</span>
    </button>
  </>;
}

function fieldStyle(draft: Draft, model: Model, cssWidth: number): CSSProperties {
  const { format, block } = model;
  const scale = cssWidth / draft.pageWidth;
  const pageHeight = draft.pageHeight * scale;
  const fontSize = Math.max(MIN_FONT, Math.min(format.size, MAX_FONT)) * scale;
  const first = block.items[0];
  const x = model.original && first?.style?.horizontal ? first.style.originX ?? first.x : first?.x ?? block.x;
  const y = first?.style?.horizontal ? first.style.baseline * pageHeight - fontSize : block.y * pageHeight;
  const top = Math.max(0, y - (format.lineHeight - 1) * fontSize / 2);
  return {
    top, left: Math.max(0, x) * 100 + "%", width: format.width * 100 + "%",
    fontSize, fontFamily: '"' + faceName(model) + '"', fontWeight: format.bold ? 700 : 400,
    fontStyle: format.italic ? "italic" : "normal", lineHeight: format.lineHeight,
    color: format.color, textAlign: format.align,
    maxHeight: "min(" + Math.max(fontSize * format.lineHeight, pageHeight - top) + "px, var(--editor-height))",
  };
}

function useVisibleField(field: React.RefObject<HTMLTextAreaElement | null>) {
  useLayoutEffect(() => {
    const input = field.current!;
    const workspace = input.closest<HTMLElement>(".workspace");
    if (!workspace) return;
    let height = workspace.clientHeight;
    let linesHeight = 0;
    const observer = new ResizeObserver(() => {
      if (!input.clientHeight || !workspace.clientHeight) return;
      const isShrinking = workspace.clientHeight < height;
      const hasGrown = linesHeight > 0 && input.clientHeight > linesHeight;
      height = workspace.clientHeight;
      linesHeight = input.clientHeight;
      const area = workspace.getBoundingClientRect();
      const bounds = input.getBoundingClientRect();
      if (!isShrinking && !hasGrown) return;
      if (bounds.bottom > area.bottom && (bounds.top < area.bottom || isShrinking)) {
        workspace.scrollTop += bounds.bottom - area.bottom;
      }
    });
    observer.observe(workspace);
    observer.observe(input);
    return () => observer.disconnect();
  }, [field]);
}

function useFieldPlacement(field: React.RefObject<HTMLTextAreaElement | null>, draft: Draft, model: Model, cssWidth: number) {
  const { block, format, original } = model;
  useLayoutEffect(() => {
    const input = field.current!;
    const first = block.items[0]?.style;
    if (!first?.horizontal && !draft.origin) return;
    let isActive = true;
    const align = () => {
      if (!isActive) return;
      const fontSize = parseFloat(getComputedStyle(input).fontSize);
      const baseline = first ? first.baseline * draft.sheet.clientHeight : block.y * draft.sheet.clientHeight + fontSize;
      input.parentElement!.style.top = Math.max(0, baseline - inputMetrics(input).baseline) + "px";
    };
    align();
    if (document.fonts.status === "loading") void document.fonts.ready.then(align);
    return () => { isActive = false; };
  }, [field, draft, block, format, original, cssWidth]);
}

function EditorField({ model, draft, isBusy, updateText, cssWidth, setLines }: Pick<Controls, "model" | "draft" | "isBusy"> & {
  cssWidth: number;
  updateText: (text: string) => void;
  setLines: (lines: number) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<{ scope: Scope; start: number; end: number } | null>(null);
  const { block, format } = model;
  useLayoutEffect(() => {
    const input = field.current!;
    const start = fragmentStart(block, draft.target);
    const offset = characterAt(draft.target?.text ?? "", draft.offset ?? 0, inputMetrics(input).measure);
    input.focus({ preventScroll: true });
    const saved = selection.current;
    if (saved?.scope === model.scope) input.setSelectionRange(saved.start, saved.end);
    else input.setSelectionRange(start + offset, start + offset);
    return () => {
      selection.current = { scope: model.scope, start: input.selectionStart, end: input.selectionEnd };
    };
  }, [model.scope]);
  useFieldPlacement(field, draft, model, cssWidth);
  useVisibleField(field);
  const masks = useMemo(() => block.items.map(item => ({ item, color: draft.background(item) })), [block, draft]);
  const style = fieldStyle(draft, model, cssWidth);
  useLayoutEffect(() => {
    const input = field.current!;
    const resize = () => {
      if (!input.isConnected) return;
      input.style.height = "auto";
      const height = input.scrollHeight;
      input.style.height = height + "px";
      const lineHeight = parseFloat(getComputedStyle(input).lineHeight);
      setLines(Math.round(height / lineHeight));
    };
    resize();
    if (document.fonts.status === "loading") void document.fonts.ready.then(resize);
  }, [block, draft, model.text, format, model.original, cssWidth]);
  return <>
    {masks.map(({ item, color }) => <div key={item.index} className="edit-mask"
      style={{ color, left: item.x * 100 + "%", top: item.y * 100 + "%", width: item.width * 100 + "%", height: item.height * 100 + "%" }} />)}
    <div className="inline-edit" style={style}>
      <textarea ref={field} aria-label="Текст фрагмента" autoComplete="off" spellCheck={false} rows={1}
        maxLength={MAX_PARAGRAPH} readOnly={isBusy} value={model.text}
        onChange={e => updateText(e.target.value.replaceAll("\t", "    "))} />
    </div>
  </>;
}
