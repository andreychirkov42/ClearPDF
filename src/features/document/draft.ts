import { windowsFamily } from "../../../shared/font-family";
import { MAX_FONT, MIN_FONT, type Box, type Point, type TextObject, type TextFormat, type TextEdit } from "../../../shared/contracts";
import { blockFor, joinRows, sourceLeading, wrapLines, type Block, type Scope } from "./paragraph";

export interface Draft {
  readonly id: string;
  readonly pageIndex: number;
  readonly sheet: HTMLElement;
  readonly background: (box: Box) => string;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly items: readonly TextObject[];
  readonly target?: TextObject;
  readonly origin?: Point;
  readonly offset?: number;
}

const DEFAULT_SIZE = 12;
const DEFAULT_LEADING = 1.25;
export const MIN_WIDTH = 0.06;
const LINE_EXPANSION = 1.25;
const MIN_WIDTH_PAGE = 0.42;
const RIGHT_GAP = 0.025;
const MEASURE_SIZE = 100;
export type Face = TextFormat["family"] | "original";

export interface Model {
  readonly scope: Scope;
  readonly block: Block;
  readonly text: string;
  readonly format: TextFormat;
  readonly original: boolean;
  readonly changed: boolean;
  readonly sourceFormat?: TextFormat;
}

function availableWidth(draft: Draft, block: Block, x: number) {
  const edge = draft.items.reduce((right, item) => {
    if (item.x <= x || block.items.includes(item)) return right;
    if (item.y + item.height < block.y || item.y > block.y + block.height) return right;
    return Math.min(right, item.x);
  }, 1);
  const preferred = Math.max(MIN_WIDTH_PAGE, block.width * LINE_EXPANSION);
  const available = Math.max(MIN_WIDTH, edge - x - RIGHT_GAP);
  return Math.min(1 - x, Math.min(preferred, available));
}

function familyFor(name: string) {
  if (/mono|courier|consolas/i.test(name)) return "mono";
  if (/serif|times|georgia|cambria/i.test(name)) return "serif";
  return "sans";
}

export function startModel(draft: Draft, scope: Scope = "line"): Model {
  const { target, items, pageWidth, pageHeight, origin } = draft;
  const selected: Block = target ? blockFor(items, target, scope, pageWidth / pageHeight) :
    { items: [], x: origin!.x, y: origin!.y, width: 0, height: 0, text: "" };
  const block = scope === "flow" ? { ...selected, text: joinRows(selected.text) } : selected;
  const first = block.items[0];
  const style = first?.style;
  const size = style?.size ?? DEFAULT_SIZE;
  const width = availableWidth(draft, block, first?.x ?? block.x);
  const original = block.items.length > 0;
  const format: TextFormat = {
    indices: block.items.map(item => item.index), family: familyFor(style?.family ?? ""),
    size: Math.max(MIN_FONT, Math.min(MAX_FONT, size)), bold: style?.bold ?? false,
    italic: style?.italic ?? false, color: style?.color ?? "#111827", align: "left",
    lineHeight: (first && sourceLeading(items, first, pageWidth / pageHeight)) ?? DEFAULT_LEADING, width, origin,
  };
  return { scope, block, text: block.text, format, sourceFormat: format, original, changed: false };
}

const fontNames = { sans: "Clear Sans", serif: "Clear Serif", mono: "Clear Mono" };
const originalNames = { sans: "Arial", serif: "Times New Roman", mono: "Courier New" };
export function faceName(model: Model) {
  const family = model.format.family;
  const source = model.block.items[0]?.style;
  if (!model.original || !source || /dejavu/i.test(source.family)) return fontNames[family];
  if (/^(Helvetica|Times-Roman|Courier)$/i.test(source.family)) return originalNames[family];
  const name = windowsFamily(source.family) ?? source.displayFamily ?? source.family;
  return /^[\p{L}\p{M}\d ._-]+$/u.test(name) ? name : originalNames[family];
}

function fontSpec(format: TextFormat, name: string) {
  return (format.italic ? "italic " : "") + (format.bold ? "700 " : "400 ") +
    MEASURE_SIZE + 'px "' + name + '"';
}

export class NarrowFrame extends Error {}

export async function makeEdit(draft: Draft, model: Model): Promise<TextEdit> {
  const { text, original, scope, block } = model;
  const canFlow = !draft.origin && !!draft.target?.style?.horizontal && scope !== "fragment";
  const style: TextFormat = original ? { ...model.format, preserveFont: true } : model.format;
  const format: TextFormat = !canFlow ? style :
    { ...style, flow: scope === "flow" ? "column" : "auto" };
  const edit = { documentId: draft.id, pageIndex: draft.pageIndex, index: format.indices[0] ?? 0 };
  if (!text.trim()) return { ...edit, text: "", format };
  if (original && !draft.target?.style?.horizontal && !text.includes("\n")) return { ...edit, text };
  const name = faceName(model);
  const font = fontSpec(format, name);
  if (name.startsWith("Clear ") && !(await document.fonts.load(font)).length) throw new Error("Missing font");
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("Не удалось измерить текст.");
  context.font = font;
  context.fontKerning = "none";
  const width = draft.pageWidth * format.width;
  const measure = (value: string) => context.measureText(value).width * format.size / MEASURE_SIZE;
  const lines = wrapLines(text, width, measure);
  if (lines.some(line => measure(line) > width)) throw new NarrowFrame();
  const isSingle = lines.length === 1 && !block.text.includes("\n") && block.items.length === 1;
  const first = block.items[0];
  if (isSingle && original && !model.changed && !first.style?.subset && !first.text.includes("\u00a0")) {
    return { ...edit, text };
  }
  return { ...edit, text: lines.join("\n"), format: isSingle ? style : format };
}
