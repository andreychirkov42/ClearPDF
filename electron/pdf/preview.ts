import type { Box, TextObject, TextPreview } from "../../shared/contracts.js";

class TextIssue {
  constructor(readonly result: Exclude<TextPreview, { kind: "ok" }>) {}
}

export function overflowError(conflict?: Box) {
  const box = conflict && { x: conflict.x, y: conflict.y, width: conflict.width, height: conflict.height };
  const cause = new TextIssue(box ? { kind: "overflow", conflict: box } : { kind: "overflow" });
  return new Error("Текст не помещается на странице или перекрывает соседнюю строку. Сократите его.", { cause });
}

export function fontError() {
  return new Error("Не удалось изменить текст в этом шрифте.", { cause: new TextIssue({ kind: "font" }) });
}

export function previewFailure(error: unknown): TextPreview {
  if (error instanceof Error && error.cause instanceof TextIssue) return error.cause.result;
  throw error;
}

export function matchesText(actual: readonly TextObject[], expected: readonly string[]): boolean {
  // PDFium can collapse runs of spaces on extraction, preserving their advances.
  return actual.length === expected.length && actual.every((item, index) => {
    if (item.text === expected[index]) return true;
    const value = item.text.replaceAll("\u00a0", " ");
    const wanted = expected[index].replaceAll("\u00a0", " ");
    return value === wanted || value === wanted.replace(/ {2,}/g, " ");
  });
}
