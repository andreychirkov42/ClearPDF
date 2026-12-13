import { linkSync } from "node:fs";
import { toNamespacedPath } from "node:path";
import koffi from "koffi";

const GENERIC_WRITE = 0x40000000;
const CREATE_NEW = 1;
const DELETE_ON_CLOSE = 0x04000000;
const FILE_ATTRIBUTE_NORMAL = 0x80;
// CreateHardLinkW needs read, write and delete sharing while the original handle stays open.
const SHARE_FOR_LINK = 1 | 2 | 4;

function fileApi() {
  const kernel = koffi.load("kernel32.dll");
  return {
    create: kernel.func("intptr_t __stdcall CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, intptr_t)"),
    write: kernel.func("int __stdcall WriteFile(intptr_t, const void *, uint32_t, _Out_ uint32_t *, void *)"),
    flush: kernel.func("int __stdcall FlushFileBuffers(intptr_t)"),
    close: kernel.func("int __stdcall CloseHandle(intptr_t)"),
  };
}

let api: ReturnType<typeof fileApi> | undefined;

export function publishWindowsCopy(temporary: string, path: string, bytes: Buffer) {
  const file = api ??= fileApi();
  const flags = DELETE_ON_CLOSE | FILE_ATTRIBUTE_NORMAL;
  const handle = file.create(toNamespacedPath(temporary), GENERIC_WRITE, SHARE_FOR_LINK, null, CREATE_NEW, flags, 0);
  if (handle === -1 || handle === -1n) throw new Error("CreateFileW failed");
  try {
    const written = [0];
    if (!file.write(handle, bytes, bytes.length, written, null) || written[0] !== bytes.length) {
      throw new Error("WriteFile failed");
    }
    if (!file.flush(handle)) throw new Error("FlushFileBuffers failed");
    // Only the temporary name belongs to the delete-on-close handle, including on process termination.
    linkSync(temporary, path);
  } finally {
    if (!file.close(handle)) throw new Error("CloseHandle failed");
  }
}
