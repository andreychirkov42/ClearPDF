import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { PdfDocument } from "../../electron/pdf/document";
import { isEditRequest } from "../../shared/contracts";
import { createTestPdf } from "../fixtures/document";

const marker = { kind: "highlight", x: 0.1, y: 0.1, width: 0.2, height: 0.15 } as const;

it("accepts a marker colour and opacity while rejecting malformed style values", () => {
  const valid = (style: object) => isEditRequest({
    documentId: "doc", pageIndex: 0, change: { ...marker, ...style },
  });
  expect(valid({})).toBe(true);
  expect(valid({ color: "#5eB0Ff", opacity: 65 })).toBe(true);
  expect(valid({ opacity: 5 })).toBe(true);
  expect(valid({ opacity: 100 })).toBe(true);
  for (const color of ["#fff", "yellow", "#EECC00AA", "#ggf000", 42, null, { payload: "red" }]) {
    expect(valid({ color })).toBe(false);
  }
  for (const opacity of [-1, 0, 4, 101, 55.2, NaN, "60", null, Infinity]) expect(valid({ opacity })).toBe(false);
  expect(valid({ style: { color: "#ffffff" } })).toBe(false);
});

it("retains each marker's colour and opacity when reopening a PDF", async () => {
  const folder = mkdtempSync(join(tmpdir(), "clearpdf-marker-"));
  const source = join(folder, "input.pdf");
  const target = join(folder, "output.pdf");
  const pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  try {
    writeFileSync(source, createTestPdf());
    const apply = (documentId: string, x: number, color: string, opacity: number) => pdf.apply({
      documentId, pageIndex: 0, change: { ...marker, x, color, opacity },
    });
    const first = await apply(pdf.open(source).id, 0.1, "#0000ff", 25);
    const second = await apply(first.id, 0.6, "#00ff00", 75);
    pdf.saveCopy(second.id, target);
    const page = pdf.render(pdf.open(target).id, 0, 300);
    const sample = (x: number) => {
      const offset = (30 * page.width + x) * 4;
      return Array.from(page.pixels.slice(offset, offset + 3));
    };
    expect(sample(60)).toEqual([191, 191, 255]);
    expect(sample(150)).toEqual([255, 255, 255]);
    expect(sample(210)).toEqual([64, 255, 64]);
  } finally {
    pdf.dispose();
    rmSync(folder, { recursive: true, force: true });
  }
});
