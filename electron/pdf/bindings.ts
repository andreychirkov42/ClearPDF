import { objectBindings } from "./objects.js";
import koffi from "koffi";

function searchBindings(library: import("koffi").LibraryHandle) {
  return {
    pageText: library.func("int FPDFText_GetText(void *text, int start, int count, void *result)"),
    toCharIndex: library.func("int FPDFText_GetCharIndexFromTextIndex(void *text, int index)"),
    toTextIndex: library.func("int FPDFText_GetTextIndexFromCharIndex(void *text, int index)"),
    charAtPoint: library.func("int FPDFText_GetCharIndexAtPos(void *text, double x, double y, double xTolerance, double yTolerance)"),
    countChars: library.func("int FPDFText_CountChars(void *text)"),
    findStart: library.func("void *FPDFText_FindStart(void *text, const void *query, unsigned long flags, int start)"),
    findNext: library.func("int FPDFText_FindNext(void *search)"),
    findIndex: library.func("int FPDFText_GetSchResultIndex(void *search)"),
    findLength: library.func("int FPDFText_GetSchCount(void *search)"),
    findClose: library.func("void FPDFText_FindClose(void *search)"),
    countRects: library.func("int FPDFText_CountRects(void *text, int index, int count)"),
    textRect: library.func("int FPDFText_GetRect(void *text, int index, _Out_ double *left, _Out_ double *top, _Out_ double *right, _Out_ double *bottom)"),
  };
}

function styleBindings(library: import("koffi").LibraryHandle) {
  return {
    pageRotation: library.func("int FPDFPage_GetRotation(void *page)"),
    textFont: library.func("void *FPDFTextObj_GetFont(void *object)"),
    familyName: library.func("size_t FPDFFont_GetFamilyName(void *font, void *buffer, size_t length)"),
    baseName: library.func("size_t FPDFFont_GetBaseFontName(void *font, void *buffer, size_t length)"),
    fontWeight: library.func("int FPDFFont_GetWeight(void *font)"),
    fontAngle: library.func("int FPDFFont_GetItalicAngle(void *font, _Out_ int *angle)"),
  };
}

export function loadPdfium(libraryPath: string) {
  const library = koffi.load(libraryPath);
  return {
    ...objectBindings(library),
    ...searchBindings(library),
    ...styleBindings(library),
    clipPath: library.func("void *FPDFPageObj_GetClipPath(void *object)"),
    clipCount: library.func("int FPDFClipPath_CountPaths(void *clip)"),
    objectMatrix: library.func("int FPDFPageObj_GetMatrix(void *object, void *matrix)"),
    setObjectMatrix: library.func("int FPDFPageObj_SetMatrix(void *object, const void *matrix)"),
    insertObject: library.func("int FPDFPage_InsertObjectAtIndex(void *page, void *object, size_t index)"),
    removeObject: library.func("int FPDFPage_RemoveObject(void *page, void *object)"),
    destroyObject: library.func("void FPDFPageObj_Destroy(void *object)"),
    fontSize: library.func("int FPDFTextObj_GetFontSize(void *object, _Out_ float *size)"),
    fillColor: library.func("int FPDFPageObj_GetFillColor(void *object, _Out_ unsigned int *r, _Out_ unsigned int *g, _Out_ unsigned int *b, _Out_ unsigned int *a)"),
    setFillColor: library.func("int FPDFPageObj_SetFillColor(void *object, unsigned int r, unsigned int g, unsigned int b, unsigned int a)"),
    loadFont: library.func("void *FPDFText_LoadFont(void *document, const void *data, uint32_t size, int fontType, int cid)"),
    closeFont: library.func("void FPDFFont_Close(void *font)"),
    newText: library.func("void *FPDFPageObj_CreateTextObj(void *document, void *font, float size)"),
    countObjects: library.func("int FPDFPage_CountObjects(void *page)"),
    objectAt: library.func("void *FPDFPage_GetObject(void *page, int index)"),
    objectType: library.func("int FPDFPageObj_GetType(void *object)"),
    getBounds: library.func("int FPDFPageObj_GetBounds(void *object, _Out_ float *left, _Out_ float *bottom, _Out_ float *right, _Out_ float *top)"),
    project: library.func("int FPDF_PageToDevice(void *page, int x, int y, int width, int height, int rotation, double px, double py, _Out_ int *dx, _Out_ int *dy)"),
    loadText: library.func("void *FPDFText_LoadPage(void *page)"),
    closeText: library.func("void FPDFText_ClosePage(void *text)"),
    textMode: library.func("int FPDFTextObj_GetTextRenderMode(void *object)"),
    readText: library.func("unsigned long FPDFTextObj_GetText(void *object, void *text, void *out, unsigned long length)"),
    setText: library.func("int FPDFText_SetText(void *object, const void *value)"),
    generate: library.func("int FPDFPage_GenerateContent(void *page)"),
    signatureCount: library.func("int FPDF_GetSignatureCount(void *document)"),
    securityRevision: library.func("int FPDF_GetSecurityHandlerRevision(void *document)"),
    save: library.func("int FPDF_SaveAsCopy(void *document, void *writer, unsigned long flags)"),
    initialize: library.func("void FPDF_InitLibrary()"),
    destroy: library.func("void FPDF_DestroyLibrary()"),
    loadCustom: library.func("void *FPDF_LoadCustomDocument(void *access, const char *password)"),
    loadDocument: library.func("void *FPDF_LoadMemDocument64(const void *data, size_t size, const char *password)"),
    closeDocument: library.func("void FPDF_CloseDocument(void *document)"),
    getLastError: library.func("unsigned long FPDF_GetLastError()"),
    pageSize: library.func("int FPDF_GetPageSizeByIndexF(void *document, int pageIndex, void *size)"),
    getPageCount: library.func("int FPDF_GetPageCount(void *document)"),
    newPage: library.func("void *FPDFPage_New(void *document, int page_index, double width, double height)"),
    loadPage: library.func("void *FPDF_LoadPage(void *document, int page_index)"),
    closePage: library.func("void FPDF_ClosePage(void *page)"),
    getPageWidth: library.func("float FPDF_GetPageWidthF(void *page)"),
    getPageHeight: library.func("float FPDF_GetPageHeightF(void *page)"),
    createBitmap: library.func("void *FPDFBitmap_CreateEx(int width, int height, int format, void *pixels, int stride)"),
    fillBitmap: library.func("int FPDFBitmap_FillRect(void *bitmap, int left, int top, int width, int height, unsigned long color)"),
    renderBitmap: library.func("void FPDF_RenderPageBitmap(void *bitmap, void *page, int x, int y, int width, int height, int rotate, int flags)"),
    destroyBitmap: library.func("void FPDFBitmap_Destroy(void *bitmap)"),
  };
}

export type PdfiumApi = ReturnType<typeof loadPdfium>;
