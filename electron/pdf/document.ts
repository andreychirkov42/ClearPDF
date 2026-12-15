import { checkFlow, reflow, type CheckedPages } from "./flow.js";
import { matchesText, previewFailure } from "./preview.js";
import { findOnPage, selectOnPage } from "./find.js";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { isTextEdit, type Point, type TextSelection, type TextPreview, type EditRequest, type SessionInfo, type TextEdit, type DocumentInfo, type PageFrame } from "../../shared/contracts.js";
import { loadPdfium, type PdfiumApi } from "./bindings.js";
import { openSource, memorySource, type PdfSource } from "./read-file.js";

import { listText, replaceText, withPage } from "./text.js";
import { publishCopy, serialize } from "./save.js";

import { listNotes, listImages, applyObjectEdit } from "./objects.js";
import { editPages } from "./pages.js";
import type { DocumentSnapshot } from "./protocol.js";

const MAX_DIMENSION_BATCH = 128;
const HISTORY_LIMIT = 20;
const HISTORY_BYTES = 192 * 1024 * 1024;
const MAX_RENDER_WIDTH = 4096;
const MAX_RENDER_PIXELS = 16 * 1024 * 1024;
const PIXEL_BYTES = 4;
const BITMAP_BGRA = 4;
const RENDER_ANNOTATIONS_RGBA = 0x01 | 0x10;
const PREVIEW_WIDTH = 480;
const PREVIEW_PIXEL_LIMIT = 800_000;
const WHITE = 0xffffffff;
let isRuntimeActive = false;

interface OpenDocument {
  readonly bytes?: Buffer;
  readonly handle: unknown;
  readonly source: PdfSource;
  readonly info: DocumentInfo;
}

export class PdfDocument {
  private readonly api: PdfiumApi;
  private current: OpenDocument | null = null;
  private past: OpenDocument[] = [];
  private future: OpenDocument[] = [];
  private savedId = "";
  private isDisposed = false;

  constructor(libraryPath: string) {
    if (isRuntimeActive) throw new Error("PDFium уже запущен в этом процессе.");
    this.api = loadPdfium(libraryPath);
    this.api.initialize();
    isRuntimeActive = true;
  }

  open(filePath: string): SessionInfo {
    this.assertActive();
    const source = openSource(filePath);
    const handle = source.load(this.api);
    if (!handle) {
      const code = this.api.getLastError();
      source.release();
      throw new Error(code === 4
        ? "Документ защищён паролем. Ввод пароля пока разрабатывается."
        : "PDFium не смог открыть документ. Проверьте, что файл является исправным PDF.");
    }
    try {
      const pageCount = this.api.getPageCount(handle);
      source.check();
      if (pageCount <= 0) throw new Error("В документе отсутствуют доступные страницы.");
      const info = { id: randomUUID(), name: basename(filePath), pageCount, fileSize: source.size };
      this.closeCurrent();
      this.current = { handle, source, info };
      this.savedId = info.id;
      return this.describe(this.current);
    } catch (error) {
      this.api.closeDocument(handle);
      source.release();
      throw error;
    }
  }

  get sourceIdentity() {
    return this.current?.source.identity;
  }

  snapshot(): DocumentSnapshot | undefined {
    const doc = this.current;
    if (!doc?.bytes) return undefined;
    return { info: doc.info, bytes: doc.bytes, isDirty: doc.info.id !== this.savedId };
  }

  restore(snapshot: DocumentSnapshot): SessionInfo {
    this.assertActive();
    const next = this.loadSnapshot(snapshot.info, snapshot.bytes);
    this.closeCurrent();
    this.savedId = snapshot.isDirty ? "" : next.info.id;
    this.current = next;
    return this.describe(next);
  }

  private loadSnapshot(info: DocumentInfo, bytes: Uint8Array) {
    if (!bytes.byteLength || bytes.byteLength !== info.fileSize || !info.id || info.pageCount < 1) {
      throw new Error("Повреждена резервная версия документа.");
    }
    const restored = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const source = memorySource(restored);
    const handle = source.load(this.api);
    if (!handle) throw new Error("Не удалось восстановить документ.");
    try {
      if (this.api.getPageCount(handle) !== info.pageCount) {
        throw new Error("Количество страниц в резервной версии изменилось.");
      }
      return { handle, source, info, bytes: restored };
    } catch (error) {
      this.api.closeDocument(handle);
      throw error;
    }
  }

