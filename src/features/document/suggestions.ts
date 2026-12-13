import { MIN_FONT, type TextPreview, type TextFormat } from "../../../shared/contracts";
import type { Model } from "./draft";

const SIZE_STEP = 0.5;
const MAX_EXTRA_PROBES = 4;
type Family = TextFormat["family"];
export type Check = (candidate: Model) => Promise<TextPreview>;

export const families: Record<Family, string> = {
  sans: "DejaVu Sans", serif: "DejaVu Serif", mono: "DejaVu Mono",
};

export function restyle(model: Model, patch: Partial<TextFormat>): Model {
  return { ...model, original: false, changed: true, format: { ...model.format, ...patch } };
}

export async function suggestFont(model: Model, check: Check, signal?: AbortSignal) {
  const preferred = model.format.family;
  const order = new Set<Family>([preferred, "sans", "serif", "mono"]);
  if (!model.original) order.delete(preferred);
  let oversized: Model | undefined;
  for (const family of order) {
    signal?.throwIfAborted();
    const candidate = restyle(model, { family });
    const result = await check(candidate);
    if (result.kind === "ok") return candidate;
    if (result.kind === "overflow") oversized ??= candidate;
  }
  return oversized;
}

export async function findSize(model: Model, check: Check, signal?: AbortSignal) {
  let lower = MIN_FONT / SIZE_STEP;
  let upper = Math.ceil(model.format.size / SIZE_STEP) - 1;
  let best: Model | undefined;
  const skipped: number[] = [];
  while (lower <= upper) {
    signal?.throwIfAborted();
    const step = Math.floor((upper + lower) / 2);
    const candidate = restyle(model, { size: step * SIZE_STEP });
    const result = await check(candidate);
    if (result.kind === "font") return undefined;
    if (result.kind === "ok" && !result.tight) {
      best = candidate;
      lower = step + 1;
    } else {
      // Wrapping can move a word away from an obstacle at a larger size.
      if (result.kind === "overflow" && result.conflict && step < upper && skipped.length < MAX_EXTRA_PROBES) {
        skipped.push(Math.ceil((step + upper) / 2));
      }
      upper = step - 1;
    }
  }
  for (const step of skipped) {
    signal?.throwIfAborted();
    const candidate = restyle(model, { size: step * SIZE_STEP });
    const result = await check(candidate);
    if (result.kind === "ok" && !result.tight) return candidate;
  }
  return best;
}
