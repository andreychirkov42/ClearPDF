import type { LibraryHandle } from "koffi";
import { cropImage, imageBindings, MAX_IMAGE_PIXELS, rotateImage } from "./image-tools.js";
import type { Box, ImageObject, NoteObject, ObjectEdit } from "../../shared/contracts.js";
import { DEFAULT_MARKER, isMarkerStyle, MAX_MARKER_OPACITY } from "../../shared/contracts.js";
import type { PdfiumApi } from "./bindings.js";

const IMAGE = 3;
const GRID = 1_000_000;
const MAX_PAGE_OBJECTS = 100_000;
const MAX_IMAGES = 3000;
const BYTES_PER_PIXEL = 4;
const MAX_CHANNEL = 255;
const BGRA = 4;
const NOTE = 1;
const HIGHLIGHT = 9;
const PRINT = 4;
const NOTE_SIZE = 20;
const MAX_NOTE_LENGTH = 2048;
const MAX_ANNOTATIONS = 10_000;
const MAX_NOTES = 1000;
const MAX_NOTE_BYTES = (8192 + 1) * 2;

type ImageEdit = Extract<ObjectEdit, { kind: "image" }>;
type AnnotationEdit = Exclude<ObjectEdit, ImageEdit>;

export function objectBindings(library: LibraryHandle) {
  return {
    ...imageBindings(library),
    unproject: library.func("int FPDF_DeviceToPage(void *page, int x, int y, int width, int height, int rotation, int dx, int dy, _Out_ double *px, _Out_ double *py)"),
    newImage: library.func("void *FPDFPageObj_NewImageObj(void *document)"),
    setImageBitmap: library.func("int FPDFImageObj_SetBitmap(void *pages, int count, void *object, void *bitmap)"),
    annotationCount: library.func("int FPDFPage_GetAnnotCount(void *page)"),
    annotationAt: library.func("void *FPDFPage_GetAnnot(void *page, int index)"),
    annotationType: library.func("int FPDFAnnot_GetSubtype(void *annotation)"),
    annotationRect: library.func("int FPDFAnnot_GetRect(void *annotation, void *rect)"),
    annotationContents: library.func("unsigned long FPDFAnnot_GetStringValue(void *annotation, const char *key, void *buffer, unsigned long length)"),
    createAnnotation: library.func("void *FPDFPage_CreateAnnot(void *page, int subtype)"),
    closeAnnotation: library.func("void FPDFPage_CloseAnnot(void *annotation)"),
    setRect: library.func("int FPDFAnnot_SetRect(void *annotation, const void *rect)"),
    setColor: library.func("int FPDFAnnot_SetColor(void *annotation, int type, unsigned int red, unsigned int green, unsigned int blue, unsigned int alpha)"),
    setContents: library.func("int FPDFAnnot_SetStringValue(void *annotation, const char *key, const void *value)"),
    setFlags: library.func("int FPDFAnnot_SetFlags(void *annotation, int flags)"),
    setQuad: library.func("int FPDFAnnot_AppendAttachmentPoints(void *annotation, const void *quad)"),
  };
}

function screenPoint(api: PdfiumApi, page: unknown, px: number, py: number) {
  const x = [0], y = [0];
  if (!api.project(page, 0, 0, GRID, GRID, 0, px, py, x, y)) {
    throw new Error("Не удалось определить положение изображения.");
  }
  return { x: x[0] / GRID, y: y[0] / GRID };
}

function imageBounds(api: PdfiumApi, object: unknown) {
  const left = [0], bottom = [0], right = [0], top = [0];
  if (!api.getBounds(object, left, bottom, right, top)) {
    throw new Error("Не удалось определить границы изображения.");
  }
  return { left: left[0], bottom: bottom[0], right: right[0], top: top[0] };
}

export function listImages(api: PdfiumApi, page: unknown): ImageObject[] {
  const count = api.countObjects(page);
  if (count < 0 || count > MAX_PAGE_OBJECTS) throw new Error("Слишком сложная страница для правки изображений.");
  const images: ImageObject[] = [];
  for (let index = 0; index < count; index++) {
    const object = api.objectAt(page, index);
    if (!object || api.objectType(object) !== IMAGE) continue;
    const { left, bottom, right, top } = imageBounds(api, object);
    const a = screenPoint(api, page, left, bottom);
    const b = screenPoint(api, page, right, top);
    const width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
    if (!width || !height) continue;
    if (images.length >= MAX_IMAGES) throw new Error("На странице слишком много изображений.");
    images.push({ index, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width, height });
  }
  return images;
}

