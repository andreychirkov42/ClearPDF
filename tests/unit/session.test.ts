import { afterAll, afterEach, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PdfDocument } from "../../electron/pdf/document";
import { createTestPdf } from "../fixtures/document";
import { isEditRequest } from "../../shared/contracts";

const dir = mkdtempSync(join(tmpdir(), "clearpdf-history-"));
const path = join(dir, "source.pdf");
const source = createTestPdf();
writeFileSync(path, source);
let pdf: PdfDocument;
function open() {
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  return pdf.open(path);
}
afterEach(() => pdf?.dispose());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("chains text edits, undo, redo and atomic export with no edits to the source", async () => {
  const start = open();
  const text = (documentId: string, value: string) => pdf.apply({
    documentId, pageIndex: 0, change: { kind: "text", index: 0, text: value },
  });
  expect(start.isDirty).toBe(false);
  expect(() => pdf.history(start.id, "undo")).toThrow();
  const first = await text(start.id, "Hello");
  const second = await text(first.id, "Hello again");
  expect(second).toMatchObject({ isDirty: true, canUndo: true, canRedo: false });
  await expect(text(first.id, "Stale")).rejects.toThrow();
  const undo = pdf.history(second.id, "undo");
  expect(pdf.textObjects(undo.id, 0)[0].text).toBe("Hello");
  const redo = pdf.history(undo.id, "redo");
  expect(() => pdf.saveCopy(redo.id, path)).toThrow();
  const copy = join(dir, "copy.pdf");
  const saved = pdf.saveCopy(redo.id, copy);
  expect(saved).toMatchObject({ name: "copy.pdf", isDirty: false });
  expect(pdf.textObjects(pdf.open(copy).id, 0)[0].text).toBe("Hello again");
  expect(readFileSync(path).equals(source)).toBe(true);
});

it("replaces the redo branch with a note, then extracts a page", async () => {
  const start = open();
  expect(pdf.images(start.id, 0)).toEqual([]);
  const rotate = await pdf.apply({ documentId: start.id, pageIndex: 0,
    change: { kind: "pages", action: "rotate", pageIndex: 0 } });
  const back = pdf.history(rotate.id, "undo");
  expect(back).toMatchObject({ isDirty: false, canRedo: true });
  const note = await pdf.apply({ documentId: back.id, pageIndex: 0,
    change: { kind: "note", x: 0.3, y: 0.5, text: "Тест" } });
  expect(note.canRedo).toBe(false);
  const extract = await pdf.apply({ documentId: note.id, pageIndex: 1,
    change: { kind: "pages", action: "extract", pageIndex: 1 } });
  expect(extract.pageCount).toBe(1);
});

it("restores unsaved edits with their id in a fresh worker and exports the recovered bytes", async () => {
  const start = open();
  const updated = await pdf.apply({ documentId: start.id, pageIndex: 0,
    change: { kind: "text", text: "Recovered", index: 0 } });
  const snapshot = structuredClone(pdf.snapshot()!);
  pdf.dispose();
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  const restored = pdf.restore(snapshot);

  expect(restored).toMatchObject({ id: updated.id, isDirty: true, canUndo: false, canRedo: false });
  expect(pdf.textObjects(updated.id, 0)[0].text).toBe("Recovered");
  expect(pdf.render(updated.id, 1, 200).height).toBe(300);
  const target = join(dir, "recovered.pdf");
  pdf.saveCopy(updated.id, target);
  expect(readFileSync(target).equals(snapshot.bytes)).toBe(true);
  expect(pdf.snapshot()?.isDirty).toBe(false);
  expect(readFileSync(path).equals(source)).toBe(true);
});

it("recovers and saves the exact source after undoing an exported edit", async () => {
  const initial = open();
  expect(pdf.snapshot()).toBeUndefined();
  const changed = await pdf.apply({ documentId: initial.id, pageIndex: 0,
    change: { kind: "text", text: "Changed", index: 0 } });
  pdf.saveCopy(changed.id, join(dir, "changed.pdf"));
  const undo = pdf.history(changed.id, "undo");
  expect(undo).toMatchObject({ id: initial.id, isDirty: true });
  const snapshot = structuredClone(pdf.snapshot()!);
  expect(source.equals(snapshot.bytes)).toBe(true);
  const target = join(dir, "back-to-source.pdf");
  pdf.saveCopy(undo.id, target);
  expect(readFileSync(target).equals(source)).toBe(true);
  pdf.dispose();
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  expect(pdf.restore(snapshot).id).toBe(initial.id);
  const copy = join(dir, "recovered-source.pdf");
  pdf.saveCopy(initial.id, copy);
  expect(readFileSync(copy).equals(source)).toBe(true);
});

it("keeps the original snapshot exportable when another program changes the source after undo", async () => {
  open();
  const original = join(dir, "external-source.pdf");
  writeFileSync(original, source);
  const initial = pdf.open(original);
  const changed = await pdf.apply({ documentId: initial.id, pageIndex: 0,
    change: { kind: "text", text: "Version two", index: 0 } });
  pdf.saveCopy(changed.id, join(dir, "version-two.pdf"));
  const undo = pdf.history(changed.id, "undo");
  writeFileSync(original, "external update");
  const target = join(dir, "original-version.pdf");
  pdf.saveCopy(undo.id, target);
  expect(readFileSync(target).equals(source)).toBe(true);
});

it("rejects a damaged snapshot while preserving the previous version", async () => {
  const initial = open();
  const change = await pdf.apply({ documentId: initial.id, pageIndex: 0,
    change: { kind: "text", text: "Latest", index: 0 } });
  const snapshot = pdf.snapshot()!;
  expect(() => pdf.restore({ ...snapshot, bytes: Buffer.alloc(0) })).toThrow();
  expect(() => pdf.restore({ ...snapshot, info: { ...snapshot.info, pageCount: 7 } })).toThrow();
  expect(pdf.textObjects(change.id, 0)[0].text).toBe("Latest");
});

it("validates renderer edits and rejects file contents supplied by it", () => {
  const valid = (change: unknown) => isEditRequest({ documentId: "id", pageIndex: 0, change });
  expect(valid({ kind: "text", text: "Hi", index: 0 })).toBe(true);
  expect(valid({ kind: "text", text: "", index: 0 })).toBe(false);
  expect(valid({ kind: "pages", action: "move", pageIndex: 0, target: 1 })).toBe(true);
  expect(valid({ kind: "pages", action: "append", pageIndex: 0, extra: [1] })).toBe(false);
  expect(valid({ kind: "highlight", x: 0, y: 0, width: 1, height: 0.4 })).toBe(true);
  expect(valid({ kind: "note", x: NaN, y: 0, text: "hi" })).toBe(false);
  expect(valid({ kind: "image", action: "replace", pixels: [1] })).toBe(false);
  expect(valid(null)).toBe(false);
});
