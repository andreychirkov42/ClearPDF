import { afterAll, beforeAll, expect, it } from "vitest";
import { resolve } from "node:path";
import koffi from "koffi";
import { createImagePdf } from "../fixtures/images";
import { loadPdfium } from "../../electron/pdf/bindings";
import { withPage } from "../../electron/pdf/text";
import { serialize } from "../../electron/pdf/save";
import { applyObjectEdit, listImages, listNotes } from "../../electron/pdf/objects";
import type { ObjectEdit } from "../../shared/contracts";

const path = resolve("vendor/pdfium/bin/pdfium.dll");
const library = koffi.load(path);
const api = loadPdfium(path);
const readAnnot = library.func("void *FPDFPage_GetAnnot(void *page, int index)");
const subtype = library.func("int FPDFAnnot_GetSubtype(void *annot)");
const getContents = library.func("unsigned long FPDFAnnot_GetStringValue(void *annot, const char *key, void *buffer, unsigned long length)");
const getRect = library.func("int FPDFAnnot_GetRect(void *annot, void *rect)");
const initial = { kind: "image", index: 0, x: 0.1, y: 0.2, width: 0.2, height: 0.2 } as const;

beforeAll(() => api.initialize());
afterAll(() => api.destroy());

function readPage<T>(bytes: Buffer, index: number, use: (page: unknown, document: unknown) => T) {
  const document = api.loadDocument(bytes, bytes.length, null);
  if (!document) throw new Error("Cannot open fixture");
  try {
    return withPage(api, document, index, page => use(page, document));
  } finally {
    api.closeDocument(document);
  }
}

function editPage(edit: ObjectEdit, index = 0) {
  return readPage(createImagePdf(), index, (page, document) => {
    applyObjectEdit(api, page, edit, document);
    return serialize(api, document);
  });
}

function pixel(page: unknown, x: number, y: number) {
  const width = api.getPageWidth(page);
  const height = api.getPageHeight(page);
  const bytes = Buffer.alloc(width * height * 4, 255);
  const bitmap = api.createBitmap(width, height, 4, bytes, width * 4);
  try {
    api.renderBitmap(bitmap, page, 0, 0, width, height, 0, 0x11);
    const start = (y * width + x) * 4;
    return Array.from(bytes.subarray(start, start + 3));
  } finally {
    api.destroyBitmap(bitmap);
  }
}

it("returns only top-level images in normalized screen coordinates after rotation", () => {
  const images = readPage(createImagePdf(), 1, page => listImages(api, page));
  expect(images).toHaveLength(2);
  expect(images[0].x).toBeCloseTo(0.6, 4);
  expect(images[0].y).toBeCloseTo(0.1, 4);
  expect(images[0].height).toBeCloseTo(0.2, 4);
});

it("replaces a single instance of a shared image resource and preserves the other page", () => {
  const bytes = editPage({ ...initial, action: "replace", pixels: new Uint8Array([0, 0, 255, 255]),
    pixelWidth: 1, pixelHeight: 1 });
  readPage(bytes, 0, page => {
    expect(pixel(page, 60, 60)).toEqual([0, 0, 255]);
    expect(pixel(page, 210, 60)).toEqual([255, 0, 0]);
  });
  readPage(bytes, 1, page => expect(pixel(page, 140, 60)).toEqual([255, 0, 0]));
});

it("moves and scales the selected image on a rotated page", () => {
  const bytes = editPage({ ...initial, action: "move", width: 0.3, height: 0.15, x: 0.2, y: 0.4 }, 1);
  readPage(bytes, 1, page => {
    const [image] = listImages(api, page);
    expect(image.x).toBeCloseTo(0.2, 4);
    expect(image.y).toBeCloseTo(0.4, 4);
    expect(image.width).toBeCloseTo(0.3, 4);
    expect(image.height).toBeCloseTo(0.15, 4);
    expect(pixel(page, 140, 60)).toEqual([255, 255, 255]);
    expect(pixel(page, 60, 140)).toEqual([255, 0, 0]);
  });
});