function pagePoint(api: PdfiumApi, page: unknown, x: number, y: number) {
  const px = [0], py = [0];
  if (!api.unproject(page, 0, 0, GRID, GRID, 0, Math.round(x * GRID), Math.round(y * GRID), px, py)) {
    throw new Error("Не удалось вычислить координаты страницы.");
  }
  return { x: px[0], y: py[0] };
}

function pageBounds(api: PdfiumApi, page: unknown, { x, y, width, height }: Box) {
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
    width < 1 / GRID || height < 1 / GRID || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
    throw new Error("Выберите область в пределах страницы.");
  }
  const a = pagePoint(api, page, x, y);
  const b = pagePoint(api, page, x + width, y + height);
  return {
    left: Math.min(a.x, b.x), bottom: Math.min(a.y, b.y),
    right: Math.max(a.x, b.x), top: Math.max(a.y, b.y),
  };
}

function resizedMatrix(api: PdfiumApi, page: unknown, object: unknown, target: Box) {
  const matrix = new Float32Array(6);
  if (!api.objectMatrix(object, matrix)) throw new Error("Не удалось прочитать положение изображения.");
  const [a, b, c, d, e, f] = matrix;
  const from = imageBounds(api, object);
  const to = pageBounds(api, page, target);
  const sx = (to.right - to.left) / (from.right - from.left);
  const sy = (to.top - to.bottom) / (from.top - from.bottom);
  const result = new Float32Array([
    a * sx, b * sy, c * sx, d * sy,
    to.left + (e - from.left) * sx, to.bottom + (f - from.bottom) * sy,
  ]);
  if (!result.every(Number.isFinite)) throw new Error("Некорректный размер изображения.");
  return result;
}

function loadPixels(edit: ImageEdit, placement: Float32Array) {
  const { pixels, pixelWidth: w, pixelHeight: h } = edit;
  if (!w || !h || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 ||
    w * h > MAX_IMAGE_PIXELS || !(pixels instanceof Uint8Array) || pixels.length !== w * h * BYTES_PER_PIXEL) {
    throw new Error("Не удалось прочитать пиксели изображения.");
  }
  const data = Buffer.from(pixels);
  for (let offset = 0; offset < data.length; offset += BYTES_PER_PIXEL) {
    data[offset] = pixels[offset + 2];
    data[offset + 2] = pixels[offset];
  }
  return { width: w, height: h, data, placement };
}

function embedPixels(api: PdfiumApi, object: unknown, { width, height, data }: ReturnType<typeof loadPixels>) {
  const bitmap = api.createBitmap(width, height, BGRA, data, width * BYTES_PER_PIXEL);
  if (!bitmap) throw new Error("Не удалось загрузить изображение.");
  try {
    if (!api.setImageBitmap(null, 0, object, bitmap)) throw new Error("Не удалось встроить изображение.");
  } finally {
    api.destroyBitmap(bitmap);
  }
}

function insertReplacement(api: PdfiumApi, page: unknown, document: unknown, index: number, pixels: ReturnType<typeof loadPixels>) {
  // Image streams can be shared across pages. Insert an independent object at the same z-position.
  const image = api.newImage(document);
  if (!image) throw new Error("Не удалось создать изображение.");
  try {
    embedPixels(api, image, pixels);
    if (!api.setObjectMatrix(image, pixels.placement)) throw new Error("Не удалось разместить изображение.");
  } catch (error) {
    api.destroyObject(image);
    throw error;
  }
  if (!api.insertObject(page, image, index)) throw new Error("Не удалось вставить изображение.");
}

function updateImage(api: PdfiumApi, page: unknown, document: unknown, edit: ImageEdit) {
  const { index, action } = edit;
  if (!Number.isSafeInteger(index) || index < 0 || index >= api.countObjects(page)) {
    throw new Error("Выберите изображение на странице.");
  }
  const object = api.objectAt(page, index);
  if (!object || api.objectType(object) !== IMAGE) throw new Error("Выбранный объект не является изображением.");
  if (action === "rotate") {
    rotateImage(api, object, pageBounds(api, page, { x: 0, y: 0, width: 1, height: 1 }));
  } else if (action === "move") {
    const matrix = resizedMatrix(api, page, object, edit);
    if (!api.setObjectMatrix(object, matrix)) throw new Error("Не удалось переместить изображение.");
  } else {
    if (action === "replace" || action === "crop") {
      const pixels = action === "crop" ? cropImage(api, document, page, object, pageBounds(api, page, edit))
        : loadPixels(edit, resizedMatrix(api, page, object, edit));
      insertReplacement(api, page, document, index, pixels);
    } else if (action !== "delete") throw new Error("Недопустимая операция с изображением.");
    if (!api.removeObject(page, object)) throw new Error("Не удалось удалить изображение.");
    api.destroyObject(object);
  }
  if (!api.generate(page)) throw new Error("Не удалось обновить страницу.");
}

