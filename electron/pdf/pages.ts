import { logFailure } from "../diagnostics.js";
import {
  degrees, EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFName, PDFPageLeaf, PDFRef, PDFStream,
} from "pdf-lib";
import type { PageEdit } from "../../shared/contracts.js";

const MAX_PDF_SIZE = 256 * 1024 * 1024;
const QUARTER_TURN = 90;
const FULL_TURN = 360;
const PROTECTED = "Для подписанных и защищённых PDF доступен только просмотр.";
const FORM_WARNING = "Операция может повредить поля формы. Выберите PDF без интерактивных форм.";

export class PageError extends Error {}

function hasSignature(dict: PDFDict): boolean {
  const type = dict.lookup(PDFName.of("Type"));
  return type === PDFName.of("Sig") || type === PDFName.of("DocTimeStamp") ||
    dict.has(PDFName.of("ByteRange")) ||
    (dict.lookup(PDFName.of("FT")) === PDFName.of("Sig") && dict.has(PDFName.of("V")));
}

function checkFeatures(document: PDFDocument, canPreserveForms: boolean): void {
  if (document.catalog.has(PDFName.of("Perms"))) throw new PageError(PROTECTED);
  const form = document.catalog.lookup(PDFName.of("AcroForm"));
  if (form instanceof PDFDict && form.has(PDFName.of("XFA"))) throw new PageError(FORM_WARNING);
  const fields = form instanceof PDFDict ? form.lookup(PDFName.of("Fields")) : undefined;
  const hasFields = Boolean(form) && (!(fields instanceof PDFArray) || fields.size() > 0);
  let hasWidget = false;
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (hasSignature(object)) throw new PageError(PROTECTED);
    if (object.lookup(PDFName.of("Subtype")) === PDFName.of("Widget")) hasWidget = true;
  }
  if (canPreserveForms) return;
  if (hasFields || hasWidget) throw new PageError(FORM_WARNING);
  for (const page of document.getPages()) {
    const annotations = page.node.Annots();
    if (!annotations) continue;
    for (let index = 0; index < annotations.size(); index++) {
      const dict = annotations.lookup(index, PDFDict);
      if (dict.lookup(PDFName.of("Subtype")) === PDFName.of("Widget")) throw new PageError(FORM_WARNING);
    }
  }
}

async function loadSource(bytes: Uint8Array | undefined, canPreserveForms: boolean) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_PDF_SIZE) {
    throw new PageError("Выберите непустой PDF размером до 256 МБ.");
  }
  const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  checkFeatures(document, canPreserveForms);
  if (!document.getPageCount()) throw new PageError("В PDF нет страниц.");
  return document;
}

function checkIndex(index: number | undefined, count: number): asserts index is number {
  if (index === undefined || !Number.isSafeInteger(index) || index < 0 || index >= count) {
    throw new PageError("Страница отсутствует в документе.");
  }
}

function movePage(document: PDFDocument, index: number, target?: number): void {
  checkIndex(target, document.getPageCount());
  if (target === index) return;
  const page = document.getPage(index);
  // A move across page-tree branches changes inherited resources and dimensions.
  for (const name of PDFPageLeaf.InheritableEntries) {
    const key = PDFName.of(name);
    const inherited = page.node.getInheritableAttribute(key);
    if (inherited) page.node.set(key, inherited);
  }
  const crop = page.getCropBox();
  page.setCropBox(crop.x, crop.y, crop.width, crop.height);
  page.setRotation(page.getRotation());
  document.removePage(index);
  document.insertPage(target, page);
}

function checkNavigation(dict: PDFDict) {
  const action = dict.lookup(PDFName.of("S"));
  if (dict.has(PDFName.of("Dest")) || dict.has(PDFName.of("Dests")) ||
      action === PDFName.of("GoTo") || action === PDFName.of("Named")) {
    throw new PageError("Операция может повредить внутренние ссылки PDF.");
  }
}

// removePage only detaches a leaf. pdf-lib writes all indirect objects, including detached content.
function prunePages({ catalog, context }: PDFDocument) {
  const visible = new Set<PDFRef>();
  catalog.Pages().traverse((node, ref) => {
    if (node instanceof PDFPageLeaf) visible.add(ref);
  });
  const retained = new Set<PDFRef>();
  const pending = Object.values(context.trailerInfo);
  while (pending.length) {
    const entry = pending.pop();
    if (entry instanceof PDFRef) {
      if (retained.has(entry)) continue;
      retained.add(entry);
    }
    const value = context.lookup(entry);
    if (value instanceof PDFPageLeaf && (!(entry instanceof PDFRef) || !visible.has(entry))) {
      throw new PageError("Внутренние ссылки PDF сохраняют скрытую страницу. Операция отменена.");
    }
    const object = value instanceof PDFStream ? value.dict : value;
    if (object instanceof PDFDict) {
      checkNavigation(object);
      for (const child of object.values()) pending.push(child);
    } else if (object instanceof PDFArray) {
      for (const child of object.asArray()) pending.push(child);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!retained.has(ref)) context.delete(ref);
  }
}

async function applyEdit(document: PDFDocument, edit: PageEdit): Promise<PDFDocument> {
  const { action, pageIndex } = edit;
  checkIndex(pageIndex, document.getPageCount());
  switch (action) {
    case "rotate": {
      const page = document.getPage(pageIndex);
      page.setRotation(degrees((page.getRotation().angle + QUARTER_TURN + FULL_TURN) % FULL_TURN));
      return document;
    }
    case "delete":
      if (document.getPageCount() === 1) throw new PageError("Нельзя удалить единственную страницу.");
      if (document.catalog.has(PDFName.of("Outlines")) || document.catalog.has(PDFName.of("PageLabels"))) {
        throw new PageError("Удаление может повредить закладки или нумерацию страниц PDF.");
      }
      document.removePage(pageIndex);
      return document;
    case "move":
      movePage(document, pageIndex, edit.target);
      return document;
    case "extract": {
      const output = await PDFDocument.create();
      const [page] = await output.copyPages(document, [pageIndex]);
      output.addPage(page);
      return output;
    }
    case "append": {
      const extra = await loadSource(edit.extra, false);
      const pages = await document.copyPages(extra, extra.getPageIndices());
      for (const page of pages) document.addPage(page);
      return document;
    }
    default:
      throw new PageError("Выберите операцию со страницами.");
  }
}

export async function editPages(bytes: Uint8Array, edit: PageEdit): Promise<Buffer> {
  try {
    const canPreserveForms = edit.action !== "extract" && edit.action !== "delete";
    const source = await loadSource(bytes, canPreserveForms);
    const output = await applyEdit(source, edit);
    if (["delete", "extract", "append"].includes(edit.action)) prunePages(output);
    const result = await output.save({ addDefaultPage: false, updateFieldAppearances: false });
    if (result.byteLength > MAX_PDF_SIZE) throw new PageError("Размер результата превышает 256 МБ.");
    return Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  } catch (error) {
    if (error instanceof PageError) throw error;
    // pdf-lib's ES5 build can return a plain Error for EncryptedPDFError.
    if (error instanceof EncryptedPDFError ||
        (error instanceof Error && error.message === new EncryptedPDFError().message)) {
      throw new PageError(PROTECTED);
    }
    logFailure("PDF page operation failed", error);
    throw new PageError("Не удалось обработать страницы. Проверьте целостность PDF.");
  }
}
