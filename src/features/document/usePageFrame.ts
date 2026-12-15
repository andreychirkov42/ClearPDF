import { useEffect, useState } from "react";
import type { PageFrame } from "../../../shared/contracts";

const NEIGHBOR_DELAY = 85;
const ZOOM_DELAY = 110;
type RenderState = { id: string; frame?: PageFrame; error?: string; width: number };

export function usePageFrame(id: string, pageIndex: number, width: number, primary: boolean) {
  const [result, setResult] = useState<RenderState | null>(null);
  const isReady = result?.id === id && result.width === width;
  const isZooming = result?.frame?.documentId === id;
  useEffect(() => {
    if (isReady) return;
    let cancelled = false;
    async function render() {
      try {
        const response = await window.clearPdf!.renderPage(id, pageIndex, width);
        if (cancelled) return;
        setResult(response.ok ? { id, width, frame: response.value } : { id, width, error: response.error });
      } catch {
        if (!cancelled) setResult({ id, width, error: "Не удалось получить страницу. Откройте документ повторно." });
      }
    }
    const delay = isZooming ? ZOOM_DELAY : primary ? 0 : NEIGHBOR_DELAY;
    const timer = window.setTimeout(render, delay);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [id, pageIndex, width, primary, isReady, isZooming]);
  return { frame: result?.frame, error: isReady ? result.error : undefined, isRendering: !isReady };
}
