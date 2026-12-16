import { afterEach, expect, it, vi } from "vitest";
import { faceName, makeEdit, startModel, type Draft } from "../../src/features/document/draft";
import { restyle } from "../../src/features/document/suggestions";

const target = { index: 4, text: "рынка", x: 0.1, y: 0.2, width: 0.2, height: 0.04, style: {
  family: "TimesNewRomanPSMT", size: 14, em: 0.05, bold: false, italic: false,
  color: "#000000", baseline: 0.23, horizontal: true,
} };
const draft: Draft = {
  id: "sample", pageIndex: 0, pageWidth: 300, pageHeight: 280, items: [target], target,
  background: () => "#fff", sheet: {} as HTMLElement,
};
function measureWithCanvas() {
  const ctx = { font: "", measureText: (s: string) => ({ width: s.length * 50 }) };
  const load = vi.fn().mockResolvedValue([{}]);
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }), fonts: { load } });
  return { ctx, load };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["рынка ещё\nбольше", "рынка ещё больше сузил выбор"])(
  "measures a multiline edit in its original face (%s)", async text => {
    const { ctx, load } = measureWithCanvas();
    const result = await makeEdit(draft, { ...startModel(draft), text });
    expect(ctx.font).toContain('"Times New Roman"');
    expect(load).not.toHaveBeenCalled();
    expect(result.format).toMatchObject({ preserveFont: true, flow: "auto", indices: [4], size: 14 });
    expect(result.text).toContain("\n");
    expect(result.text.replaceAll("\n", " ")).toEqual(text.replaceAll("\n", " "));
  },
);

it("uses the direct edit path only if a single object has no subset or encoded spaces", async () => {
  measureWithCanvas();
  const model = { ...startModel(draft), text: "ещё" };
  expect((await makeEdit(draft, model)).format).toBeUndefined();
  for (const item of [{ ...target, style: { ...target.style, subset: "ABCDEF+" } },
    { ...target, text: "рынка\u00a0ещё" }]) {
    const input = { ...draft, target: item, items: [item] };
    const result = await makeEdit(input, { ...startModel(input), text: "ещё" });
    expect(result.format?.preserveFont).toBe(true);
    expect(result.format?.flow).toBeUndefined();
  }
});

it("loads and measures an explicitly selected replacement, including weight and slant", async () => {
  const { ctx, load } = measureWithCanvas();
  const model = restyle(startModel(draft), { family: "mono", bold: true, italic: true });
  const result = await makeEdit(draft, model);
  expect(faceName(model)).toBe("Clear Mono");
  expect(load).toHaveBeenCalledWith(ctx.font);
  expect(ctx.font).toContain("italic 700");
  expect(result.format?.preserveFont).toBeUndefined();
});

it("keeps a text insertion independent of neighbouring PDF fonts", async () => {
  measureWithCanvas();
  const input = { ...draft, target: undefined, origin: { x: 0.15, y: 0.7 }, items: [] };
  const result = await makeEdit(input, { ...startModel(input), text: "Новый" });
  expect(result.format?.origin).toEqual(input.origin);
  expect(result.format?.preserveFont).toBeUndefined();
});
