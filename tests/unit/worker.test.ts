import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  identity: vi.fn(),
  render: vi.fn(),
  dimensions: vi.fn(),
  selection: vi.fn(),
  textObjects: vi.fn(),
  preview: vi.fn(),
  saveEdit: vi.fn(),
  snapshot: vi.fn(),
  restore: vi.fn(),
  apply: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("../../electron/pdf/document", () => ({
  PdfDocument: class {
    open = mocks.open;
    get sourceIdentity() { return mocks.identity(); }
    render = mocks.render;
    dimensions = mocks.dimensions;
    selection = mocks.selection;
    textObjects = mocks.textObjects;
    preview = mocks.preview;
    saveEdit = mocks.saveEdit;
    snapshot = mocks.snapshot;
    restore = mocks.restore;
    apply = mocks.apply;
    dispose = mocks.dispose;
  },
}));

describe("PDFium worker dispatch", () => {
  const originalArgv = [...process.argv];
  const originalPort = Object.getOwnPropertyDescriptor(process, "parentPort");
  const originalExitListeners = process.listeners("exit");
  afterEach(() => {
    process.argv = originalArgv;
    if (originalPort) Object.defineProperty(process, "parentPort", originalPort);
    else Reflect.deleteProperty(process, "parentPort");
    for (const listener of process.listeners("exit")) {
      if (!originalExitListeners.includes(listener)) process.removeListener("exit", listener);
    }
    vi.resetModules();
  });

  it("opens and renders documents and returns operation failures", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    Object.defineProperty(process, "parentPort", { value: port, configurable: true });
    process.argv = ["node", "worker", "pdfium.dll"];
    await import("../../electron/pdf/worker");
    mocks.open.mockReturnValueOnce({ id: "document" });
    port.emit("message", { data: { id: 1, command: { type: "open", path: "test.pdf" } } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 1, result: { ok: true, value: { id: "document" } } });
    mocks.render.mockReturnValueOnce({ width: 300 });
    port.emit("message", { data: { id: 2, command: { type: "render", documentId: "document", pageIndex: 0, width: 300 } } });
    expect(mocks.render).toHaveBeenCalledWith("document", 0, 300);
    port.emit("message", { data: { id: 4, command: { type: "text", documentId: "document", pageIndex: 1 } } });
    expect(mocks.textObjects).toHaveBeenCalledWith("document", 1);
    const edit = { documentId: "document", pageIndex: 1, index: 3, text: "New" };
    port.emit("message", { data: { id: 5, command: { type: "save", edit, path: "copy.pdf" } } });
    expect(mocks.saveEdit).toHaveBeenCalledWith(edit, "copy.pdf", undefined);
    mocks.preview.mockReturnValueOnce({ kind: "overflow" });
    port.emit("message", { data: { id: 6, command: { type: "preview", edit } } });
    expect(mocks.preview).toHaveBeenCalledWith(edit);
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 6, result: { ok: true, value: { kind: "overflow" } } });
    mocks.open.mockImplementationOnce(() => { throw new Error("Некорректный PDF"); });
    port.emit("message", { data: { id: 3, command: { type: "open", path: "broken.pdf" } } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 3, result: { ok: false, error: "Некорректный PDF" } });
    for (const listener of process.listeners("exit")) {
      if (!originalExitListeners.includes(listener)) listener(0);
    }
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("sends a private snapshot with a successful asynchronous change and restores before rendering", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    Object.defineProperty(process, "parentPort", { value: port, configurable: true });
    process.argv = ["node", "worker", "pdfium.dll"];
    await import("../../electron/pdf/worker");
    const info = { id: "updated" };
    const snapshot = { info, bytes: new Uint8Array([1]), isDirty: true };
    mocks.apply.mockResolvedValueOnce(info);
    mocks.snapshot.mockReturnValueOnce(snapshot);
    port.emit("message", { data: { id: 8, command: { type: "apply", edit: {} } } });
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenLastCalledWith({
      id: 8, result: { ok: true, value: info }, snapshot,
    }));
    port.emit("message", { data: { id: 9, snapshot, command: {
      type: "render", documentId: "updated", pageIndex: 0, width: 300,
    } } });
    expect(mocks.restore).toHaveBeenCalledWith(snapshot);
    expect(mocks.restore.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.render.mock.invocationCallOrder.at(-1)!);
  });

  it("ignores a queued recovery if another document has already opened", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    Object.defineProperty(process, "parentPort", { value: port, configurable: true });
    process.argv = ["node", "worker", "pdfium.dll"];
    await import("../../electron/pdf/worker");
    mocks.restore.mockClear();
    mocks.open.mockReturnValueOnce({ id: "new" });
    port.emit("message", { data: { id: 1, command: { type: "open", path: "new.pdf" } } });
    const snapshot = { info: { id: "old" }, bytes: new Uint8Array([1]), isDirty: true };
    port.emit("message", { data: { id: 2, snapshot, command: {
      type: "render", documentId: "old", pageIndex: 0, width: 300,
    } } });
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it("dispatches dimensions and selection and survives malformed requests", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    Object.defineProperty(process, "parentPort", { value: port, configurable: true });
    process.argv = ["node", "worker", "pdfium.dll"];
    await import("../../electron/pdf/worker");
    for (const invalid of [null, {}, { data: null }]) port.emit("message", invalid);
    port.emit("message", { data: { id: 1, command: { type: "unknown" } } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 1, result: { ok: false, error: expect.any(String) } });
    mocks.dimensions.mockReturnValueOnce([0, 1.5]);
    const dimensions = { type: "dimensions", documentId: "test", start: 5, count: 2 };
    port.emit("message", { data: { id: 2, command: dimensions } });
    expect(mocks.dimensions).toHaveBeenCalledWith("test", 5, 2);
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 2, result: { ok: true, value: [0, 1.5] } });
    const from = { x: 0.1, y: 0.3 }, to = { x: 0.5, y: 0.3 };
    const selection = { type: "selection", documentId: "test", pageIndex: 2, from, to };
    mocks.selection.mockImplementationOnce(() => { throw new Error("Проверьте координаты."); });
    port.emit("message", { data: { id: 3, command: { ...selection, from: null } } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 3, result: { ok: false, error: "Проверьте координаты." } });
    mocks.selection.mockReturnValueOnce(null);
    port.emit("message", { data: { id: 4, command: selection } });
    expect(mocks.selection).toHaveBeenLastCalledWith("test", 2, from, to);
    expect(port.postMessage).toHaveBeenLastCalledWith({ id: 4, result: { ok: true, value: null } });
  });

  it("keeps the file identity outside renderer data", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    Object.defineProperty(process, "parentPort", { value: port, configurable: true });
    process.argv = ["node", "worker", "pdfium.dll"];
    await import("../../electron/pdf/worker");
    const identity = { size: 12n, dev: 1n, ino: 2n, mtimeNs: 4n, ctimeNs: 3n };
    mocks.identity.mockReturnValueOnce(identity);
    mocks.open.mockReturnValueOnce({ id: "doc" });
    port.emit("message", { data: { id: 1, command: { type: "open", path: "test.pdf" } } });
    expect(port.postMessage).toHaveBeenLastCalledWith({
      id: 1, result: { ok: true, value: { id: "doc" } }, identity,
    });
  });

  it("exits instead of serving a revision the client never received", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
    Object.defineProperty(process, "parentPort", { value: port, configurable: true });
    process.argv = ["node", "worker", "pdfium.dll"];
    await import("../../electron/pdf/worker");
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    try {
      mocks.saveEdit.mockReturnValueOnce({ id: "new" });
      port.postMessage.mockImplementationOnce(() => { throw new Error("Cannot clone"); });
      port.emit("message", { data: { id: 3, command: { type: "save", edit: {}, path: "copy.pdf" } } });
      expect(exit).toHaveBeenCalledWith(1);
      expect(port.postMessage).toHaveBeenCalledOnce();
    } finally {
      exit.mockRestore();
    }
  });

  it("requires a parent port and a library path", async () => {
    Object.defineProperty(process, "parentPort", { value: undefined, configurable: true });
    await expect(import("../../electron/pdf/worker")).rejects.toThrow("Не заданы параметры");
  });
});
