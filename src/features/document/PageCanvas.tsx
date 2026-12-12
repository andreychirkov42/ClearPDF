import { memo, useLayoutEffect, useRef } from "react";
import type { PageFrame } from "../../../shared/contracts";

export const PageCanvas = memo(function PageCanvas({ frame, cssWidth }: { frame: PageFrame; cssWidth: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const source = frame.pixels;
    const pixels = source.buffer instanceof ArrayBuffer
      ? new Uint8ClampedArray(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8ClampedArray(source);
    context.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
  }, [frame]);
  return (
    <canvas
      ref={canvas}
      width={frame.width}
      height={frame.height}
      style={{ width: cssWidth, height: "100%" }}
      aria-label={`Страница ${frame.pageIndex + 1}`}
    />
  );
});
