import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { nativeFiles, nativeManifest, pdfiumPath } from "../../electron/native";

it("requires both unpacked binaries to match the trusted manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "clearpdf-native-"));
  const app = join(dir, "payload");
  const unpacked = app + ".unpacked";
  try {
    mkdirSync(app);
    for (const path of nativeFiles) {
      mkdirSync(dirname(join(unpacked, path)), { recursive: true });
      writeFileSync(join(unpacked, path), "test");
    }
    writeFileSync(join(app, "native.json"), nativeManifest(unpacked));
    expect(pdfiumPath(app, false)).toBe(join(app, "vendor/pdfium/bin/pdfium.dll"));
    expect(pdfiumPath(app, true)).toBe(join(unpacked, "vendor/pdfium/bin/pdfium.dll"));
    for (const path of nativeFiles) {
      writeFileSync(join(unpacked, path), "edit");
      expect(() => pdfiumPath(app, true)).toThrow();
      writeFileSync(join(unpacked, path), "test");
    }
    writeFileSync(join(app, "native.json"), "{}");
    expect(() => pdfiumPath(app, true)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32")("sets the worker's actual Windows commit limit to 2 GiB", () => {
  const result = spawnSync(process.execPath, ["-e", `
    const k = require('koffi');
    require('./electron/pdf/windows-limit.ts').limitWorkerMemory();
    const query = k.load('kernel32.dll').func(
      'int __stdcall QueryInformationJobObject(void *, int, void *, uint32_t, void *)'
    );
    const info = Buffer.alloc(144);
    if (!query(null, 9, info, info.length, null)) throw Error('query failed');
    process.stdout.write(JSON.stringify([info.readUInt32LE(16) & 256, Number(info.readBigUInt64LE(112))]));
  `], { windowsHide: true, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([256, 2 * 1024 ** 3]);
});
