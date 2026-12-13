import { mkdtempSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  it("dispatches one request at a time and ignores duplicate replies", async () => {
    const first = client.request({ type: "open", path: "one.pdf" });
    const second = client.request({ type: "open", path: "two.pdf" });
    const firstId = worker.postMessage.mock.calls[0][0].id;
    expect(worker.postMessage).toHaveBeenCalledOnce();
    worker.emit("message", { id: firstId, result: { ok: true, value: "one" } });
    worker.emit("message", { id: firstId, result: { ok: true, value: "duplicate" } });
    const secondId = worker.postMessage.mock.calls[1][0].id;
    worker.emit("message", { id: secondId, result: { ok: true, value: "two" } });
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

  const edit = { documentId: "doc", pageIndex: 0, index: 0, text: "hello" };
  const save = { type: "save", edit, path: "copy.pdf" } as const;
  const preview = { type: "preview", edit } as const;
  const render = { type: "render", documentId: "doc", pageIndex: 0, width: 128 } as const;
  const info = { id: "doc", name: "test.pdf", pageCount: 1, fileSize: 3 };
  const snapshot = { info, bytes: new Uint8Array([9, 8, 7]), isDirty: true };

  function reply(target = worker, value: unknown = "ok", backup?: typeof snapshot) {
    const { id } = target.postMessage.mock.lastCall![0];
    target.emit("message", { id, result: { ok: true, value }, snapshot: backup });
  }

  it("drops a queued preview as soon as its draft is abandoned, keeping the active render", async () => {
    const active = client.request(render);
    const queued = client.request(preview);
    client.cancelPreview("doc");
    reply();
    expect((await active).ok).toBe(true);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect((await queued).ok).toBe(false);
    expect(worker.kill).not.toHaveBeenCalled();
  });

  it("only sends the latest waiting preview and resolves obsolete drafts", async () => {
    const first = client.request(preview);
    const old = client.request({ ...preview, edit: { ...edit, text: "old" } });
    const latest = client.request({ ...preview, edit: { ...edit, text: "new" } });
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect((await old).ok).toBe(false);
    reply();
    expect(worker.postMessage.mock.lastCall![0].command.edit.text).toBe("new");
    reply();
    await Promise.all([first, latest]);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
  });

  it("prioritizes saving over thumbnails, drops pending previews and times only sent requests", async () => {
    const first = client.request(render);
    const next = client.request({ ...render, pageIndex: 1 });
    const obsolete = client.request(preview);
    const write = client.request(save);
    expect(vi.getTimerCount()).toBe(1);
    expect((await obsolete).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(29_000);
    reply();
    expect(worker.postMessage.mock.lastCall![0].command.type).toBe("save");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(worker.kill).not.toHaveBeenCalled();
    reply(worker, info, snapshot);
    expect(worker.postMessage.mock.lastCall![0].command.pageIndex).toBe(1);
    reply();
    expect((await Promise.all([first, next, write])).every(result => result.ok)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a save queued behind a hung preview and restores the edited revision once", async () => {
    const apply = client.request({ type: "history", documentId: info.id, direction: "redo" });
    reply(worker, info, snapshot);
    await apply;
    const stuck = client.request(preview);
    const write = client.request(save);
    const replacement = new Worker();
    mocks.fork.mockReturnValue(replacement);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await stuck).ok).toBe(false);
    expect(replacement.postMessage).toHaveBeenCalledOnce();
    expect(replacement.postMessage.mock.lastCall![0]).toMatchObject({ command: save, snapshot });
    worker.emit("exit", 1);
    reply(replacement, info, snapshot);
    expect((await write).ok).toBe(true);
    const next = client.request(render);
    expect(replacement.postMessage.mock.lastCall![0].snapshot).toBeUndefined();
    reply(replacement);
    await next;
  });

  function replyOpen(path: string) {
    const { id } = worker.postMessage.mock.lastCall![0];
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
    const identity = { dev, ino, size, mtimeNs, ctimeNs };
    worker.emit("message", { id, result: { ok: true, value: info }, identity });
  }

  it.each([false, true])("recovers a file-backed document only if unchanged (modified=%s)", async changed => {
    const folder = mkdtempSync(join(tmpdir(), "clearpdf-"));
    const path = join(folder, info.name);
    const open = client.request({ type: "open", path });
    writeFileSync(path, snapshot.bytes);
    try {
      replyOpen(path);
      await open;
      const stuck = client.request(preview);
      const write = client.request(save);
      if (changed) {
        unlinkSync(path);
        writeFileSync(path, new Uint8Array([0, 0, 0]));
      }
      const replacement = new Worker();
      mocks.fork.mockReturnValue(replacement);
      worker.emit("exit", 1);
      expect((await stuck).ok).toBe(false);
      if (changed) {
        expect((await write).ok).toBe(false);
        expect(replacement.postMessage).not.toHaveBeenCalled();
        return;
      }
      await vi.waitFor(() => expect(replacement.postMessage).toHaveBeenCalledOnce());
      const sent = replacement.postMessage.mock.lastCall![0];
      expect(sent.command).toEqual(save);
      expect(sent.snapshot.info).toEqual(info);
      expect([...sent.snapshot.bytes]).toEqual([...snapshot.bytes]);
      expect(sent.snapshot.isDirty).toBe(false);
      reply(replacement, info, snapshot);
      expect((await write).ok).toBe(true);
    } finally {
      unlinkSync(path);
      rmdirSync(folder);
    }
  });

  it("notifies after failed postMessage and continues the queued save on the correct revision", async () => {
    const interruption = vi.fn();
    client = new PdfClient("pdfium.dll", interruption);
    const folder = mkdtempSync(join(tmpdir(), "clearpdf-"));
    const path = join(folder, info.name);
    writeFileSync(path, snapshot.bytes);
    try {
      const opened = client.request({ type: "open", path });
      replyOpen(path);
      await opened;
      worker.emit("exit", 1);
      interruption.mockClear();
      const broken = new Worker();
      broken.postMessage.mockImplementationOnce(() => { throw new Error("private.pdf"); });
      const fresh = new Worker();
      mocks.fork.mockReturnValueOnce(broken).mockReturnValueOnce(fresh);
      const draft = client.request(preview);
      const write = client.request(save);
      expect((await draft).ok).toBe(false);
      expect(interruption).toHaveBeenCalledOnce();
      expect(fresh.postMessage.mock.lastCall![0].command).toEqual(save);
      const current = { ...info, id: "final" };
      const revision = { info: current, bytes: new Uint8Array([5, 6, 7]), isDirty: false };
      reply(fresh, current, revision);
      expect((await write).ok).toBe(true);
      reply(broken, info, snapshot);
      broken.emit("exit", 1);
      expect(interruption).toHaveBeenCalledOnce();
      fresh.emit("exit", 1);
      const next = new Worker();
      mocks.fork.mockReturnValue(next);
      const page = client.request({ ...render, documentId: current.id });
      expect(next.postMessage.mock.lastCall![0].snapshot).toEqual(revision);
      reply(next);
      await page;
    } finally {
      unlinkSync(path);
      rmdirSync(folder);
    }
  });

  it.each([save, { type: "export", documentId: info.id, path: "copy.pdf" } as const])(
    "advises checking the destination if $type was interrupted", async command => {
      const write = client.request(command);
      worker.emit("exit", 1);
      expect(await write).toMatchObject({ ok: false, error: expect.stringMatching(/проверьте.*копи/i) });
      expect(worker.postMessage).toHaveBeenCalledOnce();
    },
  );

  it("bounds thumbnail backlog, reserves space for saving and settles everyone on stop", async () => {
    const pages = Array.from({ length: 64 }, (_, pageIndex) => client.request({ ...render, pageIndex }));
    const write = client.request(save);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    reply();
    expect(worker.postMessage.mock.lastCall![0].command).toEqual(save);
    reply(worker, info, snapshot);
    expect((await write).ok).toBe(true);
    for (let index = 1; index < pages.length; index++) reply();
    const results = await Promise.all(pages);
    expect(results.filter(result => result.ok)).toHaveLength(63);
    const waiting = [client.request(render), client.request(preview)];
    client.stop();
    expect((await Promise.all(waiting)).every(result => !result.ok)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds the aggregate binary payload including the active change", async () => {
    const extra = new Uint8Array(16 * 1024 * 1024);
    const change = { kind: "pages", action: "append", pageIndex: 0, extra } as const;
    const append = () => client.request({ type: "apply", edit: { documentId: "doc", pageIndex: 0, change } });
    const requests = Array.from({ length: 16 }, append);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect((await append()).ok).toBe(false);
    reply(worker, info, snapshot);
    const accepted = append();
    client.stop();
    expect((await accepted).ok).toBe(false);
    await Promise.all(requests);
  });

  it("keeps an unsent save even if the first preview after recovery times out", async () => {
    const apply = client.request({ type: "history", documentId: info.id, direction: "redo" });
    reply(worker, info, snapshot);
    await apply;
    worker.emit("exit", 1);
    const second = new Worker();
    mocks.fork.mockReturnValue(second);
    const stuck = client.request(preview);
    expect(second.postMessage.mock.lastCall![0].snapshot).toEqual(snapshot);
    const write = client.request(save);
    const third = new Worker();
    mocks.fork.mockReturnValue(third);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await stuck).ok).toBe(false);
    expect(third.postMessage).toHaveBeenCalledOnce();
    expect(third.postMessage.mock.lastCall![0]).toMatchObject({ command: save, snapshot });
    reply(third, info, snapshot);
    expect((await write).ok).toBe(true);
  });

  it("handles fatal process errors without exposing the diagnostic report or replaying writes", async () => {
    const interruption = vi.fn();
    client = new PdfClient("pdfium.dll", interruption);
    const write = client.request(save);
    const next = client.request(render);
    worker.emit("error", "FatalError", "private.pdf", "secret");
    worker.emit("exit", 1);
    const results = await Promise.all([write, next]);
    expect(results.every(result => !result.ok)).toBe(true);
    expect(JSON.stringify(results)).not.toMatch(/private|secret/);
    expect(interruption).toHaveBeenCalledOnce();
    expect(mocks.fork).toHaveBeenCalledOnce();
  });

  it("does not copy private worker output or launch errors into the main log", async () => {
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      mocks.fork.mockImplementationOnce(() => { throw new Error("private.pdf"); });
      const result = await client.request(render);
      expect(JSON.stringify(result)).not.toContain("private.pdf");
      const next = client.request(render);
      worker.stderr.emit("data", Buffer.from("private.pdf"));
      reply();
      await next;
      expect(log.mock.calls.map(([chunk]) => String(chunk)).join("")).not.toContain("private.pdf");
    } finally {
      log.mockRestore();
    }
  });
});
