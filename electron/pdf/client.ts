import { utilityProcess, type UtilityProcess } from "electron";
import { join } from "node:path";
import type { Result } from "../../shared/contracts.js";
import type { DocumentSnapshot, WorkerCommand, WorkerResponse } from "./protocol.js";

const REQUEST_TIMEOUT_MS = 30_000;

interface PendingRequest {
  readonly type: WorkerCommand["type"];
  readonly resolve: (result: Result<unknown>) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class PdfClient {
  private child: UtilityProcess | null = null;
  private nextId = 0;
  private snapshot?: DocumentSnapshot;
  private needsRestore = false;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(private readonly libraryPath: string, private readonly onInterruption?: () => void) {}

  request<T>(command: WorkerCommand): Promise<Result<T>> {
    return new Promise((resolve) => {
      try {
        const child = this.getChild();
        const id = ++this.nextId;
        const timer = setTimeout(() => this.interrupted("Обработка заняла слишком много времени."), REQUEST_TIMEOUT_MS);
        this.pending.set(id, { type: command.type, resolve: result => resolve(result as Result<T>), timer });
        const snapshot = this.needsRestore && command.type !== "open" ? this.snapshot : undefined;
        child.postMessage({ id, command, snapshot });
        if (snapshot) this.needsRestore = false;
      } catch (error) {
        process.stderr.write(`PDFium worker launch failed: ${String(error)}\n`);
        this.stop("Не удалось запустить PDFium. Проверьте установку его библиотеки.");
        resolve({ ok: false, error: "Не удалось запустить PDFium. Проверьте установку его библиотеки." });
      }
    });
  }

  private interrupted(reason: string) {
    const advice = this.snapshot
      ? "Повторите действие для восстановления документа."
      : "Откройте документ повторно.";
    this.stop(`${reason} ${advice}`);
    this.onInterruption?.();
  }

  private getChild(): UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(join(__dirname, "worker.js"), [this.libraryPath], {
      serviceName: "ClearPDF PDFium",
      stdio: "pipe",
    });
    this.child = child;
    this.needsRestore = !!this.snapshot;
    child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
    child.on("message", (response: WorkerResponse) => this.receive(response));
    child.on("exit", (code) => {
      if (this.child !== child) return;
      process.stderr.write(`PDFium worker exited: ${code}\n`);
      this.interrupted("Процесс PDFium завершился.");
    });
    return child;
  }

  private receive(response: WorkerResponse): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    if (response.result.ok && ["apply", "history", "save", "export", "open"].includes(pending.type)) {
      this.snapshot = pending.type === "open" ? undefined : response.snapshot;
      this.needsRestore = false;
    }
    pending.resolve(response.result);
  }

  stop(message = "Приложение закрывается."): void {
    const child = this.child;
    this.child = null;
    child?.kill();
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.resolve({ ok: false, error: message });
    }
    this.pending.clear();
  }
}
