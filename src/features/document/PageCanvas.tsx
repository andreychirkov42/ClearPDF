import { useLayoutEffect, useRef } from "react";
import type { PageFrame } from "../../../shared/contracts";

export function PageCanvas({ frame, cssWidth }: { frame: PageFrame; cssWidth: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const pixels = new Uint8ClampedArray(frame.pixels);
    context.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
  }, [frame]);
  return (
    <canvas
      ref={canvas}
      width={frame.width}
      height={frame.height}
      style={{ width: cssWidth, height: cssWidth * frame.height / frame.width }}
      aria-label={`Страница ${frame.pageIndex + 1}`}
    />
  );
}
