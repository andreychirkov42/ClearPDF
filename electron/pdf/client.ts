import { utilityProcess, type UtilityProcess } from "electron";
import type { BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { logFailure } from "../diagnostics.js";
import type { DocumentInfo, Result } from "../../shared/contracts.js";
import type { DocumentSnapshot, SourceIdentity, WorkerCommand, WorkerResponse } from "./protocol.js";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REQUESTS = 64;
const WRITE_RESERVE = 1;
const MAX_BINARY_BYTES = 256 * 1024 * 1024;
const REOPEN = "Откройте документ повторно.";
const OVERLOADED = "Слишком много задач PDFium. Дождитесь окончания обработки и повторите действие.";

interface PendingRequest {
  readonly command: WorkerCommand;
  readonly resolve: (result: Result<unknown>) => void;
}

interface ActiveRequest extends PendingRequest {
  readonly id: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Original {
  readonly path: string;
  readonly info: DocumentInfo;
  readonly stats: SourceIdentity;
}

function isMutation(command: WorkerCommand) {
  return ["apply", "history", "save", "export", "open"].includes(command.type);
}

function binaryBytes({ command }: PendingRequest) {
  if (command.type !== "apply") return 0;
  const { change } = command.edit;
  if (change.kind === "pages") return change.extra?.buffer.byteLength ?? 0;
  if (change.kind === "image") return change.pixels?.buffer.byteLength ?? 0;
  return 0;
}

function sameFile(a: SourceIdentity, b: BigIntStats) {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

// File-backed revisions have no in-memory backup. Only materialize one after losing the worker.
async function recoverOriginal({ path, info, stats }: Original) {
  if (info.fileSize !== Number(stats.size) || !info.fileSize || info.fileSize > MAX_BINARY_BYTES) {
    throw new Error(REOPEN);
  }
  const file = await open(path, "r");
  try {
    if (!sameFile(stats, await file.stat({ bigint: true }))) throw new Error(REOPEN);
    const bytes = Buffer.alloc(info.fileSize);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error(REOPEN);
      offset += bytesRead;
    }
    if (!sameFile(stats, await file.stat({ bigint: true }))) throw new Error(REOPEN);
    return { info, bytes, isDirty: false };
  } finally {
    await file.close();
  }
}

export class PdfClient {
  private child: UtilityProcess | null = null;
  private nextId = 0;
  private snapshot?: DocumentSnapshot;
  private original?: Original;
  private needsRestore = false;
  private active?: ActiveRequest;
  private queue: PendingRequest[] = [];

  constructor(private readonly libraryPath: string, private readonly onInterruption?: () => void) {}

  request<T>(command: WorkerCommand): Promise<Result<T>> {
    return new Promise((resolve) => {
      const request: PendingRequest = { command, resolve: result => resolve(result as Result<T>) };
      if (command.type === "preview" || isMutation(command)) this.cancelPreview();
      const limit = isMutation(command) ? MAX_REQUESTS : MAX_REQUESTS - WRITE_RESERVE;
      const outstanding = this.active ? [this.active, ...this.queue] : this.queue;
      const bytes = outstanding.reduce((sum, item) => sum + binaryBytes(item), binaryBytes(request));
      if (outstanding.length >= limit || bytes > MAX_BINARY_BYTES) {
        return resolve({ ok: false, error: OVERLOADED });
      }
      this.queue = [...this.queue, request];
      this.dispatch();
    });
  }

  cancelPreview(documentId?: string) {
    this.queue = this.queue.filter(request => {
      const { command } = request;
      if (command.type !== "preview" || (documentId && documentId !== command.edit.documentId)) return true;
      request.resolve({ ok: false, error: "Предпросмотр устарел." });
      return false;
    });
  }

  private dispatch() {
    if (this.active || !this.queue.length) return;
    const next = this.queue.find(item => isMutation(item.command)) ?? this.queue[0];
    this.queue = this.queue.filter(item => item !== next);
    const { command } = next;
    const id = ++this.nextId;
    this.active = { ...next, id, timer: this.startTimer() };
    if (this.needsRestore && command.type !== "open" && !this.snapshot && this.original) {
      void this.recover(this.active, this.original);
      return;
    }
    this.send(this.active);
  }

  private startTimer() {
    return setTimeout(() => this.interrupted("Обработка заняла слишком много времени."), REQUEST_TIMEOUT_MS);
  }

  private async recover(request: ActiveRequest, source: Original) {
    try {
      const snapshot = await recoverOriginal(source);
      if (this.active !== request) return;
      this.snapshot = snapshot;
      clearTimeout(request.timer);
      this.active = { ...request, timer: this.startTimer() };
      this.send(this.active);
    } catch (error) {
      if (this.active !== request) return;
      logFailure("PDFium original recovery failed", error);
      this.stop(`Исходный файл изменился или недоступен. ${REOPEN}`);
    }
  }

  private send({ id, command }: ActiveRequest) {
    try {
      const child = this.getChild();
      const snapshot = this.needsRestore && command.type !== "open" ? this.snapshot : undefined;
      child.postMessage({ id, command, snapshot });
    } catch (error) {
      logFailure("PDFium worker launch or message delivery failed", error);
      if (this.child) this.interrupted("Не удалось передать запрос процессу PDFium.");
      else this.stop("Не удалось запустить PDFium. Проверьте установку его библиотеки.");
    }
  }

  private interrupted(reason: string) {
    const advice = this.snapshot || this.original
      ? "Повторите действие для восстановления документа." : REOPEN;
    const message = `${reason} ${advice}`;
    // Never replay a command that might already have written a file.
    const canResume = this.child && this.active && !isMutation(this.active.command);
    const operation = this.active?.command.type;
    const mayHaveSaved = this.child && (operation === "save" || operation === "export");
    this.disconnect(mayHaveSaved
      ? `${reason} Перед повторным сохранением проверьте, появилась ли копия в выбранной папке.`
      : message);
    if (!canResume) this.rejectWaiting(message);
    try {
      this.onInterruption?.();
    } catch (error) {
      logFailure("PDFium interruption notification failed", error);
    }
    this.dispatch();
  }

  private getChild(): UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(join(__dirname, "worker-entry.js"), [this.libraryPath], {
      serviceName: "ClearPDF PDFium",
      stdio: "ignore",
    });
    this.child = child;
    child.on("message", (response: WorkerResponse) => {
      if (child === this.child) this.receive(response);
    });
    child.on("error", () => {
      if (this.child === child) this.interrupted("Произошла ошибка процесса PDFium.");
    });
    child.on("exit", (code) => {
      if (this.child !== child) return;
      process.stderr.write(`PDFium worker exited: ${code}\n`);
      this.interrupted("Процесс PDFium завершился.");
    });
    return child;
  }

  private receive(response: WorkerResponse): void {
    const active = this.active;
    if (!active || active.id !== response.id) return;
    clearTimeout(active.timer);
    this.active = undefined;
    const { command } = active;
    const { result, identity } = response;
    if (result.ok) {
      this.needsRestore = false;
      if (command.type === "open") {
        this.snapshot = undefined;
        this.original = identity
          ? { path: command.path, info: result.value as DocumentInfo, stats: identity } : undefined;
      } else if (isMutation(command)) {
        this.snapshot = response.snapshot;
      }
    }
    active.resolve(result);
    this.dispatch();
  }

  private disconnect(error: string) {
    const child = this.child;
    this.child = null;
    this.needsRestore = !!(this.snapshot || this.original);
    if (this.active) {
      clearTimeout(this.active.timer);
      this.active.resolve({ ok: false, error });
      this.active = undefined;
    }
    try {
      child?.kill();
    } catch (error) {
      logFailure("PDFium worker termination failed", error);
    }
  }

  private rejectWaiting(error: string) {
    this.queue.forEach(request => request.resolve({ ok: false, error }));
    this.queue = [];
  }

  stop(message = "Приложение закрывается."): void {
    this.disconnect(message);
    this.rejectWaiting(message);
  }
}
