import { contextBridge, ipcRenderer } from "electron";
import type { ClearPdfApi } from "../shared/contracts.js";

const api: ClearPdfApi = {
  draftChanged: (id, dirty) => ipcRenderer.send("document:draft", id, dirty),
  themeChanged: theme => ipcRenderer.send("app:theme", theme),
  onInterruption(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => callback(id);
    ipcRenderer.on("document:interrupted", listener);
    return () => { ipcRenderer.removeListener("document:interrupted", listener); };
  },
  dimensions: (id, start, count) => ipcRenderer.invoke("document:dimensions", id, start, count),
  selection: (id, index, from, to) => ipcRenderer.invoke("document:selection", id, index, from, to),
  apply: edit => ipcRenderer.invoke("document:apply", edit),
  history: (id, direction) => ipcRenderer.invoke("document:history", id, direction),
  saveCopy: (id, mode) => ipcRenderer.invoke("document:export", id, mode),
  notes: (id, index) => ipcRenderer.invoke("document:notes", id, index),
  find: (id, index, query, start) => ipcRenderer.invoke("document:find", id, index, query, start),
  images: (id, index) => ipcRenderer.invoke("document:images", id, index),
  textObjects: (id, index) => ipcRenderer.invoke("document:text", id, index),
  cancelPreview: id => ipcRenderer.send("document:cancel-preview", id),
  previewText: edit => ipcRenderer.invoke("document:preview", edit),
  saveEdit: (edit, mode) => ipcRenderer.invoke("document:save", edit, mode),
  openDocuments: () => ipcRenderer.invoke("document:open"),
  closeDocument: id => ipcRenderer.invoke("document:close", id),
  onCopySaved(callback) {
    const listener = (_event: Electron.IpcRendererEvent, name: string) => callback(name);
    ipcRenderer.on("document:copy-saved", listener);
    return () => { ipcRenderer.removeListener("document:copy-saved", listener); };
  },
  renderPage: (documentId, pageIndex, width) =>
    ipcRenderer.invoke("document:render", documentId, pageIndex, width),
};

contextBridge.exposeInMainWorld("clearPdf", api);
