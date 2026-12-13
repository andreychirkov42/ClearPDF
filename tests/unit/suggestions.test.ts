import { expect, it, vi } from "vitest";
import { findSize, restyle, suggestFont, type Check } from "../../src/features/document/suggestions";
import type { Model } from "../../src/features/document/draft";

const model: Model = {
  scope: "line", original: true, changed: false, text: "Смета",
  block: { x: 0.1, y: 0.1, width: 0.5, height: 0.1, text: "Invoice", items: [] },
  format: { family: "serif", indices: [1], size: 20, color: "#112233",
    bold: true, italic: false, align: "left", lineHeight: 1.25, width: 0.6 },
};

it("checks the closest font first and keeps all other properties", async () => {
  const check = vi.fn<Check>().mockResolvedValue({ kind: "ok" });
  const result = await suggestFont(model, check);
  expect(result).toEqual({ ...model, original: false, changed: true });
  expect(check).toHaveBeenCalledTimes(1);
});

it("prefers a font that fits and only suggests an oversized variant as a last resort", async () => {
  const check: Check = async m => ({ kind: m.format.family === "sans" ? "ok" : "overflow" });
  const alternative = await suggestFont(model, check);
  expect(alternative?.format.family).toBe("sans");
  const overflow = await suggestFont(model, async () => ({ kind: "overflow" }));
  expect(overflow?.format.family).toBe("serif");
});

it("skips a formatted font already rejected and never offers a missing glyph", async () => {
  const check = vi.fn<Check>().mockResolvedValue({ kind: "font" });
  expect(await suggestFont({ ...model, original: false }, check)).toBeUndefined();
  expect(check).toHaveBeenCalledTimes(2);
  expect(check.mock.calls.every(([m]) => m.format.family !== "serif")).toBe(true);
});

it("stops testing alternatives when the text changes", async () => {
  const controller = new AbortController();
  const check = vi.fn<Check>(async () => { controller.abort(); return { kind: "font" }; });
  await expect(suggestFont(model, check, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(check).toHaveBeenCalledTimes(1);
});

it("selects a verified half point size, keeping the draft and original model intact", async () => {
  const check = vi.fn<Check>(async m => ({ kind: m.format.size <= 13.7 ? "ok" : "overflow" }));
  const result = await findSize(model, check);
  expect(result).toEqual({ ...model, changed: true, original: false, format: { ...model.format, size: 13.5 } });
  expect(check.mock.calls.length).toBeLessThan(8);
  expect(model.format.size).toBe(20);
});

it("does not round a fractional size up or suggest unverified changes", async () => {
  const small = { ...model, format: { ...model.format, size: 4.2 } };
  expect((await findSize(small, async () => ({ kind: "ok" })))?.format.size).toBe(4);
  expect(await findSize(model, async () => ({ kind: "overflow" }))).toBeUndefined();
  expect(await findSize(model, async () => ({ kind: "font" }))).toBeUndefined();
  expect(await findSize({ ...small, format: { ...small.format, size: 4 } }, async () => ({ kind: "ok" }))).toBeUndefined();
});

it("propagates unexpected preview failures instead of treating them as font errors", async () => {
  const check: Check = async () => { throw new Error("Offline"); };
  await expect(findSize(model, check)).rejects.toThrow("Offline");
  await expect(suggestFont(model, check)).rejects.toThrow("Offline");
});

it("tries intermediate sizes when wrapping protects a neighbouring column only at some sizes", async () => {
  const match = await findSize(model, async m => m.format.size >= 14 && m.format.size <= 16
    ? { kind: "ok" }
    : { kind: "overflow", conflict: { x: 0.6, y: 0.1, width: 0.2, height: 0.1 } });
  expect(match?.format.size).toBeGreaterThanOrEqual(14);
  expect(match?.format.size).toBeLessThanOrEqual(16);
});

it("leaves a visible gap when a larger valid size is too close to the next line", async () => {
  const match = await findSize(model, async m => m.format.size > 13
    ? { kind: "overflow" } : { kind: "ok", tight: m.format.size > 11.5 });
  expect(match?.format.size).toBe(11.5);
  expect(await findSize(model, async () => ({ kind: "ok", tight: true }))).toBeUndefined();
});

it("restores unchanged layout unless a replacement face was explicitly chosen", () => {
  const source = { ...model, sourceFormat: model.format };
  const wider = restyle(source, { bold: !model.format.bold, width: 0.65 });
  expect(wider.changed).toBe(true);
  expect(restyle(wider, { bold: model.format.bold }).changed).toBe(true);
  expect(restyle(wider, { bold: model.format.bold, width: 0.6 }).changed).toBe(false);
  const explicit = restyle(wider, { family: "serif" });
  expect(restyle(explicit, { bold: model.format.bold, width: 0.6 }).changed).toBe(true);
});
