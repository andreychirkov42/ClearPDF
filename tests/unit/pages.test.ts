import { degrees, PDFDocument, PDFName, PDFPageLeaf, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { editPages } from "../../electron/pdf/pages";
import type { PageEdit } from "../../shared/contracts";

const base = { documentId: "test", kind: "pages", pageIndex: 0 } as const;

async function pdf(widths = [100, 200, 300]) {
  const document = await PDFDocument.create();
  widths.forEach(width => document.addPage([width, 500]));
  return document;
}

async function apply(action: PageEdit["action"], options: Partial<PageEdit> = {}) {
  const bytes = await (await pdf()).save();
  const original = Uint8Array.from(bytes);
  const output = await editPages(bytes, { ...base, action, ...options });
  expect(Buffer.isBuffer(output)).toBe(true);
  expect(bytes).toEqual(original);
  return PDFDocument.load(output);
}

describe("page operations", () => {
  it("rotates only the chosen page clockwise and wraps the angle", async () => {
    const source = await pdf();
    source.getPage(1).setRotation(degrees(270));
    const edit = { ...base, action: "rotate", pageIndex: 1 } as const;
    const updated = await editPages(await source.save(), edit);
    const rotated = await PDFDocument.load(await editPages(updated, edit));
    expect((await PDFDocument.load(updated)).getPage(1).getRotation().angle).toBe(0);
    expect(rotated.getPages().map(page => page.getRotation().angle)).toEqual([0, 90, 0]);
  });

  it.each([
    [0, 2, [200, 300, 100]],
    [2, 0, [300, 100, 200]],
    [1, 1, [100, 200, 300]],
  ] as const)("moves page %i to final index %i", async (pageIndex, target, expected) => {
    const output = await apply("move", { pageIndex, target });
    expect(output.getPages().map(page => page.getWidth())).toEqual(expected);
  });

  it("deletes the current page and preserves the order of the rest", async () => {
    const result = await apply("delete", { pageIndex: 1 });
    expect(result.getPages().map(page => page.getWidth())).toEqual([100, 300]);
    const one = await (await pdf([100])).save();
    await expect(editPages(one, { ...base, action: "delete" })).rejects.toThrow(/единствен/);
  });

  it("removes the deleted leaf and exclusive content streams while preserving metadata", async () => {
    const source = await pdf();
    source.setTitle("Original title");
    const { context } = source;
    const metadata = context.register(context.stream("xmp-original", { Type: "Metadata", Subtype: "XML" }));
    source.catalog.set(PDFName.of("Metadata"), metadata);
    source.getPage(1).node.addContentStream(context.register(context.stream("deleted-only-stream")));
    const bytes = await editPages(await source.save(), { ...base, action: "delete", pageIndex: 1 });
    const output = await PDFDocument.load(bytes);
    const leaves = output.context.enumerateIndirectObjects().filter(([, obj]) => obj instanceof PDFPageLeaf);
    expect(leaves).toHaveLength(2);
    expect(bytes.includes("deleted-only-stream")).toBe(false);
    expect(bytes.includes("xmp-original")).toBe(true);
    expect(output.getTitle()).toBe("Original title");
  });

  it.each(["Dest", "GoTo", "Named"])("blocks copying pages with %s navigation", async kind => {
    const source = await pdf();
    const dest = [source.getPage(1).ref, "Fit"];
    const action = kind === "GoTo" ? { S: kind, D: dest } : { S: kind, N: "NextPage" };
    const link = kind === "Dest" ? { Dest: dest } : { A: action };
    const annot = source.context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 50, 20], ...link });
    source.getPage(0).node.addAnnot(source.context.register(annot));
    const bytes = await source.save();
    await expect(editPages(bytes, { ...base, action: "extract" })).rejects.toThrow(/ссыл/);
    await expect(editPages(bytes, { ...base, action: "delete", pageIndex: 1 })).rejects.toThrow(/ссыл/);
    await expect(apply("append", { extra: bytes })).rejects.toThrow(/ссыл/);
  });

  it("blocks unknown cross-page references that would produce hidden leaf objects", async () => {
    const source = await pdf();
    source.getPage(0).node.set(PDFName.of("CustomReference"), source.getPage(1).ref);
    const bytes = await source.save();
    await expect(editPages(bytes, { ...base, action: "extract" })).rejects.toThrow(/ссыл|скрыт/);
    await expect(editPages(bytes, { ...base, action: "delete", pageIndex: 1 })).rejects.toThrow(/ссыл|скрыт/);
    await expect(apply("append", { extra: bytes })).rejects.toThrow(/ссыл|скрыт/);
  });

  it("warns before deletion can invalidate bookmarks", async () => {
    const source = await pdf();
    const bookmark = source.context.register(source.context.obj({
      Title: PDFString.of("Section"), Dest: [source.getPage(1).ref, "Fit"],
    }));
    source.catalog.set(PDFName.of("Outlines"), source.context.obj({ First: bookmark, Last: bookmark }));
    const bytes = await source.save();
    await expect(editPages(bytes, { ...base, action: "delete", pageIndex: 1 })).rejects.toThrow(/заклад/);
  });

  it("extracts the selected page as a standalone document", async () => {
    const result = await apply("extract", { pageIndex: 2 });
    expect(result.getPages().map(page => page.getWidth())).toEqual([300]);
  });

  it("appends all pages in their original order with their rotations", async () => {
    const extra = await pdf([400, 500]);
    extra.getPage(1).setRotation(degrees(180));
    const result = await apply("append", { extra: await extra.save() });
    expect(result.getPages().map(page => page.getWidth())).toEqual([100, 200, 300, 400, 500]);
    expect(result.getPage(4).getRotation().angle).toBe(180);
  });

  it("rejects malformed or missing input and out-of-range indices", async () => {
    const bytes = await (await pdf()).save();
    for (const index of [-1, 0.5, 3, NaN]) {
      await expect(editPages(bytes, { ...base, action: "extract", pageIndex: index })).rejects.toThrow();
      await expect(editPages(bytes, { ...base, action: "move", target: index })).rejects.toThrow();
    }
    await expect(editPages(bytes, { ...base, action: "move" })).rejects.toThrow();
    await expect(editPages(bytes, { ...base, action: "append" })).rejects.toThrow();
    await expect(editPages(bytes, { ...base, action: "append", extra: Buffer.from("broken") }))
      .rejects.toThrow(/PDF/);
    await expect(editPages(bytes, { ...base, action: "bad" } as unknown as PageEdit)).rejects.toThrow();
  });

  it("detects signed and encrypted PDFs even as appended files", async () => {
    const signed = await pdf();
    signed.context.register(signed.context.obj({ Type: "Sig", ByteRange: [0, 1, 2, 3] }));
    const encrypted = await pdf();
    encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: "Standard" }));
    const clean = await (await pdf()).save();
    for (const unsafe of [signed, encrypted]) {
      const bytes = await unsafe.save({ useObjectStreams: false });
      await expect(editPages(bytes, { ...base, action: "rotate" })).rejects.toThrow(/защищён|подписан/);
      await expect(editPages(clean, { ...base, action: "append", extra: bytes })).rejects.toThrow(/защищён|подписан/);
    }
  });

  it("preserves form values when moving and rotating pages and blocks unsafe imports", async () => {
    const formPdf = await pdf();
    const field = formPdf.getForm().createTextField("Client");
    field.addToPage(formPdf.getPage(0));
    field.setText("Example");
    const bytes = await formPdf.save();
    const moved = await editPages(bytes, { ...base, action: "move", target: 2 });
    const output = await PDFDocument.load(await editPages(moved, { ...base, action: "rotate", pageIndex: 2 }));
    expect(output.getForm().getTextField("Client").getText()).toBe("Example");
    expect(output.getPage(2).node.Annots()?.size()).toBe(1);
    await expect(editPages(bytes, { ...base, action: "extract" })).rejects.toThrow(/форм/);
    await expect(editPages(bytes, { ...base, action: "delete" })).rejects.toThrow(/форм/);
    await expect(apply("append", { extra: bytes })).rejects.toThrow(/форм/);
  });

  it("rejects XFA forms and imports with orphan widgets", async () => {
    const xfa = await pdf();
    xfa.catalog.set(PDFName.of("AcroForm"), xfa.context.obj({ XFA: [], Fields: [] }));
    await expect(editPages(await xfa.save(), { ...base, action: "rotate" })).rejects.toThrow(/форм/);
    const orphan = await pdf();
    const widget = orphan.context.register(orphan.context.obj({ Type: "Annot", Subtype: "Widget" }));
    orphan.getPage(0).node.addAnnot(widget);
    await expect(apply("append", { extra: await orphan.save() })).rejects.toThrow(/форм/);
  });
});