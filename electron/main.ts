import { pdfiumPath } from "./native.js";
import { logFailure } from "./diagnostics.js";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme } from "electron";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PdfClient } from "./pdf/client.js";
import { prepareChange } from "./selection.js";
import { isTextEdit, isEditRequest, type Point, type SessionInfo, type PageFrame, type Result } from "../shared/contracts.js";

let window: BrowserWindow | null = null;
let pdf: PdfClient;
let isBusy = false;
let hasDraft = false;
let activeDocument: SessionInfo | null = null;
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

function confirmDiscard(parent: BrowserWindow) {
  if (!activeDocument?.isDirty && !hasDraft) return true;
  return dialog.showMessageBoxSync(parent, {
    type: "warning", message: "Закрыть документ без сохранения?",
    detail: "Все несохранённые изменения будут потеряны.",
    buttons: ["Вернуться", "Закрыть без сохранения"], defaultId: 0, cancelId: 0,
  }) === 1;
}

function mutate(action: (parent: BrowserWindow, input: unknown, direction: unknown) => Promise<SessionResult>) {
  return async (event: Electron.IpcMainInvokeEvent, input: unknown, direction: unknown): Promise<SessionResult> => {
    assertTrustedSender(event);
    if (!window || isBusy) return invalid;
    isBusy = true;
    try {
      const result = await action(window, input, direction);
      if (result.ok && result.value) {
        activeDocument = result.value;
        hasDraft = false;
      }
      return result;
    } catch (error) {
      logFailure("Document operation failed", error);
      return { ok: false, error: "Не удалось выполнить действие. Проверьте выбранный файл." };
    } finally {
      isBusy = false;
    }
  };
}

async function openDocument(parent: BrowserWindow): Promise<SessionResult> {
  const selection = await dialog.showOpenDialog(parent, {
    title: "Открыть PDF", properties: ["openFile"], filters,
  });
  const path = selection.filePaths[0];
  if (selection.canceled || !path || !confirmDiscard(parent)) return cancelled;
  return pdf.request<SessionInfo>({ type: "open", path });
}

async function saveDocument(parent: BrowserWindow, input: unknown): Promise<SessionResult> {
  if (!activeDocument || activeDocument.isReadOnly) return invalid;
  const edit = isTextEdit(input) ? input : null;
  if (edit ? edit.documentId !== activeDocument.id || edit.pageIndex >= activeDocument.pageCount :
      input !== activeDocument.id) return invalid;
  const selection = await dialog.showSaveDialog(parent, {
    title: "Сохранить под новым именем",
    defaultPath: activeDocument.name.replace(/\.pdf$/i, "") + " — копия.pdf", filters,
  });
  const path = selection.filePath;
  if (selection.canceled || !path) return cancelled;
  if (extname(path).toLowerCase() !== ".pdf") return { ok: false, error: "Укажите имя с расширением .pdf." };
  return pdf.request<SessionInfo>(edit ? { type: "save", edit, path } :
    { type: "export", documentId: activeDocument.id, path });
}

async function apply(parent: BrowserWindow, input: unknown): Promise<SessionResult> {
  if (!isEditRequest(input) || !activeDocument || input.documentId !== activeDocument.id ||
    input.pageIndex >= activeDocument.pageCount || activeDocument.isReadOnly) return invalid;
  const result = await prepareChange(parent, input.change);
  if (!result.ok || !result.value) return result.ok ? cancelled : result;
  return pdf.request<SessionInfo>({ type: "apply", edit: { ...input, change: result.value } });
}

async function history(_parent: BrowserWindow, id: unknown, direction: unknown): Promise<SessionResult> {
  if (!activeDocument || id !== activeDocument.id || (direction !== "undo" && direction !== "redo")) return invalid;
  return pdf.request<SessionInfo>({ type: "history", documentId: id, direction });
}

async function previewText(event: Electron.IpcMainInvokeEvent, input: unknown) {
  assertTrustedSender(event);
  if (!activeDocument || activeDocument.isReadOnly || isBusy || !isTextEdit(input) ||
      input.documentId !== activeDocument.id || input.pageIndex >= activeDocument.pageCount) return invalid;
  return pdf.request({ type: "preview", edit: input });
}

function pageObjects(type: "text" | "images" | "notes") {
  return (event: Electron.IpcMainInvokeEvent, id: unknown, index: unknown) => {
    assertTrustedSender(event);
    if (!activeDocument || id !== activeDocument.id || typeof index !== "number" ||
        !Number.isInteger(index) || index < 0 || index >= activeDocument.pageCount) return invalid;
    return pdf.request({ type, documentId: id, pageIndex: index });
  };
}

const SIZE_BATCH = 128;

function dimensions(event: Electron.IpcMainInvokeEvent, id: unknown, start: unknown, count: unknown) {
  assertTrustedSender(event);
  if (!activeDocument || id !== activeDocument.id || typeof start !== "number" || !Number.isInteger(start) ||
      start < 0 || start >= activeDocument.pageCount || typeof count !== "number" || !Number.isInteger(count) ||
      count <= 0 || count > SIZE_BATCH) return invalid;
  return pdf.request({ type: "dimensions", documentId: id, start, count });
}

function isPoint(value: unknown): value is Point {
  if (!value || typeof value !== "object") return false;
  const { x, y } = value as Point;
  return Number.isFinite(x) && x >= 0 && x <= 1 && Number.isFinite(y) && y >= 0 && y <= 1;
}

function selection(event: Electron.IpcMainInvokeEvent, id: unknown, index: unknown, from: unknown, to: unknown) {
  assertTrustedSender(event);
  if (!activeDocument || id !== activeDocument.id || typeof index !== "number" || !Number.isInteger(index) ||
      index < 0 || index >= activeDocument.pageCount || !isPoint(from) || !isPoint(to)) return invalid;
  return pdf.request({ type: "selection", documentId: id, pageIndex: index,
    from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } });
}

const MAX_QUERY = 2048;
const MAX_OFFSET = 0x7fffffff;
function find(event: Electron.IpcMainInvokeEvent, id: unknown, index: unknown, query: unknown, start: unknown) {
  assertTrustedSender(event);
  if (!activeDocument || id !== activeDocument.id || typeof index !== "number" || !Number.isInteger(index) ||
    index < 0 || index >= activeDocument.pageCount || typeof query !== "string" ||
    !query || query.length > MAX_QUERY || query.includes("\0") || typeof start !== "number" ||
    !Number.isInteger(start) || start < 0 || start > MAX_OFFSET) return invalid;
  return pdf.request({ type: "find", documentId: id, pageIndex: index, query, start });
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
  return pdf.request<PageFrame>({ type: "render", documentId, pageIndex, width });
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
    if (window && (isBusy || !confirmDiscard(window))) event.preventDefault();
  });
  window.on("closed", () => { window = null; });
  window.loadFile(entryPath).catch((error: unknown) => {
    logFailure("Application load failed", error);
    app.quit();
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  pdf = new PdfClient(pdfiumPath(app.getAppPath(), app.isPackaged), () => {
    if (!activeDocument || !window) return;
    activeDocument = { ...activeDocument, canUndo: false, canRedo: false };
    window.webContents.send("document:interrupted", activeDocument.id);
  });
  ipcMain.handle("document:open", mutate(openDocument));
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
    if (typeof id === "string" && id === activeDocument?.id) pdf.cancelPreview(id);
  });
  ipcMain.on("document:draft", (event, id, dirty) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== entryUrl) return;
    if (id === activeDocument?.id && typeof dirty === "boolean") hasDraft = dirty;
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
app.on("will-quit", () => pdf?.stop());
