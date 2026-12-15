import { pdfiumPath } from "./native.js";
import { logFailure } from "./diagnostics.js";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme } from "electron";
import { basename, dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PdfClient } from "./pdf/client.js";
import { prepareChange } from "./selection.js";
import { isTextEdit, isEditRequest, type Point, type SessionInfo, type PageFrame, type Result } from "../shared/contracts.js";

let window: BrowserWindow | null = null;
interface Tab {
  pdf: PdfClient;
  document: SessionInfo;
  path: string;
  hasDraft: boolean;
}

const tabs = new Map<string, Tab>();
const MAX_TABS = 8;
let library = "";
let isBusy = false;
let shouldCloseWhenIdle = false;
const lookup = (id: unknown) => typeof id === "string" ? tabs.get(id) : undefined;
const entryPath = join(__dirname, "../../dist/index.html");
const entryUrl = pathToFileURL(entryPath).href;
const filters = [{ name: "PDF-документы", extensions: ["pdf"] }];
const cancelled = { ok: true, value: null } as const;
const invalid = { ok: false, error: "Проверьте выбранную страницу и параметры действия." } as const;
type SessionResult = Result<SessionInfo | null>;

function assertTrustedSender(event: Electron.IpcMainInvokeEvent): void {
  if (event.sender !== window?.webContents || event.senderFrame?.url !== entryUrl) {
    throw new Error("Команда отправлена из неизвестного окна.");
  }
}

function confirmDiscard(parent: BrowserWindow, selected = [...tabs.values()]) {
  const dirty = selected.filter(tab => tab.document.isDirty || tab.hasDraft);
  if (!dirty.length) return true;
  return dialog.showMessageBoxSync(parent, {
    type: "warning", message: dirty.length === 1 ? "Закрыть документ без сохранения?" : "Закрыть документы без сохранения?",
    detail: "Несохранённые изменения будут потеряны.\n" + dirty.map(tab => tab.document.name).join("\n"),
    buttons: ["Вернуться", "Закрыть без сохранения"], defaultId: 0, cancelId: 0,
  }) === 1;
}

function mutate<T>(action: (parent: BrowserWindow, input: unknown, option: unknown) => Promise<Result<T>>) {
  return async (event: Electron.IpcMainInvokeEvent, input: unknown, option: unknown): Promise<Result<T>> => {
    assertTrustedSender(event);
    if (!window || isBusy) return invalid;
    isBusy = true;
    try {
      return await action(window, input, option);
    } catch (error) {
      logFailure("Document operation failed", error);
      return { ok: false, error: "Не удалось выполнить действие. Проверьте выбранный файл." };
    } finally {
      isBusy = false;
      if (shouldCloseWhenIdle) {
        shouldCloseWhenIdle = false;
        setImmediate(() => window?.close());
      }
    }
  };
}

function update(tab: Tab, result: Result<SessionInfo>, path = tab.path): SessionResult {
  if (!result.ok) return result;
  tabs.delete(tab.document.id);
  tabs.set(result.value.id, { ...tab, document: result.value, hasDraft: false, path });
  return result;
}

function createClient() {
  const client = new PdfClient(library, () => {
    const tab = [...tabs.values()].find(item => item.pdf === client);
    if (!tab || !window) return;
    const doc = { ...tab.document, canUndo: false, canRedo: false };
    tabs.set(doc.id, { ...tab, document: doc });
    window.webContents.send("document:interrupted", doc.id);
  });
  return client;
}

async function openDocuments(parent: BrowserWindow): Promise<Result<SessionInfo[]>> {
  const selection = await dialog.showOpenDialog(parent, {
    title: "Открыть PDF", properties: ["openFile", "multiSelections"], filters,
  });
  if (selection.canceled) return { ok: true, value: [] };
  if (tabs.size + selection.filePaths.length > MAX_TABS) {
    return { ok: false, error: `Можно открыть до ${MAX_TABS} вкладок. Закройте лишние документы.` };
  }
  const pending: Tab[] = [];
  try {
    for (const path of selection.filePaths) {
      const pdf = createClient();
      const result = await pdf.request<SessionInfo>({ type: "open", path });
      if (!result.ok) {
        pdf.stop();
        return { ok: false, error: basename(path) + " — " + result.error };
      }
      pending.push({ document: result.value, pdf, path, hasDraft: false });
    }
    for (const tab of pending) tabs.set(tab.document.id, tab);
    return { ok: true, value: pending.map(tab => tab.document) };
  } finally {
    for (const tab of pending) if (!tabs.has(tab.document.id)) tab.pdf.stop();
  }
}

