import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PDFIUM = "vendor/pdfium/bin/pdfium.dll";
const MAX_LIBRARY_BYTES = 64 * 1024 * 1024;
export const nativeFiles = [PDFIUM, "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node"] as const;

export function nativeManifest(root: string) {
  return JSON.stringify(nativeFiles.map(name => {
    const file = join(root, name);
    const stat = lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size > MAX_LIBRARY_BYTES) throw new Error("Invalid native library");
    return [name, createHash("sha256").update(readFileSync(file)).digest("hex")];
  }));
}

export function pdfiumPath(appDir: string, packaged: boolean) {
  if (!packaged) return join(appDir, PDFIUM);
  const unpacked = appDir + ".unpacked";
  if (readFileSync(join(appDir, "native.json"), "utf8") !== nativeManifest(unpacked)) {
    throw new Error("Native library integrity check failed");
  }
  return join(unpacked, PDFIUM);
}
