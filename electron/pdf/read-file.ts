import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import koffi from "koffi";
import type { PdfiumApi } from "./bindings.js";

const MAX_FILE_BYTES = 256 * 1024 * 1024;
const BLOCK_SIZE = 64 * 1024;
const blockType = koffi.pointer(koffi.proto("int", ["void *", "unsigned long", "void *", "unsigned long"]));
const accessType = koffi.struct({ length: "unsigned long", read: blockType, context: "void *" });
const accessPointer = koffi.pointer(accessType);

export interface PdfSource {
  readonly size: number;
  load(api: PdfiumApi): unknown;
  check(): void;
  readAll(): Buffer;
  release(): void;
}

export function memorySource(bytes: Buffer): PdfSource {
  return {
    size: bytes.length,
    load: api => api.loadDocument(bytes, bytes.length, null),
    check() {},
    readAll: () => bytes,
    release() {},
  };
}

function blockReader(fd: number, size: number) {
  const block = Buffer.alloc(BLOCK_SIZE);
  let failed = false;
  function read(_context: unknown, offset: number, target: bigint, length: number) {
    if (failed || offset + length > size) return 0;
    try {
      let copied = 0;
      while (copied < length) {
        const chunk = Math.min(BLOCK_SIZE, length - copied);
        const count = readSync(fd, block, 0, chunk, offset + copied);
        if (!count) throw new Error("Unexpected end of PDF");
        koffi.encode(target, copied, "uint8_t", block.subarray(0, count), count);
        copied += count;
      }
      return 1;
    } catch (error) {
      failed = true;
      process.stderr.write(`PDF block read failed: ${String(error)}\n`);
      return 0;
    }
  }
  return { read, hasFailed: () => failed };
}

export function openSource(filePath: string): PdfSource {
  let descriptor: number | undefined;
  try {
    const fd = openSync(filePath, "r");
    descriptor = fd;
    const initial = fstatSync(fd);
    if (!initial.isFile() || initial.size > MAX_FILE_BYTES) {
      throw new Error("Выберите PDF размером до 256 МБ для этой версии приложения.");
    }
    const reader = blockReader(fd, initial.size);
    const callback = koffi.register(reader.read, blockType);
    const access = { length: initial.size, read: callback, context: null };
    return {
      size: initial.size,
      load: api => api.loadCustom(koffi.as(access, accessPointer), null),
      check() {
        const stats = fstatSync(fd);
        if (reader.hasFailed() || stats.mtimeMs !== initial.mtimeMs || stats.size !== initial.size) {
          throw new Error("Файл изменился или недоступен. Откройте его повторно.");
        }
      },
      readAll() {
        this.check();
        const bytes = Buffer.alloc(initial.size);
        let offset = 0;
        while (offset < bytes.length) {
          const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
          if (!count) throw new Error("Не удалось прочитать исходный документ полностью.");
          offset += count;
        }
        this.check();
        return bytes;
      },
      release() {
        koffi.unregister(callback);
        try {
          closeSync(fd);
        } catch (error) {
          process.stderr.write(`PDF source close failed: ${String(error)}\n`);
        }
      },
    };
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    if (error instanceof Error && "code" in error) {
      process.stderr.write(`PDF file read failed: ${String(error)}\n`);
      throw new Error("Не удалось прочитать файл. Проверьте, что он доступен и у вас есть права на чтение.");
    }
    throw error;
  }
}