it("deletes only the targeted instance and rejects invalid operations", () => {
  const bytes = editPage({ ...initial, action: "delete" });
  readPage(bytes, 0, page => {
    expect(listImages(api, page)).toHaveLength(1);
    expect(pixel(page, 60, 60)).toEqual([255, 255, 255]);
    expect(pixel(page, 210, 60)).toEqual([255, 0, 0]);
  });
  expect(() => editPage({ ...initial, action: "delete", index: 2 })).toThrow();
  expect(() => editPage({ ...initial, action: "move", x: 1 })).toThrow();
  expect(() => editPage({ ...initial, action: "replace", pixels: new Uint8Array(2), pixelWidth: 1, pixelHeight: 1 })).toThrow();
});

it("persists a real Unicode text annotation", () => {
  const bytes = editPage({ kind: "note", x: 0.5, y: 0.5, text: "Согласовано" });
  readPage(bytes, 0, page => {
    const note = readAnnot(page, 0);
    expect(note).toBeTruthy();
    try {
      expect(subtype(note)).toBe(1);
      const text = Buffer.alloc(128);
      const size = getContents(note, "Contents", text, text.length);
      expect(text.toString("utf16le", 0, size - 2)).toBe("Согласовано");
    } finally {
      api.closeAnnotation(note);
    }
    expect(pixel(page, 154, 104)).not.toEqual([255, 255, 255]);
  });
});

