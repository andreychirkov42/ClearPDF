import { useState } from "react";
import { ArrowDownToLine, ArrowLeftRight, ChevronLeft, ChevronRight, FilePlus2, Image,
  Files, Minus, MousePointer2, PanelLeft, Plus, RotateCw, Search, StickyNote, Trash2, Type, TextCursorInput } from "lucide-react";
import { MarkerButton } from "./Annotations";
import type { PageEdit } from "../../../shared/contracts";
import type { Viewer, Tool } from "./useDocument";

export function DocumentToolbar({ viewer: v, isPanel, toggle }: {
  viewer: Viewer; isPanel: boolean; toggle: () => void;
}) {
  const doc = v.document;
  if (!doc) return null;
  const select = (tool: Tool) => v.setTool(v.tool === tool ? "view" : tool);
  return <nav className="toolbar" aria-label="Инструменты">
    <button aria-pressed={isPanel} aria-label="Миниатюры" title="Миниатюры" onClick={toggle}><PanelLeft /></button>
    <div className="divider" />
    <button aria-label="Просмотр" title="Просмотр · Esc" aria-pressed={v.tool === "view"} onClick={() => select("view")}>
      <MousePointer2 /></button>
    {!doc.isReadOnly && tools.map(([tool, title, Icon]) => {
      if (tool === "highlight") return <MarkerButton key={tool} viewer={v} />;
      const name = tool === "text" && v.tool === tool ? "Завершить правку" : title;
      return <button key={tool} data-tool={tool} aria-label={name} title={name} disabled={v.isBusy} aria-pressed={v.tool === tool}
        onClick={() => select(tool)}><Icon /><span>{tool === "text" && v.tool === tool ? "Завершить" : title}</span></button>;
    })}
    <div className="spacer" />
    <button aria-pressed={v.isContinuous} aria-label="Непрерывная прокрутка"
      title={v.isContinuous ? "Перейти к одной странице" : "Непрерывная прокрутка"}
      onClick={() => v.setContinuous(!v.isContinuous)}><Files /></button>
    <button title="Поиск · Ctrl+F" aria-label="Поиск" aria-pressed={v.tool === "search"}
      onClick={() => select("search")}><Search /></button>
    <div className="divider" />
    <div className="zoom-tools">
      <button title="Уменьшить масштаб" aria-label="Уменьшить масштаб" disabled={!v.canZoomOut || v.isBusy} onClick={v.zoomOut}><Minus /></button>
      <button title="Исходный масштаб" onClick={v.reset}>{Math.round(v.zoom * 100)}%</button>
      <button title="Увеличить масштаб" aria-label="Увеличить масштаб" disabled={!v.canZoomIn || v.isBusy} onClick={v.zoomIn}><Plus /></button>
    </div>
    <button aria-label="По ширине" title="По ширине" aria-pressed={v.isFitted} onClick={v.fit}><ArrowLeftRight /></button>
  </nav>;
}

const tools = [
  ["text", "Изменить текст", Type], ["insert", "Добавить текст", TextCursorInput], ["image", "Изображения", Image],
  ["highlight"], ["note", "Заметка", StickyNote],
] as const;

export function Navigation({ viewer: v }: { viewer: Viewer }) {
  const [isTyping, setTyping] = useState(false);
  if (!v.document) return null;
  const number = v.pageIndex + 1;
  const count = v.document.pageCount;
  return <div className="navigation">
    <button onClick={v.previous} disabled={v.isBusy || number === 1} aria-label="Предыдущая страница"><ChevronLeft /></button>
    {isTyping ? <input autoFocus aria-label="Номер страницы" defaultValue={number} type="number" min={1} max={count}
      onFocus={e => e.currentTarget.select()} onBlur={() => setTyping(false)} onKeyDown={e => {
        if (e.key === "Escape") setTyping(false);
        if (e.key !== "Enter" || !e.currentTarget.checkValidity() || !e.currentTarget.value) return;
        v.go(Number(e.currentTarget.value) - 1);
        setTyping(false);
      }}/> : <button title="Перейти на страницу" onClick={() => setTyping(true)}>{number} / {count}</button>}
    <button onClick={v.next} disabled={v.isBusy || number === count} aria-label="Следующая страница"><ChevronRight /></button>
  </div>;
}

export function PageActions({ viewer: v }: { viewer: Viewer }) {
  const [action, setAction] = useState<PageEdit["action"] | null>(null);
  const [target, setTarget] = useState(1);
  if (!v.document || v.document.isReadOnly) return null;
  const total = v.document.pageCount;
  const pageIndex = v.pageIndex;
  const apply = (value: PageEdit["action"]) => v.apply({ kind: "pages", action: value, pageIndex, target: target - 1 });
  return <div className="page-actions">
    {pageTools.map(([key, title, Icon]) =>
      <button key={key} aria-label={title} title={title} disabled={v.isBusy ||
        (total === 1 && key !== "rotate" && key !== "append")} onClick={() => {
          if (key === "rotate" || key === "append") return void apply(key);
          setTarget(pageIndex + 1);
          setAction(key);
        }}><Icon /></button>)}
    {action && <dialog className="edit-dialog" ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={() => setAction(null)}>
      <h2>{pageTools.find(item => item[0] === action)?.[1]}</h2>
      {action === "move" ? <label>Новая позиция
        <input type="number" min={1} max={total} value={target} onChange={e => setTarget(Number(e.target.value))} />
      </label> : <p>{action === "delete" ? "Убрать страницу " + (pageIndex + 1) + " из документа?" :
        "Оставить в рабочей копии только страницу " + (pageIndex + 1) + "? Оригинал останется на диске."}</p>}
      <div className="dialog-actions">
        <button disabled={v.isBusy} onClick={() => setAction(null)}>Отмена</button>
        <button className="primary" disabled={v.isBusy || (action === "move" &&
          (!Number.isInteger(target) || target < 1 || target > total || target === pageIndex + 1))}
          onClick={() => { setAction(null); void apply(action); }}>Применить</button>
      </div>
    </dialog>}
  </div>;
}

const pageTools = [
  ["rotate", "Повернуть вправо", RotateCw], ["move", "Переместить страницу", ArrowLeftRight],
  ["extract", "Извлечь страницу", ArrowDownToLine], ["delete", "Удалить страницу", Trash2],
  ["append", "Добавить PDF", FilePlus2],
] as const;
