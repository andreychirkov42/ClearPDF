import { expect, it } from "vitest";
import { isEditRequest, isTextEdit } from "../../shared/contracts";

const base = { documentId: "doc", pageIndex: 0 };
const text = { index: 0, text: "Текст" };
const change = { kind: "text", ...text };
const unknown = { attachment: new Uint8Array(64) };

it("rejects extra IPC payloads before queuing edits", () => {
  expect(isEditRequest({ ...base, change })).toBe(true);
  expect(isEditRequest({ ...base, change, ...unknown })).toBe(false);
  expect(isEditRequest({ ...base, change: { ...change, ...unknown } })).toBe(false);
  expect(isTextEdit({ ...base, ...text, ...unknown })).toBe(false);
  expect(isEditRequest({ ...base, change: { kind: "pages", action: "rotate", pageIndex: 0, target: unknown } })).toBe(false);
});

it("rejects nested payloads inside text formatting", () => {
  const format = { indices: [0], family: "sans", color: "#0033ff", size: 12, bold: true, italic: false,
    lineHeight: 1.25, width: 0.6, align: "center" };
  const edit = { ...base, ...text, format };
  expect(isTextEdit(edit)).toBe(true);
  expect(isTextEdit({ ...edit, format: { ...format, ...unknown } })).toBe(false);
  expect(isTextEdit({ ...edit, format: { ...format, indices: [], origin: { x: 0, y: 0, ...unknown } } })).toBe(false);
});
