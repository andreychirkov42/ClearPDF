import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { ImageObject, PageFrame } from "../../../shared/contracts";
import type { Viewer } from "./useDocument";
import "./image-tools.css";

interface Props {
  item: ImageObject;
  frame: PageFrame;
  viewer: Viewer;
  back: () => void;
}

const full = { left: 0, top: 0, right: 0, bottom: 0 };
const edges = [["left", "Слева"], ["top", "Сверху"], ["right", "Справа"], ["bottom", "Снизу"]] as const;
const PERCENT = 100;
const MIN_DRAG = 1;
const PREVIEW_HEIGHT = 210;

function pointer(event: PointerEvent<HTMLDivElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  const percent = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * PERCENT);
  return { x: percent((event.clientX - box.x) / box.width), y: percent((event.clientY - box.y) / box.height) };
}

function Preview({ item, frame, trim, setTrim }: Pick<Props, "item" | "frame"> & {
  trim: typeof full; setTrim: (value: typeof full) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const width = Math.max(1, Math.round(frame.width * item.width));
  const height = Math.max(1, Math.round(frame.height * item.height));
  useLayoutEffect(() => {
    const source = frame.pixels;
    const pixels = source.buffer instanceof ArrayBuffer
      ? new Uint8ClampedArray(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8ClampedArray(source);
    const image = new ImageData(pixels, frame.width, frame.height);
    canvas.current?.getContext("2d")?.putImageData(image, -Math.round(frame.width * item.x), -Math.round(frame.height * item.y));
  }, [frame, item]);
  function drag(event: PointerEvent<HTMLDivElement>) {
    const a = start.current;
    if (!a || !event.isPrimary) return;
    const b = pointer(event);
    if (Math.abs(b.x - a.x) < MIN_DRAG || Math.abs(b.y - a.y) < MIN_DRAG) return;
    setTrim({ left: Math.min(a.x, b.x), right: PERCENT - Math.max(a.x, b.x),
      top: Math.min(a.y, b.y), bottom: PERCENT - Math.max(a.y, b.y) });
  }
  return <div className="crop-preview" style={{ width: PREVIEW_HEIGHT * width / height, aspectRatio: width / height }}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = pointer(e);
    }} onPointerMove={drag} onLostPointerCapture={() => { start.current = null; }}>
    <canvas ref={canvas} width={width} height={height} aria-label="Область изображения на странице" />
    <div className="crop-area" style={{ inset: [trim.top, trim.right, trim.bottom, trim.left].join("% ") + "%" }} />
  </div>;
}

export function CropPanel({ item, frame, viewer: v, back }: Props) {
  const [trim, setTrim] = useState(full);
  const { left, top, right, bottom } = trim;
  const width = PERCENT - left - right, height = PERCENT - top - bottom;
  const isInvalid = width <= 0 || height <= 0 || Object.values(trim).some(n => n < 0 || !Number.isFinite(n));
  const isChanged = width < PERCENT || height < PERCENT;
  const apply = () => v.apply({
    kind: "image", action: "crop", index: item.index,
    x: item.x + item.width * left / PERCENT, y: item.y + item.height * top / PERCENT,
    width: item.width * width / PERCENT, height: item.height * height / PERCENT,
  });
  return <>
    <Preview item={item} frame={frame} trim={isInvalid ? full : trim} setTrim={setTrim} />
    <p>Выделите нужную часть мышью или укажите, сколько срезать с каждого края.</p>
    <div className="dimensions crop-fields">{edges.map(([key, title]) =>
      <label key={key}>{title}, %
        <input type="number" step="any" min={0} max={PERCENT} value={trim[key]}
          onChange={e => setTrim({ ...trim, [key]: Number(e.target.value) })} /></label>)}
    </div>
    {isInvalid && <p className="warning">Оставьте часть изображения внутри рамки.</p>}
    <div className="dialog-actions">
      <button disabled={v.isBusy} onClick={back}>Назад</button>
      <button disabled={v.isBusy} onClick={() => { setTrim(full); v.setError(null); }}>Сбросить</button>
      <button className="primary" disabled={v.isBusy || isInvalid || !isChanged} onClick={apply}>Применить обрезку</button>
    </div>
  </>;
}
