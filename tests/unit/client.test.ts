import { EventEmitter } from "node:events";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock("electron", () => ({ utilityProcess: { fork: mocks.fork } }));
import { PdfClient } from "../../electron/pdf/client";

class Worker extends EventEmitter {
  stderr = new EventEmitter();
  postMessage = vi.fn();
  kill = vi.fn();
}

describe("PDFium process lifecycle", () => {
  let worker: Worker;
  let client: PdfClient;
  beforeEach(() => {
    vi.useFakeTimers();
    worker = new Worker();
    mocks.fork.mockReset().mockReturnValue(worker);
    client = new PdfClient("pdfium.dll");
  });
  afterEach(() => {
    client.stop();
    vi.useRealTimers();
  });

  it("matches out-of-order replies to their requests", async () => {
    const first = client.request({ type: "open", path: "one.pdf" });
    const second = client.request({ type: "open", path: "two.pdf" });
    const firstId = worker.postMessage.mock.calls[0][0].id;
    const secondId = worker.postMessage.mock.calls[1][0].id;
    worker.emit("message", { id: secondId, result: { ok: true, value: "two" } });
    worker.emit("message", { id: firstId, result: { ok: true, value: "one" } });
    worker.emit("message", { id: firstId, result: { ok: true, value: "duplicate" } });
    expect(await first).toEqual({ ok: true, value: "one" });
    expect(await second).toEqual({ ok: true, value: "two" });
    expect(mocks.fork).toHaveBeenCalledTimes(1);
  });

  it("settles every pending request after a crash and starts a fresh process", async () => {
    const first = client.request({ type: "open", path: "one.pdf" });
    const second = client.request({ type: "open", path: "two.pdf" });
    worker.emit("exit", 1);
    expect((await first).ok).toBe(false);
    expect((await second).ok).toBe(false);
    const replacement = new Worker();
    mocks.fork.mockReturnValue(replacement);
    const third = client.request({ type: "open", path: "three.pdf" });
    worker.emit("exit", 1);
    const id = replacement.postMessage.mock.calls[0][0].id;
    replacement.emit("message", { id, result: { ok: true, value: "three" } });
    expect(await third).toEqual({ ok: true, value: "three" });
    expect(mocks.fork).toHaveBeenCalledTimes(2);
  });

  it("sends the latest private snapshot only when recreating the worker", async () => {
    const version = (id: string) => ({
      info: { id, pageCount: 1, name: "test.pdf", fileSize: 1 },
      bytes: new Uint8Array([9]), isDirty: true,
    });
    for (const id of ["old", "new"]) {
      const pending = client.request({ type: "history", documentId: id, direction: "redo" });
      const request = worker.postMessage.mock.lastCall![0];
      const result = { ok: true, value: { id } };
      worker.emit("message", { id: request.id, result, snapshot: version(id) });
      expect(await pending).toEqual(result);
    }

    worker.emit("exit", 1);
    const replacement = new Worker();
    mocks.fork.mockReturnValue(replacement);
    const render = client.request({ type: "render", documentId: "new", pageIndex: 0, width: 256 });
    const restore = replacement.postMessage.mock.lastCall![0];
    expect(restore.snapshot).toEqual(version("new"));
    replacement.emit("message", { id: restore.id, result: { ok: true, value: "rendered" } });
    expect((await render).ok).toBe(true);

    const opened = client.request({ type: "open", path: "other.pdf" });
    const request = replacement.postMessage.mock.lastCall![0];
    expect(request.snapshot).toBeUndefined();
    replacement.emit("message", { id: request.id, result: { ok: true, value: { id: "other" } } });
    await opened;
    replacement.emit("exit", 1);
    const another = new Worker();
    mocks.fork.mockReturnValue(another);
    const fresh = client.request({ type: "open", path: "third.pdf" });
    const command = another.postMessage.mock.lastCall![0];
    expect(command.snapshot).toBeUndefined();
    another.emit("message", { id: command.id, result: { ok: true, value: "opened" } });
    await fresh;
  });

  it("terminates a hung worker and settles its request", async () => {
    const pending = client.request({ type: "open", path: "one.pdf" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await pending).ok).toBe(false);
    expect(worker.kill).toHaveBeenCalledOnce();
  });

  it("retains the last good revision across a timeout and a failed replacement open", async () => {
    const change = client.request({ type: "history", documentId: "old", direction: "redo" });
    const snapshot = { info: { id: "latest" }, bytes: new Uint8Array([9]), isDirty: true };
    const id = worker.postMessage.mock.lastCall![0].id;
    worker.emit("message", { id, result: { ok: true, value: snapshot.info }, snapshot });
    await change;
    const pending = client.request({ type: "render", documentId: "latest", pageIndex: 0, width: 256 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toMatchObject({ ok: false, error: expect.stringContaining("Повторите действие") });

    const replacement = new Worker();
    mocks.fork.mockReturnValue(replacement);
    const open = client.request({ type: "open", path: "broken.pdf" });
    const openId = replacement.postMessage.mock.lastCall![0].id;
    replacement.emit("message", { id: openId, result: { ok: false, error: "bad document" } });
    await open;
    const save = client.request({ type: "export", documentId: "latest", path: "copy.pdf" });
    const request = replacement.postMessage.mock.lastCall![0];
    expect(request.snapshot).toEqual(snapshot);
    replacement.emit("message", { id: request.id, result: { ok: true, value: snapshot.info } });
    expect((await save).ok).toBe(true);
  });

  it("reports startup and message delivery failures", async () => {
    mocks.fork.mockImplementationOnce(() => { throw new Error("failed"); });
    expect((await client.request({ type: "open", path: "one.pdf" })).ok).toBe(false);
    worker.postMessage.mockImplementationOnce(() => { throw new Error("closed"); });
    expect((await client.request({ type: "open", path: "two.pdf" })).ok).toBe(false);
  });
});
