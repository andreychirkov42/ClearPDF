import { useEffect, useState } from "react";
import type { Viewer } from "./useDocument";
import { InsertLayer, startAt, TextEditor } from "./TextEditor";
import { DrawLayer, Notes } from "./Annotations";
import { PageCanvas } from "./PageCanvas";
import { Search } from "./Search";
import { SelectText } from "./SelectText";
import { MAX_RATIO, renderWidth } from "./layout";
import { usePageFrame } from "./usePageFrame";
import { useViewport } from "./useViewport";

const PROGRESS_DELAY_MS = 350;

function Progress() {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), PROGRESS_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return isSlow ? <div className="progress" role="status">Обработка…</div> : null;
}

export function Workspace({ viewer: v }: { viewer: Viewer }) {
  const view = useViewport(v);
  const [active, setActive] = useState<HTMLDivElement | null>(null);
  const id = v.document!.id;
  const pages = v.draft && !view.pages.includes(v.draft.pageIndex)
    ? [...view.pages, v.draft.pageIndex].sort((a, b) => a - b) : view.pages;
  return <main className="workspace" ref={view.root} onScroll={view.onScroll} aria-busy={v.isBusy}>
    {v.isBusy && <Progress />}
    {!view.canScroll && v.isContinuous && <div className="hint">Для этого размера доступен постраничный просмотр</div>}
    {v.tool === "search" && <Search key={id} viewer={v} active={active} />}
    <div className="page-wrap" style={{ height: view.layout.height, width: v.cssWidth + 48 }}>
      {pages.map(index => {
        if (index >= v.document!.pageCount) return null;
        const slot = view.single ? 0 : index;
        const isCurrent = v.pageIndex === index;
        const top = view.layout.tops[slot];
        const height = view.layout.heights[slot];
        const ratio = view.ratios[view.isHuge ? 0 : index];
        return <div key={index} data-page={index + 1} aria-current={isCurrent ? "page" : undefined}
          ref={isCurrent ? setActive : undefined} className="page-sheet"
          style={{ width: v.cssWidth, height, top }}>
          {ratio > 0 && ratio <= MAX_RATIO ? <Sheet viewer={v} index={index} ratio={ratio} /> :
            <div className="sheet-status">{ratio === 0 ? "Загрузка…" : "Не удалось показать страницу такого размера."}</div>}
        </div>;
      })}
    </div>
  </main>;
}

function Sheet({ viewer: v, index, ratio }: { viewer: Viewer; index: number; ratio: number }) {
  const isCurrent = v.pageIndex === index;
  const width = renderWidth(v.cssWidth, ratio, window.devicePixelRatio);
  const { frame, error, isRendering } = usePageFrame(v.document!.id, index, width, isCurrent);
  const local: Viewer = { ...v, pageIndex: index, apply: change => v.apply(change, index) };
  if (error) return <div className="sheet-status warning" role={isCurrent ? "alert" : undefined}>{error}</div>;
  return <>
    {isCurrent && !frame && isRendering && <div className="progress" role="status">Загрузка страницы…</div>}
    {!frame && <div className="sheet-status">Страница {index + 1}</div>}
    {frame && <>
      <PageCanvas frame={frame} cssWidth={v.cssWidth} />
      {!v.draft && frame.documentId === v.document!.id && <div className="layer" key={v.tool}
        onDoubleClick={e => { if ((e.target as Element).matches(".selection-layer")) void startAt(e, local, frame); }}>
        {v.tool === "insert" && <InsertLayer viewer={local} frame={frame} />}
        {v.tool === "view" && <><SelectText viewer={local} /><Notes viewer={local} /></>}
        {(v.tool === "text" || v.tool === "image") && <TextEditor viewer={local} frame={frame} isCurrent={isCurrent} />}
        {(v.tool === "note" || v.tool === "highlight") && <DrawLayer viewer={local} />}
      </div>}
    </>}
  </>;
}
