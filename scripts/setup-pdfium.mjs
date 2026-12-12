import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const release = "8206";
const archiveUrl = "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8206/pdfium-win-x64.tgz";
const expectedHash = "6b24b1d1247e2471ef90042546ec8500bffc3d6948b03c367bc148e87dd45489";
const destination = resolve("vendor/pdfium");
const archivePath = resolve("work/pdfium-win-x64.tgz");

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Эта сборка ClearPDF рассчитана на Windows x64.");
}

await mkdir(resolve("work"), { recursive: true });
const response = await fetch(archiveUrl, { signal: AbortSignal.timeout(120_000) });
if (!response.ok) {
  throw new Error(`Загрузка PDFium завершилась с HTTP ${response.status}.`);
}
const archive = Buffer.from(await response.arrayBuffer());
const actualHash = createHash("sha256").update(archive).digest("hex");
if (actualHash !== expectedHash) {
  throw new Error("Контрольная сумма PDFium отличается от закреплённой версии.");
}
await writeFile(archivePath, archive);
await mkdir(destination, { recursive: true });
execFileSync("tar", ["-xzf", archivePath, "-C", destination], { stdio: "inherit" });
await readFile(join(destination, "bin", "pdfium.dll"));
await writeFile(join(destination, "REVISION"), `chromium/${release}\nsha256:${expectedHash}\n`);
process.stdout.write(`PDFium chromium/${release} установлен.\n`);
