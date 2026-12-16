import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfDocument } from "../../electron/pdf/document";
import { isTextEdit, type TextEdit, type TextFormat } from "../../shared/contracts";

const folder = mkdtempSync(join(tmpdir(), "clearpdf-flow-"));
let pdf: PdfDocument;
let sequence = 0;
const format: TextFormat = {
  indices: [0], family: "sans", color: "#222222", size: 12, bold: false, italic: false,
  lineHeight: 1.25, align: "left", width: 0.45, flow: "auto",
};
const edit = (documentId: string, text: string, patch: Partial<TextFormat> = {}): TextEdit =>
  ({ documentId, text, pageIndex: 0, index: 0, format: { ...format, ...patch } });
const apply = (value: TextEdit) => pdf.apply({ ...value, change: { ...value, kind: "text" } });
const names = (id: string, index = 0) => pdf.textObjects(id, index).map(item => item.text);
type Line = [string, number, number?, number?];

async function sample(pages: Line[][], obstacle = false) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([300, 200]);
    for (const [text, y, x = 24, size = 12] of lines) page.drawText(text, { font, size, x, y });
    if (obstacle) page.drawRectangle({ x: 20, y: 120, width: 50, height: 15 });
  }
  const bytes = Buffer.from(await doc.save());
  const path = join(folder, ++sequence + ".pdf");
  writeFileSync(path, bytes);
  return { ...pdf.open(path), path, bytes };
}

