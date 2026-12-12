import { useEffect, useState, type ReactNode, type MouseEvent } from "react";
import type { Box, ImageObject, PageFrame, TextObject } from "../../../shared/contracts";
import type { Viewer } from "./useDocument";

export function position(box: Box) {
  return { left: box.x * 100 + "%", top: box.y * 100 + "%",
    width: box.width * 100 + "%", height: box.height * 100 + "%" };
}

type Props = { viewer: Viewer; frame: PageFrame };

function locate(event: MouseEvent) {
  const sheet = event.currentTarget.closest<HTMLElement>(".page-sheet")!;
  const bounds = sheet.getBoundingClientRect();
  const x = (event.clientX - bounds.left) / bounds.width;
  const y = (event.clientY - bounds.top) / bounds.height;
  return { sheet, x, y };
}

function draftBase(frame: PageFrame, sheet: HTMLElement) {
  return { id: frame.documentId, pageIndex: frame.pageIndex, sheet,
    pageWidth: frame.pageWidth ?? frame.width, pageHeight: frame.pageHeight ?? frame.height };
}

export async function startAt(event: MouseEvent, v: Viewer, frame: PageFrame) {
  if (v.isBusy || v.document?.isReadOnly || v.tool !== "view" || !event.detail) return;
  const { sheet, x, y } = locate(event);
  try {
    const result = await window.clearPdf!.textObjects(frame.documentId, frame.pageIndex);
    if (!sheet.isConnected || !sheet.querySelector(".selection-layer")) return;
    if (!result.ok) return v.setError(result.error);
    const target = result.value.find(item => x >= item.x && x <= item.x + item.width &&
      y >= item.y && y <= item.y + item.height);
    if (!target) return;
    v.begin({ ...draftBase(frame, sheet), target, items: result.value, offset: (x - target.x) / target.width });
  } catch {
    v.setError("Не удалось выбрать фрагмент на странице.");
  }
}

export function InsertLayer({ viewer: v, frame }: Props) {
  return <div className="insert-layer" onClick={event => {
    const { sheet, x, y } = locate(event);
    v.begin({ ...draftBase(frame, sheet), origin: { x, y }, items: [] });
  }} />;
}

export function TextEditor({ viewer: v, frame, isCurrent }: Props & { isCurrent: boolean }) {
  type Item = TextObject | ImageObject;
  const [items, setItems] = useState<readonly Item[] | null>(null);
  const [selected, select] = useState<ImageObject | null>(null);
  const isText = v.tool === "text";
  const id = v.document!.id;
  useEffect(() => {
    let isCancelled = false;
    const load = isText ? window.clearPdf!.textObjects : window.clearPdf!.images;
    load(id, v.pageIndex).then(result => {
      if (isCancelled) return;
      if (result.ok) setItems(result.value);
      else v.setError(result.error);
    }).catch(() => { if (!isCancelled) v.setError("Не удалось получить объекты страницы."); });
    return () => { isCancelled = true; };
  }, [id, v.pageIndex, isText, v.setError]);
  const close = () => { select(null); v.setError(null); };
  function edit(event: MouseEvent, item: Item) {
    if (!("text" in item)) return select(item);
    const { sheet, x } = locate(event);
    const offset = event.detail ? (x - item.x) / item.width : 1;
    v.begin({ ...draftBase(frame, sheet), target: item, items: items as TextObject[], offset });
  }
  return <>
    {items?.map((item, index) => <button key={item.index} className={isText ? "hit type-hit" : "hit"}
      aria-label={"text" in item ? item.text : "Изображение " + (index + 1)}
      style={position(item)} onClick={event => edit(event, item)} disabled={v.isBusy} />)}
    {isCurrent && items && !items.length && <div className="hint">{isText ?
      "Нет доступных фрагментов текста. Возможно, это скан." : "Нет доступных изображений"}</div>}
    {selected && <ImageDialog viewer={v} item={selected} close={close} />}
  </>;
}

type DialogProps = { viewer: Viewer; close: () => void };
export function Modal({ viewer: v, close, title, children }: DialogProps & { title: string; children: ReactNode }) {
  return <dialog className="edit-dialog" aria-label={title} ref={element => {
    if (element && !element.open) element.showModal();
  }} onCancel={e => { e.preventDefault(); if (!v.isBusy) close(); }}>
    <h2>{title}</h2>
    {children}
    {v.error && <div role="alert" className="warning">{v.error}</div>}
  </dialog>;
}

function ImageDialog({ viewer: v, item, close }: DialogProps & { item: ImageObject }) {
  const [box, setBox] = useState(item);
  const apply = (action: "move" | "replace" | "delete") =>
    v.apply({ ...box, kind: "image", action });
  const fields = [["x", "Слева"], ["y", "Сверху"], ["width", "Ширина"], ["height", "Высота"]] as const;
  const invalid = box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 ||
    box.x + box.width > 1 + Number.EPSILON || box.y + box.height > 1 + Number.EPSILON;
  return <Modal title="Изображение" viewer={v} close={close}>
    <p>Положение и размер в процентах от страницы. Новый PNG или JPEG займёт эту область.</p>
    <div className="dimensions">{fields.map(([key, title]) =>
      <label key={key}>{title}, %
        <input type="number" step="any" min={0} max={100} value={Number((box[key] * 100).toFixed(4))}
          onChange={e => setBox({ ...box, [key]: Number(e.target.value) / 100 })} /></label>)}
    </div>
    {invalid && <p className="warning">Изображение должно помещаться на странице.</p>}
    <div className="dialog-actions">
      <button className="danger" disabled={v.isBusy} onClick={() => apply("delete")}>Удалить</button>
      <button disabled={v.isBusy} onClick={close}>Отмена</button>
      <button className="secondary" disabled={v.isBusy || invalid} onClick={() => apply("replace")}>Заменить</button>
      <button className="primary" disabled={v.isBusy || invalid} onClick={() => apply("move")}>Применить</button>
    </div>
  </Modal>;
}
