import { useEffect, useState, type ReactNode } from "react";
import type { Box, ImageObject, TextObject } from "../../../shared/contracts";
import type { Viewer } from "./useDocument";

export function position(box: Box) {
  return { left: box.x * 100 + "%", top: box.y * 100 + "%",
    width: box.width * 100 + "%", height: box.height * 100 + "%" };
}

export function TextEditor({ viewer: v, isCurrent }: { viewer: Viewer; isCurrent: boolean }) {
  type Item = TextObject | ImageObject;
  const [items, setItems] = useState<readonly Item[] | null>(null);
  const [selected, select] = useState<Item | null>(null);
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
  return <>
    {items?.map((item, index) => <button key={item.index} className="hit"
      aria-label={"text" in item ? item.text : "Изображение " + (index + 1)}
      style={position(item)} onClick={() => select(item)} disabled={v.isBusy} />)}
    {isCurrent && items && !items.length && <div className="hint">{isText ?
      "Нет доступных фрагментов текста. Возможно, это скан." : "Нет доступных изображений"}</div>}
    {selected && ("text" in selected ? <EditDialog viewer={v} item={selected} close={close} /> :
      <ImageDialog viewer={v} item={selected} close={close} />)}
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

function EditDialog({ viewer: v, item, close }: DialogProps & { item: TextObject }) {
  const [text, setText] = useState(item.text);
  const [substitute, setSubstitute] = useState(false);
  const disabled = v.isBusy || !text.trim() || (text === item.text && !substitute);
  const change = { index: item.index, text, substitute };
  const save = () => v.run(api => api.saveEdit({
    ...change, documentId: v.document!.id, pageIndex: v.pageIndex,
  }), v.pageIndex);
  return <Modal title="Изменить текст" viewer={v} close={close}>
    <form onSubmit={event => { event.preventDefault(); void v.apply({ ...change, kind: "text" }); }}>
      <label>Текст фрагмента
        <input value={text} autoFocus disabled={v.isBusy} maxLength={2048}
          onChange={event => { setText(event.target.value); v.setError(null); }} />
      </label>
      <label className="check"><input type="checkbox" checked={substitute}
        onChange={event => setSubstitute(event.target.checked)} />Заменить шрифт на DejaVu Sans</label>
      <p>Если в исходном шрифте нет нужных букв, выберите замену. Ширина строки может измениться.</p>
      <div className="dialog-actions">
        <button type="button" disabled={v.isBusy} onClick={close}>Отмена</button>
        <button type="button" className="secondary" disabled={disabled} onClick={save}>Сохранить копию</button>
        <button className="primary" disabled={disabled}>Применить</button>
      </div>
    </form>
  </Modal>;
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