beforeAll(() => { pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll")); });
afterAll(() => {
  pdf?.dispose();
  rmSync(folder, { recursive: true, force: true });
});

it("keeps the PDF font, size and text origin across a page break after saving", async () => {
  const { id } = await sample([[["First", 18, 30, 12.375]]]);
  const before = pdf.textObjects(id, 0)[0].style!;
  const input = edit(id, "First\nNext", { preserveFont: true, size: before.size });
  expect(pdf.preview(input)).toMatchObject({ kind: "ok", flow: { addedPages: 1 } });
  const path = join(folder, "Original face.pdf");
  pdf.saveEdit(input, path);
  const reopened = pdf.open(path);
  for (const index of [0, 1]) {
    const [item] = pdf.textObjects(reopened.id, index);
    expect(item.style).toMatchObject({ family: before.family, size: before.size, bold: before.bold, italic: before.italic });
    expect(item.style!.originX).toBeCloseTo(before.originX!, 5);
  }
});

it("rejects a request to borrow a font for an insertion or with an invalid flag", () => {
  const insert = edit("doc", "One", { flow: undefined, indices: [], origin: { x: 0.1, y: 0.2 }, preserveFont: true });
  expect(isTextEdit(insert)).toBe(false);
  expect(isTextEdit(edit("doc", "One", { preserveFont: "yes" as unknown as true }))).toBe(false);
});

it("uses the same Windows typeface when a subset lacks a new Cyrillic letter", () => {
  const path = join(folder, "subset.pdf");
  writeFileSync(path, createTestPdf("BT /F1 14 Tf 20 154 Td (Text) Tj ET", "ABCDEF+TimesNewRomanPSMT"));
  const { id } = pdf.open(path);
  const input = edit(id, "рынка ещё\nЁжик", { preserveFont: true, size: 14, family: "serif" });
  expect(pdf.preview(input)).toMatchObject({ kind: "ok" });
  const result = join(folder, "updated-subset.pdf");
  pdf.saveEdit(input, result);
  const saved = pdf.open(result);
  const lines = pdf.textObjects(saved.id, 0);
  expect(lines.map(l => l.text.replaceAll("\u00a0", " "))).toEqual(["рынка ещё", "Ёжик"]);
  expect(lines.map(l => l.style?.displayFamily)).toEqual(["Times New Roman", "Times New Roman"]);
  expect(lines[1].height).toBeGreaterThan(0.05);
});

it("embeds the requested bold italic variant without changing Times New Roman", () => {
  const path = join(folder, "variant.pdf");
  writeFileSync(path, createTestPdf("BT /F1 14 Tf 20 154 Td (Text) Tj ET", "ABCDEF+TimesNewRomanPSMT"));
  const { id } = pdf.open(path);
  const input = edit(id, "Тест", { preserveFont: true, size: 14, family: "serif", bold: true, italic: true });
  const result = pdf.saveEdit(input, join(folder, "styled.pdf"));
  expect(pdf.textObjects(result.id, 0)[0].style).toMatchObject({
    displayFamily: "Times New Roman", size: 14, bold: true, italic: true,
  });
});

it("validates flow modes and rejects an unanchored reflow", () => {
  expect(isTextEdit(edit("doc", "One", { flow: "column" }))).toBe(true);
  expect(isTextEdit(edit("doc", "One", { flow: "other" as "auto" }))).toBe(false);
  expect(isTextEdit(edit("doc", "One", { indices: [], origin: { x: 0, y: 0 } }))).toBe(false);
});

it("moves following paragraphs down and back up while keeping the other column fixed", async () => {
  const { id } = await sample([[["First", 165], ["Next", 135], ["Side", 135, 205], ["End", 112]]]);
  const before = pdf.textObjects(id, 0);
  const input = edit(id, "Первая\nВторая");
  expect(pdf.preview(input)).toMatchObject({ kind: "ok", flow: { moved: 2, addedPages: 0 } });
  expect(names(id)).toEqual(["First", "Next", "Side", "End"]);
  const changed = await apply(input);
  const items = pdf.textObjects(changed.id, 0);
  const locate = (text: string) => items.find(i => i.text === text)!;
  expect(locate("Next").style!.baseline).toBeCloseTo(before[1].style!.baseline + 15 / 200, 4);
  expect(locate("End").style!.baseline).toBeCloseTo(before[3].style!.baseline + 15 / 200, 4);
  expect(locate("Next").style!.family).toBe("Helvetica");
  expect(locate("Side").style).toEqual(before[2].style);
  const small = await apply(edit(changed.id, "Одна", { indices: [0, 1] }));
  expect(pdf.textObjects(small.id, 0).find(i => i.text === "Next")!.y).toBeCloseTo(before[1].y, 4);
  const deleted = await apply(edit(small.id, ""));
  expect(pdf.textObjects(deleted.id, 0).find(i => i.text === "Next")!.y).toBeCloseTo(before[1].y - 15 / 200, 4);
});

it("flows into an occupied page, cascades onto a new page and undoes the entire edit", async () => {
  const { id, path, bytes } = await sample([[["First", 22]], [["Original", 170], ["Middle", 125], ["More", 80], ["End", 35], ["Last", 15]]]);
  const change = edit(id, "Альфа\nБета\nГамма", { flow: "column" });
  expect(pdf.preview(change)).toMatchObject({ kind: "ok", flow: { addedPages: 1, lastPage: 2 } });
  const doc = await apply(change);
  expect(doc.pageCount).toBe(3);
  expect(names(doc.id)).toEqual(["Альфа"]);
  expect(names(doc.id, 1)).toEqual(["Бета", "Гамма", "Original", "Middle", "More"]);
  expect(names(doc.id, 2)).toEqual(["End", "Last"]);
  expect(pdf.textObjects(doc.id, 2)[0].style?.family).toBe("Helvetica");
  const previous = pdf.history(doc.id, "undo");
  expect(previous.pageCount).toBe(2);
  expect(names(previous.id)).toEqual(["First"]);
  const restored = pdf.history(previous.id, "redo");
  expect(names(restored.id, 2)).toEqual(["End", "Last"]);
  expect(readFileSync(path)).toEqual(bytes);
});

it("saves a split block and neighbouring text on an extra page and pulls it back on deletion", async () => {
  const { id } = await sample([[["First", 37], ["Next", 18]]]);
  const target = join(folder, "Копия.pdf");
  const changed = pdf.saveEdit(edit(id, "One\nTwo\nThree"), target);
  expect(changed.pageCount).toBe(2);
  const reopened = pdf.open(target);
  expect(names(reopened.id)).toEqual(["One", "Two"]);
  expect(names(reopened.id, 1)).toEqual(["Three", "Next"]);
  const shrunk = await apply(edit(reopened.id, "Short", { indices: [0, 1], flow: "column" }));
  expect(names(shrunk.id)).toEqual(["Short", "Three"]);
  expect(names(shrunk.id, 1)).toEqual(["Next"]);
});

it("preserves unrelated artwork and refuses a collision without changing history", async () => {
  const { id } = await sample([[["First", 165], ["Next", 140]]], true);
  const input = edit(id, "One\nTwo");
  expect(pdf.preview(input).kind).toBe("overflow");
  await expect(apply(input)).rejects.toThrow();
  expect(names(id)).toEqual(["First", "Next"]);
  expect(pdf.history.bind(pdf, id, "undo")).toThrow();
});

it("preserves blank lines, continues on a blank page, and avoids adding an unnecessary page", async () => {
  const { id } = await sample([[["First", 20]], []]);
  const result = await apply(edit(id, "First\nNext\n\nLast"));
  expect(result.pageCount).toBe(2);
  const [next, last] = pdf.textObjects(result.id, 1);
  expect(last.style!.baseline - next.style!.baseline).toBeCloseTo(30 / 200, 4);
});

it("keeps every adjacent word of a wide line together across the input width", async () => {
  const { id } = await sample([[["First", 161], ["abcdefgh", 137], ["abcdefghijklm", 137, 80],
    ["final", 137, 161], ["column", 137, 245]]]);
  const doc = await apply(edit(id, "One\nTwo", { width: 0.42 }));
  const items = pdf.textObjects(doc.id, 0);
  for (const word of ["abcdefgh", "abcdefghijklm", "final"]) {
    expect(items.find(item => item.text === word)!.style!.baseline).toBeCloseTo(1 - 122 / 200, 4);
  }
  expect(items.find(item => item.text === "column")!.style!.baseline).toBeCloseTo(1 - 137 / 200, 4);
});

it("retains reading order when pulling a line back after an existing neighbour", async () => {
  const { id } = await sample([[["First", 50], ["Second", 35], ["Next", 20]], [["Tail", 171]]]);
  const path = join(folder, "Порядок.pdf");
  pdf.saveEdit(edit(id, "Short", { indices: [0, 1] }), path);
  const reopened = pdf.open(path);
  expect(names(reopened.id)).toEqual(["Short", "Next", "Tail"]);
  expect(names(reopened.id, 1)).toEqual([]);
});

it("does not collapse a large intentional top gap on the continuation page", async () => {
  const { id } = await sample([[["First", 20]], [["Lower", 74]]]);
  const doc = await apply(edit(id, "First\nNext"));
  const lower = pdf.textObjects(doc.id, 1).find(item => item.text === "Lower")!;
  expect(lower.style!.baseline).toBeCloseTo(1 - 74 / 200, 4);
});

it("keeps the order and gap between a lower neighbour and the last edited line on the next page", async () => {
  const { id } = await sample([[["First", 20]], [["Top", 175], ["Next", 151]], [["Bottom", 160]]]);
  const doc = await apply(edit(id, "First\nSecond"));
  expect(names(doc.id, 1)).toEqual(["Second", "Top", "Next"]);
  expect(names(doc.id, 2)).toEqual(["Bottom"]);
});

it("does not leave an annotation attached to an unrelated line after shifting", async () => {
  const { id } = await sample([[["First", 165], ["Next", 137]]]);
  const { x, y, width, height } = pdf.textObjects(id, 0)[1];
  const noted = await pdf.apply({ documentId: id, pageIndex: 0, change: { kind: "highlight", x, y, width, height } });
  const input = edit(noted.id, "One\nTwo");
  await expect(apply(input)).rejects.toThrow(/аннотац/);
  expect(names(noted.id)).toEqual(["First", "Next"]);
});

it("never exposes cropped text while moving the line", async () => {
  const file = join(folder, "Обрезка.pdf");
  writeFileSync(file, createTestPdf("BT /F1 12 Tf 24 160 Td (First) Tj ET\n" +
    "q 23 125 15 26 re W n BT /F1 12 Tf 24 135 Td (Second) Tj ET Q"));
  const { id } = pdf.open(file);
  await expect(apply(edit(id, "One\nTwo"))).rejects.toThrow(/обрез/);
  expect(names(id)).toEqual(["First", "Second"]);
});

it("uses a separate continuation page before a rotated sheet only on explicit request", async () => {
  const file = join(folder, "Поворот.pdf");
  writeFileSync(file, createTestPdf("BT /F1 12 Tf 24 17 Td (First) Tj ET"));
  const { id } = pdf.open(file);
  expect(pdf.preview(edit(id, "One\nTwo")).kind).toBe("overflow");
  const doc = await apply(edit(id, "One\nTwo", { flow: "column" }));
  expect(doc.pageCount).toBe(3);
  expect(names(doc.id, 1)).toEqual(["Two"]);
  expect(names(doc.id, 2)).toEqual(["First"]);
});

it("pulls back a paragraph that wrapped early because of its leading", async () => {
  const { id } = await sample([[["First", 60], ["Second", 45], ["Last", 30]], [["Next", 175]]]);
  const doc = await apply(edit(id, "Short", { indices: [0, 1] }));
  expect(names(doc.id)).toEqual(["Short", "Last", "Next"]);
});

it("returns a visual preview of lines which moved back from a following page", async () => {
  const { id } = await sample([[["One", 37], ["Two", 22]], [["Next", 165]]]);
  const preview = pdf.preview(edit(id, "Short", { indices: [0, 1] }));
  expect(preview.kind).toBe("ok");
  if (preview.kind !== "ok") return;
  expect(preview.flow?.returned?.length).toBe(1);
  expect(preview.flow?.previous?.pageIndex).toBe(0);
  expect(preview.flow?.previous?.pixels.some(pixel => pixel < 120)).toBe(true);
});

it("respects a narrow neighbouring column and avoids moving the right column when the left is edited", async () => {
  const { id } = await sample([[["First", 163], ["Left", 131], ["Right", 131, 171]]]);
  const doc = await apply(edit(id, "One\nTwo"));
  const items = pdf.textObjects(doc.id, 0);
  expect(items.find(item => item.text === "Right")?.style?.baseline).toBeCloseTo(1 - 131 / 200, 4);
});

it("moves complete lines under an indented first line without touching an adjacent column", async () => {
  const { id } = await sample([[["Indent", 161, 52], ["One", 137, 24], ["Two", 137, 52],
    ["Three", 137, 81], ["Other column", 137, 200]]]);
  const doc = await apply(edit(id, "One\nTwo"));
  const items = pdf.textObjects(doc.id, 0);
  expect(items.slice(2, 5).map(i => i.style!.baseline)).toEqual([0.39, 0.39, 0.39]);
  expect(items[5].style!.baseline).toBe(0.315);
});

it("finds the right column when a left column shares its baseline", async () => {
  const { id } = await sample([[["Right", 161, 170], ["Left", 137], ["Next", 137, 170]]]);
  const doc = await apply(edit(id, "One\nTwo", { width: 0.3 }));
  const items = pdf.textObjects(doc.id, 0);
  expect(items.find(i => i.text === "Left")?.style?.baseline).toBeCloseTo(0.315, 4);
  expect(items.find(i => i.text === "Next")?.style?.baseline).toBeCloseTo(0.39, 4);
});

it("publishes separate copies without changing the open revision or its history", async () => {
  const { id, path, bytes } = await sample([[["First", 140], ["Other", 100]]]);
  const original = join(folder, "Original copy.pdf");
  const applied = join(folder, "Applied copy.pdf");
  const draft = join(folder, "Draft copy.pdf");
  expect(pdf.saveCopy(id, original, true)).toMatchObject({ id, isDirty: false, canUndo: false });
  expect(readFileSync(original)).toEqual(bytes);
  const updated = await apply(edit(id, "Updated"));
  expect(pdf.saveCopy(updated.id, applied, true)).toEqual(updated);
  expect(pdf.saveEdit(edit(updated.id, "Draft"), draft, true)).toEqual(updated);
  expect(names(updated.id)).toEqual(["Updated", "Other"]);
  expect(pdf.history(updated.id, "undo").id).toBe(id);
  expect(names(pdf.open(applied).id)).toEqual(["Updated", "Other"]);
  expect(names(pdf.open(draft).id)).toEqual(["Draft", "Other"]);
  expect(readFileSync(path)).toEqual(bytes);
});

it("keeps the Save As name across undo and redo", async () => {
  const { id } = await sample([[["First", 140]]]);
  const saved = pdf.saveEdit(edit(id, "Updated"), join(folder, "Renamed.pdf"));
  const before = pdf.history(saved.id, "undo");
  expect(before.name).toBe("Renamed.pdf");
  expect(pdf.history(before.id, "redo").name).toBe("Renamed.pdf");
});

it("leaves a second column one em away from the first in place", async () => {
  const { id } = await sample([[["First", 160], ["I", 140], ["Side", 140, 38]]]);
  const side = pdf.textObjects(id, 0).find(item => item.text === "Side")!;
  const changed = await apply(edit(id, "First\nI"));
  expect(pdf.textObjects(changed.id, 0).find(item => item.text === "Side")!.y).toBeCloseTo(side.y, 4);
});
