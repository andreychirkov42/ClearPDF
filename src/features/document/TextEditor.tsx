import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent } from "react";
import type { Box, ImageObject, PageFrame, TextObject } from "../../../shared/contracts";
import { textAt } from "./caret";
import { Crop, RotateCw } from "lucide-react";
import { CropPanel } from "./CropPanel";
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

const SAMPLE_MARGIN = 2;
const PIXEL_BYTES = 4;
const SAMPLE_POSITIONS = [0.2, 0.5, 0.8];

function backgroundAt({ width, height, pixels }: PageFrame, box: Box) {
  const colors = new Map<string, number>();
  const top = Math.floor(box.y * height) - SAMPLE_MARGIN;
  const bottom = Math.ceil((box.y + box.height) * height) + SAMPLE_MARGIN;
  for (const fraction of SAMPLE_POSITIONS) {
    const x = Math.floor((box.x + box.width * fraction) * width);
    if (x < 0 || x >= width) continue;
    for (const y of [top, bottom]) {
      if (y < 0 || y >= height) continue;
      const offset = (y * width + x) * PIXEL_BYTES;
      const color = `rgb(${pixels[offset]}, ${pixels[offset + 1]}, ${pixels[offset + 2]})`;
      colors.set(color, (colors.get(color) ?? 0) + 1);
    }
  }
  return [...colors].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "white";
}

function draftBase(frame: PageFrame, sheet: HTMLElement) {
  return { id: frame.documentId, pageIndex: frame.pageIndex, sheet, background: (box: Box) => backgroundAt(frame, box),
    pageWidth: frame.pageWidth ?? frame.width, pageHeight: frame.pageHeight ?? frame.height };
}

export async function startAt(event: MouseEvent, v: Viewer, frame: PageFrame) {
  if (v.isBusy || v.document?.isReadOnly || v.tool !== "view" || !event.detail) return;
  const { sheet, x, y } = locate(event);
  try {
    const result = await window.clearPdf!.textObjects(frame.documentId, frame.pageIndex);
    if (!sheet.isConnected || !sheet.querySelector(".selection-layer")) return;
    if (!result.ok) return v.setError(result.error);
    const target = textAt(result.value, { x, y });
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
  const host = useRef<HTMLDivElement>(null);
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
  useLayoutEffect(() => {
    const point = v.pendingCaret;
    if (!isText || !point || point.pageIndex !== frame.pageIndex || !items || v.isBusy) return;
    const sheet = host.current?.closest<HTMLElement>(".page-sheet");
    const texts = items as readonly TextObject[];
    const target = textAt(texts, point);
    v.queueCaret(null);
    if (!sheet || !target) return;
    v.begin({ ...draftBase(frame, sheet), target, items: texts, offset: (point.x - target.x) / target.width });
  }, [v, isText, items, frame]);
  const close = () => { select(null); v.setError(null); };
  function edit(event: MouseEvent, item: Item) {
    if (!("text" in item)) return select(item);
    const { sheet, x } = locate(event);
    const offset = event.detail ? (x - item.x) / item.width : 1;
    v.begin({ ...draftBase(frame, sheet), target: item, items: items as TextObject[], offset });
  }
  return <div ref={host}>
    {items?.map((item, index) => <button key={item.index} className={isText ? "hit type-hit" : "hit"}
      aria-label={"text" in item ? item.text : "Изображение " + (index + 1)}
      style={position(item)} onClick={event => edit(event, item)} disabled={v.isBusy} />)}
    {isCurrent && items && !items.length && <div className="hint">{isText ?
      "Нет доступных фрагментов текста. Возможно, это скан." : "Нет доступных изображений"}</div>}
    {selected && <ImageDialog viewer={v} item={selected} frame={frame} close={close} />}
  </div>;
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

function ImageDialog({ viewer: v, item, frame, close }: DialogProps & { item: ImageObject; frame: PageFrame }) {
  const [box, setBox] = useState(item);
  const [isCropping, setCropping] = useState(false);
  const hasChanges = box !== item && (box.x !== item.x || box.y !== item.y || box.width !== item.width || box.height !== item.height);
  if (isCropping) return <Modal title="Обрезка изображения" viewer={v} close={close}>
    <CropPanel item={item} viewer={v} frame={frame} back={() => { setCropping(false); v.setError(null); }} />
  </Modal>;
  const apply = (action: "move" | "replace" | "delete") =>
    v.apply({ ...box, kind: "image", action });
  const fields = [["x", "Слева"], ["y", "Сверху"], ["width", "Ширина"], ["height", "Высота"]] as const;
  const invalid = box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 ||
    box.x + box.width > 1 + Number.EPSILON || box.y + box.height > 1 + Number.EPSILON;
  return <Modal title="Изображение" viewer={v} close={close}>
    <div className="image-tools">
      <button className="secondary" disabled={v.isBusy || invalid || hasChanges}
        onClick={() => v.apply({ ...item, kind: "image", action: "rotate" })}><RotateCw />Повернуть на 90°</button>
      <button className="secondary" disabled={v.isBusy || invalid || hasChanges}
        onClick={() => { setCropping(true); v.setError(null); }}><Crop />Обрезать</button>
    </div>
    <p>{hasChanges ? "Перед поворотом или обрезкой примените новые размеры." : "Положение и размер в процентах от страницы."}</p>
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
