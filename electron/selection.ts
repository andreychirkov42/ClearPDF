import { dialog, nativeImage, type BrowserWindow } from "electron";
import { open } from "node:fs/promises";
import { imageSize } from "image-size";
import type { Change, Result } from "../shared/contracts.js";

const MAX_PIXELS = 16_777_216;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_PDF_BYTES = 256 * 1024 * 1024;
const CHANNELS = 4;

async function readSelection(path: string, limit: number) {
  const file = await open(path, "r");
  try {
    const stats = await file.stat();
    if (!stats.isFile() || !stats.size || stats.size > limit) return null;
    const buffer = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    return buffer;
  } finally {
    await file.close();
  }
}

function decode(bytes: Buffer) {
  const { width, height, type } = imageSize(bytes);
  if ((type !== "png" && type !== "jpg") || !width || !height || width * height > MAX_PIXELS) return null;
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty() || image.getSize().width !== width || image.getSize().height !== height) return null;
  const bgra = image.toBitmap();
  if (bgra.length !== width * height * CHANNELS) return null;
  const pixels = Buffer.alloc(bgra.length);
  for (let i = 0; i < pixels.length; i += CHANNELS) {
    const alpha = bgra[i + 3];
    const scale = alpha ? 255 / alpha : 0;
    pixels[i] = Math.min(255, Math.round(bgra[i + 2] * scale));
    pixels[i + 1] = Math.min(255, Math.round(bgra[i + 1] * scale));
    pixels[i + 2] = Math.min(255, Math.round(bgra[i] * scale));
    pixels[i + 3] = alpha;
  }
  return { pixels, pixelWidth: width, pixelHeight: height };
}

export async function prepareChange(parent: BrowserWindow, change: Change): Promise<Result<Change | null>> {
  if (!(change.kind === "image" && change.action === "replace") &&
    !(change.kind === "pages" && change.action === "append")) return { ok: true, value: change };
  const isImage = change.kind === "image";
  const selection = await dialog.showOpenDialog(parent, {
    title: isImage ? "Заменить изображение" : "Добавить страницы PDF в конец",
    properties: ["openFile"],
    filters: [isImage ? { name: "Изображение", extensions: ["jpg", "jpeg", "png"] } :
      { name: "PDF-документы", extensions: ["pdf"] }],
  });
  if (selection.canceled || !selection.filePaths[0]) return { ok: true, value: null };
  const bytes = await readSelection(selection.filePaths[0], isImage ? MAX_IMAGE_BYTES : MAX_PDF_BYTES);
  if (change.kind === "pages") return bytes ? { ok: true, value: { ...change, extra: bytes } } :
    { ok: false, error: "Выберите PDF размером до 256 МБ." };
  const bitmap = bytes && decode(bytes);
  if (!bitmap) return { ok: false, error: "Выберите PNG или JPEG до 32 МБ и 16 мегапикселей." };
  return { ok: true, value: { ...change, ...bitmap } };
}
