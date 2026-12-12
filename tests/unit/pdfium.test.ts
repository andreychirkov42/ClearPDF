import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestPdf } from "../fixtures/document";
import { PdfDocument } from "../../electron/pdf/document";

describe("PDFium document", () => {
  const directory = mkdtempSync(join(tmpdir(), "clearpdf-"));
  const filePath = join(directory, "Договор.pdf");
  let document: PdfDocument;

  beforeAll(() => {
    writeFileSync(filePath, createTestPdf());
    document = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  });

  afterAll(() => {
    document?.dispose();
    rmSync(directory, { recursive: true, force: true });
  });

  it("opens a Unicode path and renders actual page pixels", () => {
    const info = document.open(filePath);
    const frame = document.render(info.id, 0, 600);
    expect(info.pageCount).toBe(2);
    expect(info.name).toBe("Договор.pdf");
    expect([frame.width, frame.height]).toEqual([600, 400]);
    expect(frame.pixels.byteLength).toBe(600 * 400 * 4);
    expect(frame.pixels.some((value, index) => index % 4 !== 3 && value < 100)).toBe(true);
    expect(frame.pixels[3]).toBe(255);
  });

  it("accounts for the page rotation", () => {
    const info = document.open(filePath);
    const frame = document.render(info.id, 1, 200);
    expect([frame.width, frame.height]).toEqual([200, 300]);
  });

  it("preserves the current document after a failed open", () => {
    const info = document.open(filePath);
    const invalidPath = join(directory, "broken.pdf");
    writeFileSync(invalidPath, "broken");
    expect(() => document.open(invalidPath)).toThrow();
    expect(document.render(info.id, 0, 300).width).toBe(300);
  });

  it("rejects stale document requests and invalid render sizes", () => {
    const old = document.open(filePath);
    const current = document.open(filePath);
    expect(() => document.render(old.id, 0, 300)).toThrow();
    expect(() => document.render(current.id, -1, 300)).toThrow();
    expect(() => document.render(current.id, 2, 300)).toThrow();
    expect(() => document.render(current.id, 0, 100_000)).toThrow();
    expect(() => document.render(current.id, 0, Number.NaN)).toThrow();
  });

  it("provides a readable error for a missing file and keeps the existing PDF", () => {
    const current = document.open(filePath);
    expect(() => document.open(join(directory, "Отсутствует.pdf"))).toThrow("Не удалось прочитать");
    expect(document.render(current.id, 0, 300).width).toBe(300);
  });

  it("limits the bitmap size for unusually tall pages", () => {
    const tallPath = join(directory, "tall.pdf");
    const original = createTestPdf().toString();
    writeFileSync(tallPath, original.replaceAll("[0 0 300 200]", "[0 0 3 200]"));
    const current = document.open(tallPath);
    expect(() => document.render(current.id, 0, 4096)).toThrow("слишком велика");
  });

  it("rejects operations on a disposed document and allows repeated disposal", () => {
    expect(() => new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"))).toThrow("уже запущен");
    document.dispose();
    document.dispose();
    expect(() => document.open(filePath)).toThrow("завершён");
    expect(() => document.render("id", 0, 300)).toThrow("завершён");
  });
});