it("persists a visible highlight in the selected screen area on a rotated page", () => {
  const bytes = editPage({ kind: "highlight", x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, 1);
  readPage(bytes, 1, page => {
    const annotation = readAnnot(page, 0);
    expect(annotation).toBeTruthy();
    try {
      expect(subtype(annotation)).toBe(9);
      const rect = new Float32Array(4);
      expect(getRect(annotation, rect)).toBe(1);
      [30, 60, 90, 20].forEach((value, i) => expect(rect[i]).toBeCloseTo(value, 3));
    } finally {
      api.closeAnnotation(annotation);
    }
    expect(pixel(page, 40, 60)[2]).toBeLessThan(245);
    expect(pixel(page, 80, 60)).toEqual([255, 255, 255]);
  });
});

it("keeps the original image on another page when deleting or moving", () => {
  for (const action of ["move", "delete"] as const) {
    const bytes = editPage({ ...initial, x: 0.3, action });
    readPage(bytes, 1, page => {
      expect(listImages(api, page)).toHaveLength(2);
      expect(pixel(page, 140, 60)).toEqual([255, 0, 0]);
    });
  }
});

it("retains transparent pixels when replacing an image", () => {
  const pixels = new Uint8Array([0, 0, 255, 0, 0, 255, 0, 255]);
  const bytes = editPage({ ...initial, action: "replace", pixels, pixelWidth: 2, pixelHeight: 1 });
  readPage(bytes, 0, page => {
    expect(pixel(page, 35, 60)).toEqual([255, 255, 255]);
    expect(pixel(page, 85, 60)).toEqual([0, 255, 0]);
  });
  expect(pixels[0]).toBe(0);
});

it("rejects invalid indices, unsafe image sizes and malformed notes before committing", () => {
  const note = { kind: "note", x: 1, y: 1, text: "OK" } as const;
  const replacement = { ...initial, action: "replace", pixelWidth: 1, pixelHeight: 1 } as const;
  const invalid: ObjectEdit[] = [
    { ...note, text: " " }, { ...note, text: "A\0B" }, { ...note, text: "A".repeat(2049) },
    { ...note, x: -0.01 }, { ...note, y: 1.01 }, { ...note, y: NaN },
    { ...replacement, index: -1 }, { ...replacement, index: 9999 },
    { ...replacement, pixelWidth: -1 }, { ...replacement, pixelHeight: -1 },
    { ...replacement, pixelWidth: 1.5 }, { ...replacement, pixelHeight: 1.5 },
    { ...replacement, pixelWidth: 4096, pixelHeight: 4097 }, { ...replacement, pixelWidth: 0 },
    { kind: "highlight", x: 0.5, y: 0.5, width: 0.6, height: 0.01 },
    { kind: "highlight", x: 0.2, y: 0.8, width: 0.1, height: 0 },
  ];
  for (const change of invalid) expect(() => editPage(change)).toThrow();
});

it("keeps a note icon within the bottom-right corner", () => {
  const bytes = editPage({ kind: "note", x: 1, y: 1, text: "OK" });
  readPage(bytes, 0, page => {
    const annotation = readAnnot(page, 0);
    expect(annotation).toBeTruthy();
    try {
      const rect = new Float32Array(4);
      expect(getRect(annotation, rect)).toBe(1);
      expect(rect[0]).toBeCloseTo(280, 3);
      expect(rect[1]).toBeCloseTo(20, 3);
      expect(rect[2]).toBeCloseTo(300, 3);
      expect(rect[3]).toBeCloseTo(0, 3);
    } finally {
      api.closeAnnotation(annotation);
    }
  });
});

it("reports native failures during projection, annotation and image updates", () => {
  const cases = [
    ["project", "положение"], ["getBounds", "границы"], ["countObjects", "сложная"],
    ["unproject", "координаты"], ["createAnnotation", "создать"], ["setFlags", "настроить"],
    ["setContents", "заметку"], ["setQuad", "выделить"], ["newImage", "создать"],
    ["createBitmap", "загрузить"], ["setImageBitmap", "встроить"], ["generate", "обновить"],
  ] as const;
  const note = { kind: "note", x: 0.3, y: 0.3, text: "OK" } as const;
  const replacement = { ...initial, action: "replace", pixels: new Uint8Array(4), pixelWidth: 1, pixelHeight: 1 } as const;
  const mark = { kind: "highlight", x: 0.5, y: 0.5, width: 0.1, height: 0.1 } as const;
  for (const [name, message] of cases) {
    const failing = new Proxy(api, { get(target, key) {
      return key === name ? () => name === "countObjects" ? -1 : 0 : Reflect.get(target, key);
    } });
    readPage(createImagePdf(), 0, (page, document) => {
      const run = () => {
        if (["project", "getBounds", "countObjects"].includes(name)) return listImages(failing, page);
        const change = ["createAnnotation", "setFlags", "setContents"].includes(name) ? note :
          name === "setQuad" ? mark : replacement;
        applyObjectEdit(failing, page, change, document);
      };
      expect(run).toThrow(message);
    });
  }
});

it.each([0, 1])("lists notes with Unicode contents and screen coordinates on page %i", pageIndex => {
  const bytes = readPage(createImagePdf(), pageIndex, (page, document) => {
    applyObjectEdit(api, page, { kind: "highlight", x: 0.1, y: 0.6, width: 0.3, height: 0.1 }, document);
    applyObjectEdit(api, page, { kind: "note", x: 0.75, y: 0.25, text: "Вопрос № 1\nДетали" }, document);
    applyObjectEdit(api, page, { kind: "note", x: 0.1, y: 0.8, text: "Проверено" }, document);
    return serialize(api, document);
  });
  const notes = readPage(bytes, pageIndex, page => listNotes(api, page));
  expect(notes.map(note => [note.index, note.text])).toEqual([[1, "Вопрос № 1\nДетали"], [2, "Проверено"]]);
  expect(notes[0].x).toBeCloseTo(0.75, 4);
  expect(notes[0].y).toBeCloseTo(0.25, 4);
  expect(notes[1].x).toBeCloseTo(0.1, 4);
  expect(notes[1].y).toBeCloseTo(0.8, 4);
  expect(readPage(bytes, 1 - pageIndex, page => listNotes(api, page))).toEqual([]);
});

it("limits annotation counts and skips oversized or invalid note values", () => {
  const bytes = editPage({ kind: "note", x: 0.5, y: 0.5, text: "Notes" });
  readPage(bytes, 0, page => {
    const mock = (key: string, value: number) => new Proxy(api, { get(target, name) {
      return key === name ? () => value : Reflect.get(target, name);
    } });
    expect(() => listNotes(mock("annotationCount", -1), page)).toThrow();
    expect(() => listNotes(mock("annotationCount", 100_001), page)).toThrow();
    expect(listNotes(mock("annotationContents", 0xffff_ffff), page)).toEqual([]);
    expect(listNotes(mock("annotationContents", 5), page)).toEqual([]);
    expect(listNotes(mock("annotationContents", 2), page)).toEqual([]);
    expect(listNotes(mock("annotationRect", 0), page)).toEqual([]);
    expect(listNotes(mock("annotationAt", 0), page)).toEqual([]);
  });
});