async function closeDocument(parent: BrowserWindow, id: unknown): Promise<Result<boolean>> {
  const tab = lookup(id);
  if (!tab) return invalid;
  if (!confirmDiscard(parent, [tab])) return { ok: true, value: false };
  tabs.delete(tab.document.id);
  tab.pdf.stop();
  return { ok: true, value: true };
}

async function saveDocument(parent: BrowserWindow, input: unknown, mode: unknown): Promise<SessionResult> {
  const edit = isTextEdit(input) ? input : null;
  const tab = lookup(edit?.documentId ?? input);
  if (!tab || tab.document.isReadOnly || (edit && edit.pageIndex >= tab.document.pageCount)) return invalid;
  if (mode !== undefined && mode !== "as" && mode !== "copy") return invalid;
  const copyOnly = mode === "copy";
  const name = tab.document.name.replace(/\.pdf$/i, "") + " — копия.pdf";
  const selection = await dialog.showSaveDialog(parent, {
    title: copyOnly ? "Сохранить копию" : "Сохранить как", defaultPath: join(dirname(tab.path), name), filters,
  });
  const path = selection.filePath;
  if (selection.canceled || !path) return cancelled;
  if (extname(path).toLowerCase() !== ".pdf") return { ok: false, error: "Укажите имя с расширением .pdf." };
  const result = await tab.pdf.request<SessionInfo>(edit ? { type: "save", edit, path, copyOnly } :
    { type: "export", documentId: tab.document.id, path, copyOnly });
  if (!copyOnly) return update(tab, result, path);
  if (!result.ok) return result;
  parent.webContents.send("document:copy-saved", basename(path));
  return cancelled;
}

async function apply(parent: BrowserWindow, input: unknown): Promise<SessionResult> {
  if (!isEditRequest(input)) return invalid;
  const tab = lookup(input.documentId);
  if (!tab || tab.document.isReadOnly || input.pageIndex >= tab.document.pageCount) return invalid;
  const result = await prepareChange(parent, input.change);
  if (!result.ok || !result.value) return result.ok ? cancelled : result;
  return update(tab, await tab.pdf.request({ type: "apply", edit: { ...input, change: result.value } }));
}

async function history(_parent: BrowserWindow, id: unknown, direction: unknown): Promise<SessionResult> {
  const tab = lookup(id);
  if (!tab || (direction !== "undo" && direction !== "redo")) return invalid;
  return update(tab, await tab.pdf.request({ type: "history", documentId: tab.document.id, direction }));
}

async function previewText(event: Electron.IpcMainInvokeEvent, input: unknown) {
  assertTrustedSender(event);
  if (isBusy || !isTextEdit(input)) return invalid;
  const tab = lookup(input.documentId);
  if (!tab || tab.document.isReadOnly || input.pageIndex >= tab.document.pageCount) return invalid;
  return tab.pdf.request({ type: "preview", edit: input });
}

function pageObjects(type: "text" | "images" | "notes") {
  return (event: Electron.IpcMainInvokeEvent, id: unknown, index: unknown) => {
    assertTrustedSender(event);
    const tab = lookup(id);
    if (!tab || typeof id !== "string" || typeof index !== "number" ||
        !Number.isInteger(index) || index < 0 || index >= tab.document.pageCount) return invalid;
    return tab.pdf.request({ type, documentId: id, pageIndex: index });
  };
}

const SIZE_BATCH = 128;

function dimensions(event: Electron.IpcMainInvokeEvent, id: unknown, start: unknown, count: unknown) {
  assertTrustedSender(event);
  const tab = lookup(id);
  if (!tab || typeof id !== "string" || typeof start !== "number" || !Number.isInteger(start) ||
      start < 0 || start >= tab.document.pageCount || typeof count !== "number" || !Number.isInteger(count) ||
      count <= 0 || count > SIZE_BATCH) return invalid;
  return tab.pdf.request({ type: "dimensions", documentId: id, start, count });
}

function isPoint(value: unknown): value is Point {
  if (!value || typeof value !== "object") return false;
  const { x, y } = value as Point;
  return Number.isFinite(x) && x >= 0 && x <= 1 && Number.isFinite(y) && y >= 0 && y <= 1;
}

function selection(event: Electron.IpcMainInvokeEvent, id: unknown, index: unknown, from: unknown, to: unknown) {
  assertTrustedSender(event);
  const tab = lookup(id);
  if (!tab || typeof id !== "string" || typeof index !== "number" || !Number.isInteger(index) ||
      index < 0 || index >= tab.document.pageCount || !isPoint(from) || !isPoint(to)) return invalid;
  return tab.pdf.request({ type: "selection", documentId: id, pageIndex: index,
    from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } });
}

