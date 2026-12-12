import { contextBridge, ipcRenderer } from "electron";
import type { ClearPdfApi } from "../shared/contracts.js";

const api: ClearPdfApi = {
  onInterruption(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => callback(id);
    ipcRenderer.on("document:interrupted", listener);
    return () => { ipcRenderer.removeListener("document:interrupted", listener); };
  },
  apply: edit => ipcRenderer.invoke("document:apply", edit),
  history: (id, direction) => ipcRenderer.invoke("document:history", id, direction),
  saveCopy: id => ipcRenderer.invoke("document:export", id),
  notes: (id, index) => ipcRenderer.invoke("document:notes", id, index),
  find: (id, index, query, start) => ipcRenderer.invoke("document:find", id, index, query, start),
  images: (id, index) => ipcRenderer.invoke("document:images", id, index),
  textObjects: (id, index) => ipcRenderer.invoke("document:text", id, index),
  saveEdit: edit => ipcRenderer.invoke("document:save", edit),
  openDocument: () => ipcRenderer.invoke("document:open"),
  renderPage: (documentId, pageIndex, width) =>
    ipcRenderer.invoke("document:render", documentId, pageIndex, width),
};

contextBridge.exposeInMainWorld("clearPdf", api);
