import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TriangleAlert } from "lucide-react";
import { isTextEdit, MIN_FONT, MAX_FONT, MAX_LINES, type Box, type FlowPreview, type TextEdit } from "../../../shared/contracts";
import { makeEdit, NarrowFrame, type Draft, type Model } from "./draft";
import { families, findSize, suggestFont, type Check } from "./suggestions";

const TYPING_PAUSE_MS = 240;

interface Notice {
  message: string;
  conflict?: Box;
  font?: Model;
  canFit?: boolean;
  canRetry?: boolean;
}

type Report = { edit: TextEdit; flow?: FlowPreview; notice?: never } | { notice: Notice; edit?: never; flow?: never };

class InvalidDraft extends Error {}
class PreviewError extends Error {}

async function prepareEdit(draft: Draft, model: Model) {
  if (draft.origin && !model.text.trim()) throw new InvalidDraft("Введите текст для вставки.");
  if (model.format.size < MIN_FONT || model.format.size > MAX_FONT) {
    throw new InvalidDraft(`Выберите размер от ${MIN_FONT} до ${MAX_FONT} пт.`);
  }
  const edit = await makeEdit(draft, model);
  if (!isTextEdit(edit)) {
    throw new InvalidDraft(`Проверьте длину текста и ширину блока. Допустимо до ${MAX_LINES} строк.`);
  }
  return edit;
}

async function inspect(edit: TextEdit, signal: AbortSignal) {
  signal.throwIfAborted();
  const api = window.clearPdf!;
  const cancel = () => api.cancelPreview(edit.documentId);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await api.previewText(edit);
    signal.throwIfAborted();
    if (!result.ok) throw new PreviewError(result.error);
    return result.value;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function tester(draft: Draft, signal: AbortSignal): Check {
  return async model => {
    try {
      return await inspect(await prepareEdit(draft, model), signal);
    } catch (error) {
      if (error instanceof NarrowFrame) return { kind: "overflow" };
      throw error;
    }
  };
}

function failure(error: unknown): Notice {
  if (error instanceof InvalidDraft) return { message: error.message };
  if (error instanceof PreviewError) return { message: error.message, canRetry: true };
  return { message: "Не удалось проверить текст. Повторите проверку.", canRetry: true };
}

function overflow(model: Model, canFormat: boolean, conflict?: Box): Notice {
  const canFit = canFormat && model.format.size > MIN_FONT;
  const message = conflict ? "Текст перекрывает соседнюю строку." : "Текст не помещается на странице.";
  return { message, conflict, canFit };
}

async function review(draft: Draft, model: Model, canFormat: boolean, signal: AbortSignal): Promise<Report> {
  try {
    const edit = await prepareEdit(draft, model);
    const result = await inspect(edit, signal);
    if (result.kind === "ok") return { edit, flow: result.flow };
    if (result.kind === "overflow") return { notice: overflow(model, canFormat, result.conflict) };
    const font = canFormat ? await suggestFont(model, tester(draft, signal), signal) : undefined;
    const message = font ? "В выбранном шрифте не удаётся сохранить все символы." :
      "Доступные шрифты не передают текст точно. Проверьте символы.";
    return { notice: { message, font } };
  } catch (error) {
    if (error instanceof NarrowFrame) {
      return { notice: { ...overflow(model, canFormat), message: "Символ не помещается. Увеличьте ширину строки с помощью Alt + →." } };
    }
    return { notice: failure(error) };
  }
}

interface Job {
  model: Model;
  controller: AbortController;
  report: Promise<Report>;
}

function useReport(draft: Draft, model: Model, canFormat: boolean, isDirty: boolean) {
  const current = useRef<Job | null>(null);
  const [status, show] = useState<{ model: Model; notice?: Notice; flow?: FlowPreview }>();
  const check = () => {
    if (current.current?.model === model) return current.current.report;
    const controller = new AbortController();
    const report = review(draft, model, canFormat, controller.signal).then(result => {
      if (!controller.signal.aborted) show({ model, notice: result.notice, flow: result.flow });
      return result;
    });
    current.current = { controller, report, model };
    return report;
  };
  useLayoutEffect(() => {
    if (!isDirty) return;
    const timer = window.setTimeout(check, TYPING_PAUSE_MS);
    return () => {
      window.clearTimeout(timer);
      current.current?.controller.abort();
      current.current = null;
    };
  }, [model, draft, isDirty, canFormat]);
  const retry = () => {
    current.current?.controller.abort();
    current.current = null;
    show(undefined);
    void check();
  };
  const latest = status?.model === model ? status : undefined;
  return { notice: latest?.notice, flow: latest?.flow, check, retry, current, show };
}

export function useDraftPreview(draft: Draft, model: Model, canFormat: boolean, isDirty: boolean, set: (m: Model) => void) {
  const { notice, flow, check, retry, current, show } = useReport(draft, model, canFormat, isDirty);
  const [fitting, mark] = useState<Model>();
  const accept = (updated: Model) => {
    set(updated);
    draft.sheet.querySelector("textarea")?.focus({ preventScroll: true });
  };
  const fix = async () => {
    if (notice?.font) return accept(notice.font);
    if (notice?.canRetry) return retry();
    const signal = current.current?.controller.signal;
    if (!signal || !notice?.canFit || fitting === model) return;
    mark(model);
    try {
      const match = await findSize(model, tester(draft, signal), signal);
      if (signal.aborted) return;
      if (match) accept(match);
      else show({ model, notice: { conflict: notice.conflict, message: "Размер подобрать не удалось. Измените ширину или сократите текст." } });
    } catch (error) {
      if (!signal.aborted) show({ model, notice: failure(error) });
    } finally {
      if (!signal.aborted) mark(undefined);
    }
  };
  const banner = notice && <Warning {...{ notice, fix, draft }} isFitting={fitting === model} />;
  return { banner, flow, submitEdit: check, hasIssue: !!notice };
}

function Warning({ notice, fix, draft, isFitting }: {
  notice: Notice; fix: () => void; draft: Draft; isFitting: boolean;
}) {
  const { conflict, font, canFit, canRetry } = notice;
  const action = font ? "Выбрать " + families[font.format.family] :
    canFit ? (isFitting ? "Подбираю…" : "Подогнать размер") : canRetry ? "Повторить" : "";
  return <>
    <div className="draft-notice" role="status">
      <TriangleAlert aria-hidden="true" />
      <span>{notice.message}</span>
      {action && <button className="primary" onClick={fix} disabled={isFitting}>{action}</button>}
    </div>
    {conflict && createPortal(<div aria-hidden="true" className="draft-conflict" style={{
      left: conflict.x * 100 + "%", top: conflict.y * 100 + "%",
      width: conflict.width * 100 + "%", height: conflict.height * 100 + "%",
    }} />, draft.sheet)}
  </>;
}
