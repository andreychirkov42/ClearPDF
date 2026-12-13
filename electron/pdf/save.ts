import { logFailure } from "../diagnostics.js";
import { publishWindowsCopy } from "./windows-copy.js";
import { randomUUID } from "node:crypto";
import { openSync, closeSync, linkSync, unlinkSync, fsyncSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import koffi from "koffi";
import type { PdfiumApi } from "./bindings.js";

const FULL_SAVE = 2;
const MAX_OUTPUT = 256 * 1024 * 1024;
const callbackType = koffi.pointer(koffi.proto("int", ["void *", "void *", "unsigned long"]));
const writerType = koffi.struct({ version: "int", writeBlock: callbackType });

export function serialize(api: PdfiumApi, handle: unknown): Buffer {
  const parts: Buffer[] = [];
  let size = 0;
  let hasFailed = false;
  const callback = koffi.register((_self: unknown, data: unknown, length: number) => {
    try {
      size += length;
      if (hasFailed || size > MAX_OUTPUT) {
        hasFailed = true;
        return 0;
      }
      parts.push(Buffer.from(koffi.decode(data, "uint8_t", length) as Uint8Array));
      return 1;
    } catch (error) {
      logFailure("PDF write callback failed", error);
      hasFailed = true;
      return 0;
    }
  }, callbackType);
  try {
    const writer = koffi.as({ version: 1, writeBlock: callback }, koffi.pointer(writerType));
    if (!api.save(handle, writer, FULL_SAVE) || hasFailed || !size) {
      throw new Error("Не удалось собрать копию PDF размером до 256 МБ.");
    }
    return Buffer.concat(parts, size);
  } finally {
    koffi.unregister(callback);
  }
}

export function publishCopy(path: string, bytes: Buffer) {
  const temporary = join(dirname(path), `.clearpdf-${randomUUID()}.tmp`);
  let hasCreatedFile = false;
  try {
    if (process.platform === "win32") return publishWindowsCopy(temporary, path, bytes);
    const fd = openSync(temporary, "wx");
    hasCreatedFile = true;
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Creating a link publishes a complete file exclusively, even if a target appeared meanwhile.
    linkSync(temporary, path);
  } catch (error) {
    logFailure("PDF copy failed", error);
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error("Файл с таким именем уже существует. Выберите новое имя копии.");
    }
    throw new Error("Не удалось записать копию. Выберите доступную папку на диске NTFS.");
  } finally {
    try {
      if (hasCreatedFile) unlinkSync(temporary);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        logFailure("PDF temporary file cleanup failed", error);
      }
    }
  }
}