  private freezeSource(doc: OpenDocument) {
    if (doc.bytes) return { ...doc, bytes: doc.bytes };
    const frozen = this.loadSnapshot(doc.info, doc.source.readAll());
    this.release(doc);
    return frozen;
  }

  private requirePage(documentId: string, pageIndex: number) {
    this.assertActive();
    const document = this.current;
    if (!document || document.info.id !== documentId) {
      throw new Error("Документ уже закрыт или заменён другим.");
    }
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= document.info.pageCount) {
      throw new Error("Страница отсутствует в документе.");
    }
    document.source.check();
    return document;
  }

  private editableDocument(id: string, pageIndex: number) {
    const document = this.requirePage(id, pageIndex);
    if (this.api.signatureCount(document.handle) !== 0 || this.api.securityRevision(document.handle) !== -1) {
      throw new Error("Для подписанных и защищённых PDF доступен только просмотр.");
    }
    return document;
  }

  textObjects(id: string, pageIndex: number) {
    const document = this.requirePage(id, pageIndex);
    const items = withPage(this.api, document.handle, pageIndex, page => listText(this.api, page));
    document.source.check();
    return items;
  }

  private describe(doc: OpenDocument): SessionInfo {
    return { ...doc.info, canUndo: !!this.past.length, canRedo: !!this.future.length,
      isDirty: doc.info.id !== this.savedId,
      isReadOnly: this.api.signatureCount(doc.handle) !== 0 || this.api.securityRevision(doc.handle) !== -1 };
  }

  dimensions(documentId: string, start: number, count: number): number[] {
    const doc = this.requirePage(documentId, start);
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_DIMENSION_BATCH) {
      throw new Error("Недопустимое количество страниц для расчёта размеров.");
    }
    const length = Math.min(count, doc.info.pageCount - start);
    const ratios = Array.from({ length }, (_, offset) => {
      const size = new Float32Array(2);
      if (!this.api.pageSize(doc.handle, start + offset, size)) return 0;
      const [width, height] = size;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 0;
      return height / width;
    });
    doc.source.check();
    return ratios;
  }

  selection(documentId: string, pageIndex: number, from: Point, to: Point): TextSelection | null {
    const doc = this.requirePage(documentId, pageIndex);
    const selection = withPage(this.api, doc.handle, pageIndex, page => selectOnPage(this.api, page, from, to));
    doc.source.check();
    return selection;
  }

  find(id: string, index: number, query: string, start: number) {
    const doc = this.requirePage(id, index);
    const hit = withPage(this.api, doc.handle, index, page => findOnPage(this.api, page, query, start));
    doc.source.check();
    return hit;
  }

  notes(id: string, pageIndex: number) {
    const doc = this.requirePage(id, pageIndex);
    const notes = withPage(this.api, doc.handle, pageIndex, page => listNotes(this.api, page));
    doc.source.check();
    return notes;
  }

  images(id: string, pageIndex: number) {
    const doc = this.editableDocument(id, pageIndex);
    const images = withPage(this.api, doc.handle, pageIndex, page => listImages(this.api, page));
    doc.source.check();
    return images;
  }

  history(id: string, direction: "undo" | "redo") {
    const doc = this.requirePage(id, 0);
    const isUndo = direction === "undo";
    const [next, ...rest] = isUndo ? this.past : this.future;
    if (!next) throw new Error("История изменений пуста.");
    next.source.check();
    const needsOriginal = !next.bytes && next.info.id !== this.savedId;
    const restored = needsOriginal ? this.freezeSource(next) : next;
    this.past = isUndo ? rest : [doc, ...this.past];
    this.future = isUndo ? [doc, ...this.future] : rest;
    this.current = { ...restored, info: { ...restored.info, name: doc.info.name } };
    return this.describe(this.current);
  }

  saveCopy(id: string, path: string, copyOnly = false) {
    if (copyOnly) {
      const source = this.editableDocument(id, 0);
      publishCopy(path, source.source.readAll());
      return this.describe(source);
    }
    const doc = this.freezeSource(this.editableDocument(id, 0));
    this.current = doc;
    publishCopy(path, doc.bytes);
    this.current = { ...doc, info: { ...doc.info, name: basename(path) } };
    this.savedId = id;
    return this.describe(this.current);
  }

  preview(edit: TextEdit): TextPreview {
    if (!isTextEdit(edit)) throw new Error("Проверьте текст и параметры оформления.");
    const { source } = this.editableDocument(edit.documentId, edit.pageIndex);
    const result = this.withWorkingCopy(source, working => {
      try {
        if (edit.format?.flow) {
          const { flow } = reflow(this.api, working, edit);
          if (flow.lastPage === edit.pageIndex) return { kind: "ok" as const, flow };
          const isPull = flow.returned.length > 0;
          const next = isPull ? edit.pageIndex : edit.pageIndex + 1;
          const continuation = withPage(this.api, working, next, page => {
            const ratio = this.api.getPageHeight(page) / this.api.getPageWidth(page);
            const width = Math.min(PREVIEW_WIDTH, Math.floor(Math.sqrt(PREVIEW_PIXEL_LIMIT / ratio)));
            if (width > 0) return this.renderLoadedPage(page, edit.documentId, next, width);
          });
          return { kind: "ok" as const, flow: isPull ? { ...flow, previous: continuation } : { ...flow, continuation } };
        }
        return withPage(this.api, working, edit.pageIndex, (page): TextPreview => {
          let isTight = false;
          const expected = replaceText(this.api, page, edit, working, () => { isTight = true; });
          const actual = listText(this.api, page, false);
          if (!matchesText(actual, expected)) return { kind: "font" };
          return isTight ? { kind: "ok", tight: true } : { kind: "ok" };
        });
      } catch (error) {
        return previewFailure(error);
      }
    });
    source.check();
    return result;
  }

  saveEdit(edit: TextEdit, path: string, copyOnly = false) {
    if (!isTextEdit(edit)) throw new Error("Проверьте текст и параметры оформления.");
    const original = this.editableDocument(edit.documentId, edit.pageIndex);
    const result = this.modify(original.source, { ...edit, change: { ...edit, kind: "text" } });
    return this.commit(original, result.bytes, edit.pageIndex, result.expected, path, copyOnly);
  }

  async apply(edit: EditRequest) {
    const { documentId, pageIndex, change } = edit;
    const original = this.editableDocument(documentId, pageIndex);
    if (change.kind === "pages") {
      const input = original.bytes ?? original.source.readAll();
      const bytes = await editPages(input, change);
      this.requirePage(documentId, pageIndex);
      return this.commit(original, bytes, pageIndex);
    }
    const { expected, bytes } = this.modify(original.source, edit);
    return this.commit(original, bytes, pageIndex, expected);
  }

  private withWorkingCopy<T>(source: PdfSource, use: (working: unknown) => T): T {
    const working = source.load(this.api);
    if (!working) throw new Error("Не удалось создать рабочую копию.");
    try {
      return use(working);
    } finally {
      this.api.closeDocument(working);
    }
  }

  private modify(source: PdfSource, { change, pageIndex, documentId }: EditRequest) {
    return this.withWorkingCopy(source, working => {
      if (change.kind === "text" && change.format?.flow) {
        const input = { ...change, documentId, pageIndex };
        if (!isTextEdit(input)) throw new Error("Проверьте параметры переноса.");
        const { expected } = reflow(this.api, working, input);
        return { expected, bytes: serialize(this.api, working) };
      }
      const expected = withPage(this.api, working, pageIndex, page => {
        if (change.kind === "text") {
          const edit = { ...change, pageIndex, documentId };
          if (!isTextEdit(edit)) throw new Error("Проверьте текст и параметры оформления.");
          return replaceText(this.api, page, edit, working);
        }
        if (change.kind !== "pages") applyObjectEdit(this.api, page, change, working);
        return undefined;
      });
      return { expected, bytes: serialize(this.api, working) };
    });
  }

  private commit(original: OpenDocument, bytes: Buffer, pageIndex: number, expected?: readonly string[] | CheckedPages, path?: string, copyOnly = false) {
    const source = memorySource(bytes);
    const handle = source.load(this.api);
    if (!handle) throw new Error("Не удалось прочитать изменённый документ.");
    try {
      const pageCount = this.api.getPageCount(handle);
      if (pageCount <= 0) throw new Error("В документе отсутствуют доступные страницы.");
      if (expected && "pages" in expected) checkFlow(this.api, handle, expected);
      else if (expected) {
        const actual = withPage(this.api, handle, pageIndex, page => listText(this.api, page, false));
        if (pageCount !== original.info.pageCount || !matchesText(actual, expected)) {
          throw new Error("Шрифт или структура страницы не позволяют сохранить текст без искажений.");
        }
      }
      const name = path ? basename(path) : original.info.name;
      const info = { id: randomUUID(), name, fileSize: bytes.length, pageCount };
      original.source.check();
      if (path) {
        publishCopy(path, bytes);
        if (copyOnly) {
          this.api.closeDocument(handle);
          return this.describe(original);
        }
        this.savedId = info.id;
      }
      this.pushHistory(original);
      this.current = { handle, source, info, bytes };
      return this.describe(this.current);
    } catch (error) {
      this.api.closeDocument(handle);
      throw error;
    }
  }

  private pushHistory(original: OpenDocument) {
    this.future.forEach(doc => this.release(doc));
    this.future = [];
    let size = original.info.fileSize;
    let keep = 0;
    for (const entry of this.past) {
      size += entry.info.fileSize;
      if (size > HISTORY_BYTES || keep + 1 >= HISTORY_LIMIT) break;
      keep++;
    }
    this.past.slice(keep).forEach(doc => this.release(doc));
    this.past = [original, ...this.past.slice(0, keep)];
  }

  render(documentId: string, pageIndex: number, width: number): PageFrame {
    const document = this.requirePage(documentId, pageIndex);
    if (!Number.isInteger(width) || width < 1 || width > MAX_RENDER_WIDTH) {
      throw new Error("Размер страницы для отображения выходит за допустимые пределы.");
    }
    const frame = withPage(this.api, document.handle, pageIndex,
      page => this.renderLoadedPage(page, documentId, pageIndex, width));
    document.source.check();
    return frame;
  }

  private renderLoadedPage(page: unknown, documentId: string, pageIndex: number, width: number): PageFrame {
    const started = performance.now();
    const pageWidth = this.api.getPageWidth(page);
    const pageHeight = this.api.getPageHeight(page);
    const height = Math.round(width * pageHeight / pageWidth);
    if (!Number.isFinite(height) || height < 1 || width * height > MAX_RENDER_PIXELS) {
      throw new Error("Страница слишком велика для выбранного масштаба.");
    }
    const pixels = Buffer.alloc(width * height * PIXEL_BYTES);
    const bitmap = this.api.createBitmap(width, height, BITMAP_BGRA, pixels, width * PIXEL_BYTES);
    if (!bitmap) throw new Error("Недостаточно памяти для отображения страницы.");
    try {
      if (!this.api.fillBitmap(bitmap, 0, 0, width, height, WHITE)) {
        throw new Error("Не удалось подготовить изображение страницы.");
      }
      this.api.renderBitmap(bitmap, page, 0, 0, width, height, 0, RENDER_ANNOTATIONS_RGBA);
      return { documentId, pageIndex, width, height, pageWidth, pageHeight, pixels, renderMs: performance.now() - started };
    } finally {
      this.api.destroyBitmap(bitmap);
    }
  }

  private release(doc: OpenDocument) {
    this.api.closeDocument(doc.handle);
    doc.source.release();
  }

  private closeCurrent() {
    if (this.current) this.release(this.current);
    [...this.past, ...this.future].forEach(doc => this.release(doc));
    this.past = [];
    this.future = [];
    this.current = null;
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.closeCurrent();
    this.api.destroy();
    isRuntimeActive = false;
    this.isDisposed = true;
  }

  private assertActive(): void {
    if (this.isDisposed) throw new Error("Процесс обработки документа завершён.");
  }
}
