import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { concatTransformationMatrix, drawObject, PDFDocument, rgb, setGraphicsState } from "pdf-lib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PdfDocument } from "../../electron/pdf/document";
import { isEditRequest } from "../../shared/contracts";
import { createImagePdf } from "../fixtures/images";

let pdf: PdfDocument;
let folder: string;
let id: string;
const red = [255, 0, 0, 255], blue = [0, 0, 255, 255], clear = [0, 0, 0, 0];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "clearpdf-image-"));
  const path = join(folder, "input.pdf");
  writeFileSync(path, createImagePdf());
  pdf = new PdfDocument(resolve("vendor/pdfium/bin/pdfium.dll"));
  id = pdf.open(path).id;
});

afterEach(() => {
  pdf.dispose();
  rmSync(folder, { recursive: true, force: true });
});

async function splitLogo(pageIndex = 0, right = blue) {
  const logo = pdf.images(id, pageIndex)[0];
  const row = [...red, ...red, ...right, ...right];
  const updated = await pdf.apply({ documentId: id, pageIndex, change: { ...logo, kind: "image", action: "replace",
    pixelWidth: 4, pixelHeight: 2, pixels: new Uint8Array([...row, ...row]) } });
  id = updated.id;
  return pdf.images(id, pageIndex)[0];
}

function reopen(pageIndex = 0) {
  const path = join(folder, "saved.pdf");
  pdf.saveCopy(id, path);
  id = pdf.open(path).id;
  const frame = pdf.render(id, pageIndex, 600);
  return (x: number, y: number) => {
    const offset = (Math.floor(y * frame.height) * frame.width + Math.floor(x * frame.width)) * 4;
    return Array.from(frame.pixels.slice(offset, offset + 4));
  };
}

it("validates the image actions and rejects invalid regions and renderer pixels", () => {
  const valid = (props: object) => isEditRequest({
    documentId: id, pageIndex: 0, change: { ...pdf.images(id, 0)[0], kind: "image", ...props },
  });
  expect(valid({ action: "rotate" })).toBe(true);
  expect(valid({ action: "crop" })).toBe(true);
  expect(valid({ action: "crop", width: Number.NaN })).toBe(false);
  expect(valid({ action: "crop", pixels: new Uint8Array(4) })).toBe(false);
  expect(valid({ action: "rotate", index: -1 })).toBe(false);
});

it("rotates the selected occurrence clockwise about its centre, keeping the shared logo intact", async () => {
  const logo = await splitLogo();
  const updated = await pdf.apply({ documentId: id, pageIndex: 0, change: { ...logo, kind: "image", action: "rotate" } });
  id = updated.id;
  const pixel = reopen();
  const [first, second] = pdf.images(id, 0);
  expect(first).toMatchObject({ x: expect.closeTo(0.133333), y: expect.closeTo(0.15),
    width: expect.closeTo(0.133333), height: expect.closeTo(0.3) });
  expect(second.x).toBeCloseTo(0.6);
  expect(pixel(0.2, 0.21)).toEqual(red);
  expect(pixel(0.2, 0.39)).toEqual(blue);
  expect(pixel(0.7, 0.3)).toEqual(red);
});

it.each([0, 1])("crops the blue half at native resolution on page %i without stretching it", async pageIndex => {
  const logo = await splitLogo(pageIndex);
  const half = pageIndex === 0 ? { x: logo.x + logo.width / 2, width: logo.width / 2 }
    : { y: logo.y + logo.height / 2, height: logo.height / 2 };
  const change = { ...logo, ...half, kind: "image", action: "crop" } as const;
  const updated = await pdf.apply({ documentId: id, pageIndex, change });
  id = updated.id;
  const pixel = reopen(pageIndex);
  const cropped = pdf.images(id, pageIndex)[0];
  expect(cropped.width).toBeCloseTo(change.width);
  expect(cropped.height).toBeCloseTo(change.height);
  expect(pixel(change.x + change.width / 2, change.y + change.height / 2)).toEqual(blue);
  expect(pixel(logo.x + logo.width / 4, logo.y + logo.height / 4)).toEqual([255, 255, 255, 255]);
});

it("retains transparent pixels when cropping a rotated image and supports undo", async () => {
  const logo = await splitLogo(0, clear);
  const rotated = await pdf.apply({ documentId: id, pageIndex: 0, change: { ...logo, kind: "image", action: "rotate" } });
  const image = pdf.images(rotated.id, 0)[0];
  const cropped = await pdf.apply({ documentId: rotated.id, pageIndex: 0,
    change: { ...image, width: image.width / 2, kind: "image", action: "crop" } });
  const original = pdf.history(cropped.id, "undo");
  expect(pdf.images(original.id, 0)[0].width).toBeCloseTo(image.width);
  id = pdf.history(original.id, "redo").id;
  const pixel = reopen();
  expect(pixel(0.16, 0.21)).toEqual(red);
  expect(pixel(0.16, 0.39)).toEqual([255, 255, 255, 255]);
  expect(pixel(0.24, 0.21)).toEqual([255, 255, 255, 255]);
});

it("rejects out-of-image or subpixel crops without editing the PDF", async () => {
  const logo = await splitLogo();
  const crop = (x: number, width: number) => pdf.apply({ documentId: id, pageIndex: 0,
    change: { ...logo, x, width, kind: "image", action: "crop" } });
  await expect(crop(0.01, 0.2)).rejects.toThrow(/границ/);
  await expect(crop(0.1, 0.001)).rejects.toThrow(/пиксел/);
  expect(pdf.images(id, 0)[0]).toEqual(logo);
});

it("blocks an image crop that would lose Multiply blending over a coloured fill", async () => {
  const path = join(folder, "multiply.pdf");
  const document = await PDFDocument.create();
  const page = document.addPage([200, 200]);
  const { context } = document;
  const image = context.stream(new Uint8Array([255, 0, 0, 255, 0, 0]), {
    Type: "XObject", Subtype: "Image", Width: 2, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8,
  });
  const logo = page.node.newXObject("Logo", context.register(image));
  const state = page.node.newExtGState("Blend", context.obj({ Type: "ExtGState", BM: "Multiply" }));
  page.drawRectangle({ width: 200, height: 200, color: rgb(0, 1, 0) });
  page.pushOperators(setGraphicsState(state), concatTransformationMatrix(100, 0, 0, 60, 50, 70), drawObject(logo));
  writeFileSync(path, await document.save());
  id = pdf.open(path).id;
  const item = pdf.images(id, 0)[0];
  const change = { ...item, width: item.width / 2, kind: "image", action: "crop" } as const;
  await expect(pdf.apply({ documentId: id, pageIndex: 0, change })).rejects.toThrow(/наложени/);
  expect(pdf.images(id, 0)[0]).toEqual(item);
  expect(reopen()(0.35, 0.5)).toEqual([0, 0, 0, 255]);
});
