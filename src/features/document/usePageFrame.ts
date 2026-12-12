import { useEffect, useState } from "react";
import type { PageFrame } from "../../../shared/contracts";

const NEIGHBOR_DELAY = 85;
const ZOOM_DELAY = 110;
type RenderState = { frame?: PageFrame; error?: string; width: number };

export function usePageFrame(id: string, pageIndex: number, width: number, primary: boolean) {
  const [result, setResult] = useState<RenderState | null>(null);
  const isReady = result?.width === width;
  const hasFrame = !!result?.frame;
  useEffect(() => {
    if (isReady) return;
    let cancelled = false;
    async function render() {
      try {
        const response = await window.clearPdf!.renderPage(id, pageIndex, width);
        if (cancelled) return;
        setResult(response.ok ? { width, frame: response.value } : { width, error: response.error });
      } catch {
        if (!cancelled) setResult({ width, error: "Не удалось получить страницу. Откройте документ повторно." });
      }
    }
    const delay = hasFrame ? ZOOM_DELAY : primary ? 0 : NEIGHBOR_DELAY;
    const timer = window.setTimeout(render, delay);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [id, pageIndex, width, primary, isReady, hasFrame]);
  return { frame: result?.frame, error: result?.error, isRendering: !isReady };
}
