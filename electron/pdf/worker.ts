import { logFailure } from "../diagnostics.js";
import { PdfDocument } from "./document.js";
import type { WorkerCommand, WorkerRequest, WorkerResponse } from "./protocol.js";

import { PageError } from "./pages.js";

const port = process.parentPort;
const libraryPath = process.argv[2];
if (!port || !libraryPath) throw new Error("Не заданы параметры процесса PDFium.");

const document = new PdfDocument(libraryPath);

function execute(command: WorkerCommand) {
  switch (command.type) {
    case "preview": return document.preview(command.edit);
    case "apply": return document.apply(command.edit);
    case "history": return document.history(command.documentId, command.direction);
    case "export": return document.saveCopy(command.documentId, command.path, command.copyOnly);
    case "dimensions": return document.dimensions(command.documentId, command.start, command.count);
    case "selection": return document.selection(command.documentId, command.pageIndex, command.from, command.to);
    case "find": return document.find(command.documentId, command.pageIndex, command.query, command.start);
    case "notes": return document.notes(command.documentId, command.pageIndex);
    case "images": return document.images(command.documentId, command.pageIndex);
    case "open": return document.open(command.path);
    case "save": return document.saveEdit(command.edit, command.path, command.copyOnly);
    case "text": return document.textObjects(command.documentId, command.pageIndex);
    case "render": return document.render(command.documentId, command.pageIndex, command.width);
    default: throw new Error("Неизвестная операция с документом.");
  }
}

function reply(build: () => WorkerResponse) {
  try {
    port.postMessage(build());
  } catch (error) {
    // A committed revision may now differ from the last snapshot acknowledged by the client.
    logFailure("PDFium response delivery failed", error);
    process.exit(1);
  }
}

let isBusy = false;
let hasOpenedDocument = false;
port.on("message", (event: { data: WorkerRequest }) => {
  const data = event?.data;
  if (!data || !Number.isSafeInteger(data.id)) return;
  const success = (value: unknown) => {
    if (data.command.type === "open") hasOpenedDocument = true;
    const isChange = ["apply", "history", "export", "save"].includes(data.command.type);
    reply(() => ({
      id: data.id, result: { ok: true, value },
      ...(isChange && { snapshot: document.snapshot() }),
      ...(data.command.type === "open" && { identity: document.sourceIdentity }),
    }));
  };
  const failure = (error: unknown) => {
    logFailure("PDFium operation failed", error);
    const message = error instanceof Error && !("code" in error) &&
      /^[А-ЯЁ][^\\/\r\n]*$/u.test(error.message) &&
      (error.constructor === Error || error instanceof PageError) ? error.message : "Не удалось обработать PDF.";
    reply(() => ({ id: data.id, result: { ok: false, error: message } }));
  };
  try {
    if (isBusy) throw new Error("Дождитесь окончания обработки документа.");
    if (data.snapshot && !hasOpenedDocument) {
      document.restore(data.snapshot);
      hasOpenedDocument = true;
    }
    const value = execute(data.command);
    if (!(value instanceof Promise)) return success(value);
    isBusy = true;
    void value.then(success).catch(failure).finally(() => { isBusy = false; });
  } catch (error) {
    failure(error);
  }
});

process.on("exit", () => document.dispose());