const MAX_QUERY = 2048;
const MAX_OFFSET = 0x7fffffff;
function find(event: Electron.IpcMainInvokeEvent, id: unknown, index: unknown, query: unknown, start: unknown) {
  assertTrustedSender(event);
  const tab = lookup(id);
  if (!tab || typeof id !== "string" || typeof index !== "number" || !Number.isInteger(index) ||
    index < 0 || index >= tab.document.pageCount || typeof query !== "string" ||
    !query || query.length > MAX_QUERY || query.includes("\0") || typeof start !== "number" ||
    !Number.isInteger(start) || start < 0 || start > MAX_OFFSET) return invalid;
  return tab.pdf.request({ type: "find", documentId: id, pageIndex: index, query, start });
}

async function renderPage(
  event: Electron.IpcMainInvokeEvent,
  documentId: unknown,
  pageIndex: unknown,
  width: unknown,
): Promise<Result<PageFrame>> {
  assertTrustedSender(event);
  if (typeof documentId !== "string" || documentId.length > 64 ||
      typeof pageIndex !== "number" || !Number.isInteger(pageIndex) || pageIndex < 0 ||
      typeof width !== "number" || !Number.isInteger(width) || width < 1 || width > 4096) {
    return { ok: false, error: "Некорректные параметры страницы." };
  }
  const tab = lookup(documentId);
  if (!tab || pageIndex >= tab.document.pageCount) return invalid;
  return tab.pdf.request<PageFrame>({ type: "render", documentId, pageIndex, width });
}

const CAPTION_HEIGHT = 48;
const isWindows = process.platform === "win32";

function caption(theme: "dark" | "light") {
  return theme === "dark"
    ? { height: CAPTION_HEIGHT, color: "#141820", symbolColor: "#e5e9f1" }
    : { height: CAPTION_HEIGHT, color: "#f5f7fb", symbolColor: "#202a3b" };
}

function createWindow(): void {
  window = new BrowserWindow({
    title: "ClearPDF",
    ...(isWindows ? { titleBarStyle: "hidden", titleBarOverlay: caption("dark") } as const : {}),
    width: 1280,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: "#101319",
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: process.env.CLEARPDF_TEST_MODE !== "1",
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.once("ready-to-show", () => {
    if (process.env.CLEARPDF_TEST_MODE !== "1") window?.show();
    else if (app.isPackaged) process.stdout.write("ClearPDF ready\n");
  });
  window.on("close", event => {
    if (isBusy) {
      // Retry the user's close request after the native dialog or write completes.
      shouldCloseWhenIdle = true;
      event.preventDefault();
      return;
    }
    if (window && !confirmDiscard(window)) event.preventDefault();
  });
  window.on("closed", () => { window = null; });
  window.loadFile(entryPath).catch((error: unknown) => {
    logFailure("Application load failed", error);
    app.quit();
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  library = pdfiumPath(app.getAppPath(), app.isPackaged);
  ipcMain.handle("document:open", mutate(openDocuments));
  ipcMain.handle("document:close", mutate(closeDocument));
  ipcMain.handle("document:apply", mutate(apply));
  ipcMain.handle("document:history", mutate(history));
  ipcMain.handle("document:preview", previewText);
  ipcMain.handle("document:save", mutate(saveDocument));
  ipcMain.handle("document:export", mutate(saveDocument));
  for (const type of ["text", "images", "notes"] as const) {
    ipcMain.handle("document:" + type, pageObjects(type));
  }
  ipcMain.handle("document:selection", selection);
  ipcMain.handle("document:dimensions", dimensions);
  ipcMain.handle("document:find", find);
  ipcMain.handle("document:render", renderPage);
  ipcMain.on("document:cancel-preview", (event, id: unknown) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== entryUrl) return;
    if (typeof id === "string") lookup(id)?.pdf.cancelPreview(id);
  });
  ipcMain.on("document:draft", (event, id, dirty) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== entryUrl) return;
    const tab = lookup(id);
    if (tab && typeof dirty === "boolean") tabs.set(tab.document.id, { ...tab, hasDraft: dirty });
  });
  ipcMain.on("app:theme", (event, theme) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== entryUrl) return;
    if (theme !== "light" && theme !== "dark") return;
    nativeTheme.themeSource = theme;
    if (isWindows) window?.setTitleBarOverlay(caption(theme));
  });
  nativeTheme.themeSource = "dark";
  createWindow();
}).catch((error: unknown) => {
  logFailure("Application startup failed", error);
  if (process.env.CLEARPDF_TEST_MODE !== "1") {
    dialog.showErrorBox("ClearPDF", "Не удалось запустить приложение. Распакуйте полную сборку заново.");
  }
  app.exit(1);
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => tabs.forEach(tab => tab.pdf.stop()));