function noteBounds(api: PdfiumApi, page: unknown, edit: Extract<ObjectEdit, { kind: "note" }>) {
  if (!edit.text.trim() || edit.text.length > MAX_NOTE_LENGTH || edit.text.includes("\0") ||
    ![edit.x, edit.y].every(value => value >= 0 && value <= 1)) {
    throw new Error("Проверьте текст и положение заметки.");
  }
  const width = Math.min(1, NOTE_SIZE / api.getPageWidth(page));
  const height = Math.min(1, NOTE_SIZE / api.getPageHeight(page));
  return { x: Math.min(edit.x, 1 - width), y: Math.min(edit.y, 1 - height), width, height };
}

function annotationColor(edit: AnnotationEdit) {
  const style = edit.kind === "note" ? { color: DEFAULT_MARKER.color, opacity: MAX_MARKER_OPACITY } : edit;
  if (!isMarkerStyle(style)) throw new Error("Проверьте цвет и непрозрачность маркера.");
  const { color = DEFAULT_MARKER.color, opacity = DEFAULT_MARKER.opacity } = style;
  const [red, green, blue] = Buffer.from(color.slice(1), "hex");
  return [red, green, blue, Math.round(MAX_CHANNEL * opacity / MAX_MARKER_OPACITY)] as const;
}

function annotate(api: PdfiumApi, page: unknown, edit: AnnotationEdit) {
  const color = annotationColor(edit);
  const box = edit.kind === "note" ? noteBounds(api, page, edit) : edit;
  const { left, top, right, bottom } = pageBounds(api, page, box);
  const annotation = api.createAnnotation(page, edit.kind === "note" ? NOTE : HIGHLIGHT);
  if (!annotation) throw new Error("Не удалось создать аннотацию.");
  try {
    const rect = new Float32Array([left, top, right, bottom]);
    if (!api.setRect(annotation, rect) || !api.setFlags(annotation, PRINT) ||
      !api.setColor(annotation, 0, ...color)) {
      throw new Error("Не удалось настроить аннотацию.");
    }
    if (edit.kind === "note") {
      const value = Buffer.from(edit.text + "\0", "utf16le");
      if (!api.setContents(annotation, "Contents", value)) throw new Error("Не удалось добавить заметку.");
    } else {
      const quad = new Float32Array([left, top, right, top, left, bottom, right, bottom]);
      if (!api.setQuad(annotation, quad)) throw new Error("Не удалось выделить область.");
    }
  } finally {
    api.closeAnnotation(annotation);
  }
}

export function applyObjectEdit(api: PdfiumApi, page: unknown, edit: ObjectEdit, document: unknown): void {
  if (edit.kind === "image") updateImage(api, page, document, edit);
  else annotate(api, page, edit);
}

function readNote(api: PdfiumApi, page: unknown, annotation: unknown, index: number): NoteObject | null {
  if (api.annotationType(annotation) !== NOTE) return null;
  const length = api.annotationContents(annotation, "Contents", null, 0);
  if (length <= 2 || length > MAX_NOTE_BYTES || length % 2 !== 0) return null;
  const bytes = Buffer.alloc(length);
  if (api.annotationContents(annotation, "Contents", bytes, length) !== length) return null;
  const text = bytes.toString("utf16le", 0, length - 2);
  if (!text.trim()) return null;
  const rect = new Float32Array(4);
  if (!api.annotationRect(annotation, rect) || !rect.every(Number.isFinite)) return null;
  const [left, top, right, bottom] = rect;
  const a = screenPoint(api, page, left, top);
  const b = screenPoint(api, page, right, bottom);
  return { index, text, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) };
}

export function listNotes(api: PdfiumApi, page: unknown): NoteObject[] {
  const count = api.annotationCount(page);
  if (count < 0 || count > MAX_ANNOTATIONS) throw new Error("Не удалось прочитать список аннотаций страницы.");
  const notes: NoteObject[] = [];
  for (let index = 0; index < count; index++) {
    const annotation = api.annotationAt(page, index);
    if (!annotation) continue;
    try {
      const note = readNote(api, page, annotation, index);
      if (!note) continue;
      if (notes.length >= MAX_NOTES) throw new Error("На странице слишком много заметок.");
      notes.push(note);
    } finally {
      api.closeAnnotation(annotation);
    }
  }
  return notes;
}
