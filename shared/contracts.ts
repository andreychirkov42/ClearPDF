export interface DocumentInfo {
  readonly id: string;
  readonly name: string;
  readonly pageCount: number;
  readonly fileSize: number;
}

export interface PageFrame {
  readonly pageWidth?: number;
  readonly pageHeight?: number;
  readonly documentId: string;
  readonly pageIndex: number;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly renderMs: number;
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export type SaveMode = "as" | "copy";

export interface ClearPdfApi {
  openDocuments(): Promise<Result<SessionInfo[]>>;
  closeDocument(id: string): Promise<Result<boolean>>;
  onCopySaved(callback: (name: string) => void): () => void;
  draftChanged(id: string, dirty: boolean): void;
  themeChanged(theme: "dark" | "light"): void;
  onInterruption(callback: (id: string) => void): () => void;
  dimensions(id: string, start: number, count: number): Promise<Result<readonly number[]>>;
  selection(id: string, pageIndex: number, from: Point, to: Point): Promise<Result<TextSelection | null>>;
  apply(edit: EditRequest): Promise<Result<SessionInfo | null>>;
  history(id: string, direction: "undo" | "redo"): Promise<Result<SessionInfo>>;
  saveCopy(id: string, mode?: SaveMode): Promise<Result<SessionInfo | null>>;
  notes(id: string, index: number): Promise<Result<readonly NoteObject[]>>;
  find(id: string, pageIndex: number, query: string, start: number): Promise<Result<SearchHit | null>>;
  images(id: string, index: number): Promise<Result<readonly ImageObject[]>>;
  textObjects(documentId: string, pageIndex: number): Promise<Result<readonly TextObject[]>>;
  cancelPreview(documentId: string): void;
  previewText(edit: TextEdit): Promise<Result<TextPreview>>;
  saveEdit(edit: TextEdit, mode?: SaveMode): Promise<Result<SessionInfo | null>>;
  renderPage(documentId: string, pageIndex: number, width: number): Promise<Result<PageFrame>>;
}

export interface TextStyle {
  readonly displayFamily?: string;
  readonly subset?: string;
  readonly size: number;
  readonly family: string;
  readonly color: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly em: number;
  readonly baseline: number;
  readonly originX?: number;
  readonly horizontal: boolean;
}

export interface TextFormat {
  readonly preserveFont?: true;
  readonly flow?: "auto" | "column";
  readonly indices: readonly number[];
  readonly family: "sans" | "serif" | "mono";
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly color: string;
  readonly align: "left" | "center" | "right";
  readonly width: number;
  readonly lineHeight: number;
  readonly origin?: Point;
}

export interface TextObject {
  readonly style?: TextStyle;
  readonly index: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FlowMove {
  readonly index: number;
  readonly pageIndex: number;
  readonly y: number;
}

export interface FlowPreview {
  readonly continuation?: PageFrame;
  readonly previous?: PageFrame;
  readonly returned: readonly Box[];
  readonly moved: number;
  readonly addedPages: number;
  readonly lastPage: number;
  readonly moves: readonly FlowMove[];
}

export type TextPreview =
  | { kind: "ok"; tight?: boolean; flow?: FlowPreview }
  | { kind: "font" }
  | { kind: "overflow"; conflict?: Box };

export interface TextEdit {
  readonly format?: TextFormat;
  readonly substitute?: boolean;
  readonly documentId: string;
  readonly pageIndex: number;
  readonly index: number;
  readonly text: string;
}

export const MAX_TEXT_LENGTH = 2048;
export const MAX_PARAGRAPH = 8192;
export const MAX_LINES = 64;
export const MAX_FRAGMENTS = 128;
export const MIN_FONT = 4;
export const MAX_FONT = 216;

function onlyFields(value: object, fields: readonly string[]) {
  return Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).every(key => fields.includes(key));
}

const textFields = ["index", "text", "format", "substitute"];
const boxFields = ["x", "y", "width", "height"];

function validFormat(value: TextFormat, index: number, text: string) {
  if (!value || typeof value !== "object" || !Array.isArray(value.indices)) return false;
  if (!onlyFields(value, ["indices", "family", "color", "size", "bold", "italic", "align",
    "lineHeight", "width", "origin", "flow", "preserveFont"])) return false;
  if (value.preserveFont !== undefined && (value.preserveFont !== true || value.origin !== undefined)) return false;
  const { indices, family, color, size, bold, italic, align, lineHeight, width, origin } = value;
  if (indices.length > MAX_FRAGMENTS || Object.keys(indices).length !== indices.length) return false;
  if (value.flow !== undefined && (origin !== undefined ||
      (value.flow !== "auto" && value.flow !== "column"))) return false;
  if (!["sans", "serif", "mono"].includes(family) || !["left", "center", "right"].includes(align) ||
      typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color) ||
      !Number.isFinite(size) || size < MIN_FONT || size > MAX_FONT ||
      typeof bold !== "boolean" || typeof italic !== "boolean" ||
      !Number.isFinite(lineHeight) || lineHeight < 1 || lineHeight > 3 ||
      !isPosition(width) || width === 0 || text.length > MAX_PARAGRAPH ||
      /[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]/u.test(text)) return false;
  const lines = text.split("\n");
  if (lines.length > MAX_LINES || lines.some(line => line.length > MAX_TEXT_LENGTH)) return false;
  if (origin !== undefined) return !!origin && onlyFields(origin, ["x", "y"]) && isPosition(origin.x) && isPosition(origin.y) &&
    origin.x + width <= 1 + Number.EPSILON && index === 0 && !indices.length && !!text.trim();
  return indices[0] === index &&
    new Set(indices).size === indices.length && Array.from(indices).every(i => Number.isSafeInteger(i) && i >= 0);
}

