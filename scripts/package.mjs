import { createPackageWithOptions } from "@electron/asar";
import { flipFuses, FuseVersion, FuseV1Options as Fuse } from "@electron/fuses";
import { NtExecutable, NtExecutableResource } from "resedit";
import { archiveHash, verifyPackage } from "./verify-package.mjs";
import { nativeManifest } from "../dist-electron/electron/native.js";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import {
  access, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = await realpath(fileURLToPath(new URL("../", import.meta.url)));
const release = join(project, "release");
const destination = join(release, "ClearPDF");
const manifestPath = "resources/clearpdf.sha256";
const rendererPackages = new Set(["lucide-react", "react", "react-dom", "scheduler", "@types/react", "csstype"]);
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const lock = await readJson(join(project, "package-lock.json"));
const metadata = await readJson(join(project, "package.json"));

function isSupported(platforms, current) {
  if (!platforms) return true;
  return !platforms.includes("!" + current) &&
    (platforms.every(item => item.startsWith("!")) || platforms.includes(current));
}

async function copyPackage(appDir, path, entry) {
  if (!/^node_modules\/(?:@[\w.-]+\/)?[\w.-]+(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(path) ||
      path.split("/").some(part => part === "." || part === "..") || entry.link) {
    throw new Error("Недопустимый путь зависимости в package-lock.json.");
  }
  const source = join(project, path);
  const target = join(appDir, path);
  const installed = await readJson(join(source, "package.json"));
  if (installed.version !== entry.version) throw new Error("Обновите зависимости через npm ci — " + path);
  if (rendererPackages.has(installed.name)) {
    // Vite includes the renderer code in dist/assets. Keep its license in the release.
    await cp(join(source, "LICENSE"), join(target, "LICENSE"));
    return;
  }
  await cp(source, target, {
    recursive: true,
    filter: file => basename(file) !== "node_modules",
  });
}

async function copyResources(target) {
  const appDir = join(dirname(target), "payload");
  const runtime = join(project, "node_modules/electron/dist");
  const version = (await readFile(join(runtime, "version"), "utf8")).trim();
  if (version !== lock.packages["node_modules/electron"].version) {
    throw new Error("Установленная версия Electron не совпадает с package-lock.json.");
  }
  await cp(runtime, target, {
    recursive: true,
    filter: file => basename(file) !== "default_app.asar",
  });
  await rename(join(target, "electron.exe"), join(target, "ClearPDF.exe"));
  await mkdir(appDir, { recursive: true });
  const { name, version: appVersion, main, description } = metadata;
  const manifest = { name, productName: "ClearPDF", version: appVersion, main, description };
  await writeFile(join(appDir, "package.json"), JSON.stringify(manifest, null, 2));
  for (const folder of ["dist", "dist-electron"]) {
    await cp(join(project, folder), join(appDir, folder), { recursive: true });
  }
  for (const part of ["bin/pdfium.dll", "LICENSE", "licenses", "VERSION", "REVISION"]) {
    const path = join("vendor/pdfium", part);
    await cp(join(project, path), join(appDir, path), { recursive: true });
  }
  await cp(join(project, "node_modules/@fontsource/inter/LICENSE"), join(appDir, "licenses/Inter-OFL"));
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev || entry.devOptional) continue;
    if (!isSupported(entry.os, process.platform) || !isSupported(entry.cpu, process.arch)) continue;
    await copyPackage(appDir, path, entry);
  }
  const required = [
    main, "dist/index.html", "dist-electron/electron/pdf/worker-entry.js", "dist-electron/electron/pdf/worker.js",
    "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node",
    "node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf", "node_modules/dejavu-fonts-ttf/LICENSE",
  ];
  for (const path of required) await access(join(appDir, path));
  await writeFile(join(appDir, "native.json"), nativeManifest(appDir));
  const archive = join(target, "resources/app.asar");
  await createPackageWithOptions(appDir, archive, { unpack: "*.{node,dll}" });
  await protectExecutable(join(target, "ClearPDF.exe"), archiveHash(archive));
  await verifyPackage(target);
}

async function protectExecutable(path, value) {
  const exe = NtExecutable.from(await readFile(path), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const entry = { file: "resources\\app.asar", alg: "sha256", value };
  resources.entries.push({
    type: "INTEGRITY", id: "ELECTRONASAR", lang: 1033, codepage: 65001,
    bin: new TextEncoder().encode(JSON.stringify([entry])).buffer,
  });
  resources.outputResource(exe);
  await writeFile(path, new Uint8Array(exe.generate()));
  await flipFuses(path, {
    version: FuseVersion.V1,
    [Fuse.OnlyLoadAppFromAsar]: true,
    [Fuse.EnableEmbeddedAsarIntegrityValidation]: true,
    [Fuse.RunAsNode]: false,
    [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
    [Fuse.EnableNodeCliInspectArguments]: false,
  });
}

async function fingerprint(root) {
  const hash = createHash("sha256");
  const manifest = join(root, manifestPath);
  const paths = (await readdir(root, { recursive: true })).sort();
  for (const path of paths) {
    const file = join(root, path);
    const info = await lstat(file);
    if (info.isSymbolicLink()) throw new Error("В каталоге сборки обнаружена ссылка — " + path);
    if (file === manifest || info.isDirectory()) continue;
    hash.update(JSON.stringify([path, info.size]));
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  }
  return hash.digest("hex");
}

async function publish(stage, next) {
  const previous = join(stage, "previous");
  const existing = lstatSync(destination, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("Проверьте папку release/ClearPDF.");
    const saved = await readFile(join(destination, manifestPath), "utf8");
    if (saved !== await fingerprint(destination)) {
      throw new Error("В предыдущей сборке появились изменения. Сохраните их и перенесите папку release/ClearPDF.");
    }
    await rename(destination, previous);
  }
  try {
    await rename(next, destination);
  } catch (error) {
    if (existing) await rename(previous, destination);
    throw error;
  }
}

async function packageWindows() {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Для локальной сборки требуется Windows x64.");
  }
  await mkdir(release, { recursive: true });
  if (await realpath(release) !== release) throw new Error("Каталог release должен находиться в проекте.");
  const stage = await mkdtemp(join(release, ".clearpdf-stage-"));
  const next = join(stage, "next");
  let isPublished = false;
  try {
    await copyResources(next);
    await writeFile(join(next, manifestPath), await fingerprint(next));
    await publish(stage, next);
    isPublished = true;
  } finally {
    const previous = lstatSync(join(stage, "previous"), { throwIfNoEntry: false });
    if (previous && !isPublished) throw new Error("Предыдущая сборка сохранена в " + stage);
    if (dirname(stage) !== release || await realpath(stage) !== stage) {
      throw new Error("Проверьте расположение временной папки сборки.");
    }
    await rm(stage, { recursive: true, force: true });
  }
  process.stdout.write(join(destination, "ClearPDF.exe") + "\n");
}

await packageWindows();
