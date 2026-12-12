import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { DocumentInfo, PageFrame } from "../../../shared/contracts";

export const PAGE_CSS_WIDTH = 820;
const MAX_RENDER_WIDTH = 4096;

export function usePageFrame(
  document: DocumentInfo | null,
  pageIndex: number,
  zoom: number,
  setError: Dispatch<SetStateAction<string | null>>,
) {
  const id = document?.id;
  const [frame, setFrame] = useState<PageFrame | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  useEffect(() => {
    if (!id || !window.clearPdf) return;
    let isCancelled = false;
    setIsRendering(true);
    setError(null);
    const width = Math.min(MAX_RENDER_WIDTH, Math.round(PAGE_CSS_WIDTH * zoom * window.devicePixelRatio));
    window.clearPdf.renderPage(id, pageIndex, width)
      .then((result) => {
        if (isCancelled) return;
        if (result.ok) setFrame(result.value);
        else setError(result.error);
      })
      .catch(() => {
        if (!isCancelled) setError("Не удалось получить страницу. Откройте документ повторно.");
      })
      .finally(() => {
        if (!isCancelled) setIsRendering(false);
      });
    return () => { isCancelled = true; };
  }, [id, pageIndex, zoom, setError]);
  return { frame, isRendering, cssWidth: PAGE_CSS_WIDTH * zoom };
}