export function isTextEdit(value: unknown): value is TextEdit {
  if (!value || typeof value !== "object") return false;
  if (!onlyFields(value, ["documentId", "pageIndex", "kind", ...textFields]) ||
      ("kind" in value && value.kind !== "text")) return false;
  const edit = value as Partial<TextEdit>;
  if (!(typeof edit.documentId === "string" && edit.documentId.length > 0 && edit.documentId.length <= 64 &&
    Number.isSafeInteger(edit.pageIndex) && Number(edit.pageIndex) >= 0 &&
    Number.isSafeInteger(edit.index) && Number(edit.index) >= 0 &&
    (edit.substitute === undefined || typeof edit.substitute === "boolean") &&
    typeof edit.text === "string")) return false;
  if (edit.format !== undefined) return !edit.substitute && validFormat(edit.format, edit.index!, edit.text);
  return edit.text.trim().length > 0 &&
    edit.text.length <= MAX_TEXT_LENGTH && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(edit.text);
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type ImageObject = Box & { readonly index: number };

export interface MarkerStyle {
  readonly color: string;
  readonly opacity: number;
}

export const DEFAULT_MARKER: MarkerStyle = { color: "#ffdc28", opacity: 50 };
export const MIN_MARKER_OPACITY = 5;
export const MAX_MARKER_OPACITY = 100;

export function isMarkerStyle({ color, opacity }: Partial<MarkerStyle>) {
  return (color === undefined || (typeof color === "string" && /^#[\da-f]{6}$/i.test(color))) &&
    (opacity === undefined || (Number.isInteger(opacity) && opacity >= MIN_MARKER_OPACITY && opacity <= MAX_MARKER_OPACITY));
}

export type ObjectEdit =
  | (ImageObject & {kind: "image"; action: "replace" | "delete" | "move" | "rotate" | "crop";
      pixels?: Uint8Array; pixelWidth?: number; pixelHeight?: number})
  | {kind: "note"; x: number; y: number; text: string}
  | (Box & Partial<MarkerStyle> & {kind: "highlight"});

export interface PageEdit {
  kind: "pages";
  action: "rotate" | "delete" | "move" | "extract" | "append";
  pageIndex: number;
  target?: number;
  extra?: Uint8Array;
}

export type Change = PageEdit | ObjectEdit | {kind:"text"; index:number; text:string; substitute?:boolean; format?:TextFormat};
export interface EditRequest {
  readonly documentId: string;
  readonly pageIndex: number;
  readonly change: Change;
}

export interface SessionInfo extends DocumentInfo {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly isDirty: boolean;
  readonly isReadOnly: boolean;
}

function isPosition(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function isBox(box: Box) {
  const edge = 1 + Number.EPSILON;
  return isPosition(box.x) && isPosition(box.y) && isPosition(box.width) && isPosition(box.height) &&
    box.width > 0 && box.height > 0 && box.x + box.width <= edge && box.y + box.height <= edge;
}

export function isEditRequest(value: unknown): value is EditRequest {
  if (!value || typeof value !== "object") return false;
  if (!onlyFields(value, ["documentId", "pageIndex", "change"])) return false;
  const { documentId, pageIndex, change } = value as EditRequest;
  if (typeof documentId !== "string" || !documentId || documentId.length > 64 ||
    !Number.isSafeInteger(pageIndex) || pageIndex < 0 || !change || typeof change !== "object") return false;
  switch (change.kind) {
    case "pages":
      return onlyFields(change, ["kind", "action", "pageIndex", "target"]) && change.pageIndex === pageIndex &&
        (change.target === undefined || Number.isSafeInteger(change.target)) &&
        ["rotate", "delete", "move", "extract", "append"].includes(change.action) &&
        (change.action !== "move" || (Number.isSafeInteger(change.target) && Number(change.target) >= 0));
    case "image":
      return onlyFields(change, ["kind", "index", "action", ...boxFields]) &&
        Number.isSafeInteger(change.index) && change.index >= 0 && isBox(change) &&
        ["delete", "replace", "move", "rotate", "crop"].includes(change.action);
    case "text": return onlyFields(change, ["kind", ...textFields]) && isTextEdit({ ...change, documentId, pageIndex });
    case "note":
      return onlyFields(change, ["kind", "x", "y", "text"]) &&
        isPosition(change.x) && isPosition(change.y) && typeof change.text === "string" &&
        !!change.text.trim() && change.text.length <= MAX_TEXT_LENGTH && !change.text.includes("\0");
    case "highlight":
      return onlyFields(change, ["kind", "color", "opacity", ...boxFields]) && isBox(change) && isMarkerStyle(change);
    default: return false;
  }
}

export interface NoteObject {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

export interface SearchHit {
  readonly index: number;
  readonly length: number;
  readonly boxes: readonly Box[];
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface TextSelection {
  readonly boxes: readonly Box[];
  readonly text: string;
}
