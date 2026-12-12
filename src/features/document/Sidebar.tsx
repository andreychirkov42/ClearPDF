import { useEffect, useRef, useState } from "react";
import { PageActions } from "./DocumentToolbar";
import type { Viewer } from "./useDocument";

const ROW = 180;
const THUMB_WIDTH = 126;
const OVERSCAN = 1;

export function Sidebar({ viewer: v }: { viewer: Viewer }) {
  const panel = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const [height, setHeight] = useState(window.innerHeight);
  const doc = v.document!;
  const start = Math.max(0, Math.floor(offset / ROW) - OVERSCAN);
  const limit = Math.min(doc.pageCount, Math.ceil((offset + height) / ROW) + OVERSCAN);
  useEffect(() => {
    const target = panel.current!;
    const observer = new ResizeObserver(() => setHeight(target.clientHeight));
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const target = panel.current!;
    const y = v.pageIndex * ROW;
    if (y < target.scrollTop || y + ROW > target.scrollTop + height) target.scrollTop = y;
    setOffset(target.scrollTop);
  }, [v.pageIndex, doc.id, height]);
  return <aside inert={!!v.draft}>
    <div className="panel-title">Страницы <span>{doc.pageCount}</span></div>
    <PageActions viewer={v} />
    <div className="thumbs" ref={panel} onScroll={e => setOffset(e.currentTarget.scrollTop)}>
      <div style={{ height: ROW * doc.pageCount }}>
        {Array.from({ length: Math.max(0, limit - start) }, (_, n) => start + n).map(index =>
          <button key={doc.id + ":" + index} style={{ top: index * ROW, height: ROW }}
            aria-current={v.pageIndex === index} disabled={v.isBusy} onClick={() => v.go(index)}
            aria-label={"Перейти на страницу " + (index + 1)}>
            <Thumb id={doc.id} index={index} />
            <span>{index + 1}</span>
          </button>)}
      </div>
    </div>
  </aside>;
}

function Thumb({ id, index }: { id: string; index: number }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let isCancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await window.clearPdf!.renderPage(id, index, THUMB_WIDTH);
        if (isCancelled) return;
        if (!result.ok) return setUrl("error");
        const { width, height, pixels } = result.value;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
        setUrl(canvas.toDataURL());
      } catch {
        if (!isCancelled) setUrl("error");
      }
    }, THUMB_DELAY);
    return () => { isCancelled = true; window.clearTimeout(timer); };
  }, [id, index]);
  if (!url || url === "error") return <div className="placeholder">{url ? "Нет эскиза" : ""}</div>;
  return <img alt="" src={url} />;
}

const THUMB_DELAY = 150;
