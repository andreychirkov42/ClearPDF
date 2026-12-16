import koffi, { type LibraryHandle } from "koffi";
import type { PdfiumApi } from "./bindings.js";

export const MAX_IMAGE_PIXELS = 16_777_216;
const MAX_IMAGE_SIDE = 32_768;
const BGRA = 4;
const PIXEL_BYTES = 4;
const GEOMETRY_TOLERANCE = 0.00001;
const ORIENTATION_TOLERANCE = 1e-8;

interface Rect { left: number; bottom: number; right: number; top: number }
interface Size { width: number; height: number }
interface Region extends Size { x: number; y: number }

export function imageBindings(library: LibraryHandle) {
  return {
    hasTransparency: library.func("int FPDFPageObj_HasTransparency(void *object)"),
    pixelSize: library.func("int FPDFImageObj_GetImagePixelSize(void *object, _Out_ unsigned int *w, _Out_ unsigned int *h)"),
    imageBitmap: library.func("void *FPDFImageObj_GetRenderedBitmap(void *document, void *page, void *object)"),
    bitmapWidth: library.func("int FPDFBitmap_GetWidth(void *bitmap)"),
    bitmapHeight: library.func("int FPDFBitmap_GetHeight(void *bitmap)"),
    bitmapStride: library.func("int FPDFBitmap_GetStride(void *bitmap)"),
    bitmapFormat: library.func("int FPDFBitmap_GetFormat(void *bitmap)"),
    bitmapData: library.func("void *FPDFBitmap_GetBuffer(void *bitmap)"),
  };
}

function readPlacement(api: PdfiumApi, object: unknown) {
  const clip = api.clipPath(object);
  if (clip && api.clipCount(clip) > 0) throw new Error("У изображения уже есть маска обрезки в PDF.");
  const matrix = new Float32Array(6);
  if (!api.objectMatrix(object, matrix) || !matrix.every(Number.isFinite)) {
    throw new Error("Не удалось прочитать положение изображения.");
  }
  return matrix;
}

function clampCentre(value: number, min: number, max: number, half: number) {
  if (half * 2 > max - min + GEOMETRY_TOLERANCE) {
    throw new Error("После поворота изображение выйдет за границы листа. Сначала уменьшите его.");
  }
  return Math.max(min + half, Math.min(max - half, value));
}

// Rotate in page coordinates, preserving the original stream, mask and proportions.
export function rotateImage(api: PdfiumApi, object: unknown, page: Rect) {
  const [a, b, c, d, x, y] = readPlacement(api, object);
  const midX = x + (a + c) / 2, midY = y + (b + d) / 2;
  const cx = clampCentre(midX, page.left, page.right, (Math.abs(b) + Math.abs(d)) / 2);
  const cy = clampCentre(midY, page.bottom, page.top, (Math.abs(a) + Math.abs(c)) / 2);
  const rotated = new Float32Array([b, -a, d, -c, cx - (b + d) / 2, cy + (a + c) / 2]);
  if (!rotated.every(Number.isFinite) || !api.setObjectMatrix(object, rotated)) {
    throw new Error("Не удалось повернуть изображение.");
  }
}

function pixelSize(api: PdfiumApi, object: unknown) {
  const w = [0], h = [0];
  if (!api.pixelSize(object, w, h) || !w[0] || !h[0] ||
      Math.max(w[0], h[0]) > MAX_IMAGE_SIDE || w[0] * h[0] > MAX_IMAGE_PIXELS) {
    throw new Error("Для обрезки нужно изображение до 16 мегапикселей.");
  }
  return { width: w[0], height: h[0] };
}

// Invert the image matrix, then flip the PDF's vertical axis to bitmap rows.
function cropRegion(matrix: Float32Array, box: Rect, size: Size) {
  const [a, b, c, d, e, f] = matrix;
  const det = a * d - b * c;
  const straight = Math.abs(b) + Math.abs(c) < ORIENTATION_TOLERANCE;
  const sideways = Math.abs(a) + Math.abs(d) < ORIENTATION_TOLERANCE;
  if (!det || (!straight && !sideways)) throw new Error("Обрезка доступна для изображений без наклона.");
  const at = (x: number, y: number) => ({
    x: (d * (x - e) - c * (y - f)) / det,
    y: 1 - (a * (y - f) - b * (x - e)) / det,
  });
  const first = at(box.left, box.top);
  const last = at(box.right, box.bottom);
  const edge = (fraction: number, limit: number) => {
    if (!Number.isFinite(fraction) || fraction < -GEOMETRY_TOLERANCE || fraction > 1 + GEOMETRY_TOLERANCE) {
      throw new Error("Область обрезки выходит за границы изображения.");
    }
    return Math.max(0, Math.min(limit, Math.round(fraction * limit)));
  };
  const x = edge(Math.min(first.x, last.x), size.width), y = edge(Math.min(first.y, last.y), size.height);
  const width = edge(Math.max(first.x, last.x), size.width) - x;
  const height = edge(Math.max(first.y, last.y), size.height) - y;
  if (!width || !height) throw new Error("Оставьте хотя бы один пиксель по ширине и высоте.");
  const left = x / size.width, bottom = 1 - (y + height) / size.height;
  const placement = new Float32Array([a * width / size.width, b * width / size.width,
    c * height / size.height, d * height / size.height, e + a * left + c * bottom, f + b * left + d * bottom]);
  if (!placement.every(Number.isFinite)) throw new Error("Некорректные размеры изображения.");
  return { x, y, width, height, placement };
}

function copyRegion(api: PdfiumApi, bitmap: unknown, size: Size, region: Region) {
  const stride = api.bitmapStride(bitmap);
  const buffer = api.bitmapData(bitmap);
  if (!buffer || api.bitmapWidth(bitmap) !== size.width || api.bitmapHeight(bitmap) !== size.height ||
      api.bitmapFormat(bitmap) !== BGRA || stride !== size.width * PIXEL_BYTES) {
    throw new Error("Не удалось получить пиксели изображения с прозрачностью.");
  }
  // Electron forbids external array buffers. Decode just the selected rows.
  const rowLength = region.width * PIXEL_BYTES;
  const result = Buffer.alloc(rowLength * region.height);
  for (let row = 0; row < region.height; row++) {
    const start = (region.y + row) * stride + region.x * PIXEL_BYTES;
    result.set(koffi.decode(buffer, start, "uint8_t", rowLength) as Uint8Array, row * rowLength);
  }
  return result;
}

export function cropImage(api: PdfiumApi, document: unknown, page: unknown, object: unknown, box: Rect) {
  const matrix = readPlacement(api, object);
  // A new image stream can carry pixel alpha, but it does not inherit the original graphics state.
  if (api.hasTransparency(object)) {
    throw new Error("Обрезка может изменить режим наложения или прозрачность изображения. Правка отменена.");
  }
  const size = pixelSize(api, object);
  const region = cropRegion(matrix, box, size);
  // Only the working copy is altered. Replacing the object drops this temporary matrix.
  const native = new Float32Array([size.width, 0, 0, size.height, 0, 0]);
  if (!api.setObjectMatrix(object, native)) throw new Error("Не удалось подготовить изображение.");
  const bitmap = api.imageBitmap(document, page, object);
  if (!bitmap) throw new Error("Не удалось прочитать изображение.");
  try {
    return { ...region, data: copyRegion(api, bitmap, size, region) };
  } finally {
    api.destroyBitmap(bitmap);
  }
}
