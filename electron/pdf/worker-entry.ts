import { basename, resolve } from "node:path";
import { pdfiumPath } from "../native.js";

// Run before importing Koffi or opening PDFium, including on worker recovery.
const root = resolve(__dirname, "../../..");
if (basename(root) === "app.asar" && pdfiumPath(root, true) !== process.argv[2]) {
  throw new Error("Invalid PDFium path");
}
if (process.platform === "win32") {
  const { limitWorkerMemory } = require("./windows-limit.js") as typeof import("./windows-limit.js");
  limitWorkerMemory();
}
require("./worker.js");
