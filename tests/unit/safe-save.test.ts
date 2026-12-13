import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { publishCopy } from "../../electron/pdf/save";

const directories: string[] = [];
function folder() {
  const dir = mkdtempSync(join(tmpdir(), "clearpdf-save-"));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("publishes the whole file exclusively and omits the destination from diagnostics", () => {
  const dir = folder();
  const target = join(dir, "Личная копия.pdf");
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  publishCopy(target, Buffer.from("original"));
  expect(() => publishCopy(target, Buffer.from("second"))).toThrow(/уже существует/);
  expect(readFileSync(target, "utf8")).toBe("original");
  expect(readdirSync(dir)).toEqual(["Личная копия.pdf"]);
  expect(stderr.mock.calls.join(" ")).not.toContain(target);
});

// Pause the real writer at the boundary between the completed write and publication.
const pauseWriter = `
  const fs = require("node:fs");
  const modules = require("node:module");
  modules.registerHooks({ resolve(specifier, context, next) {
    return next(context.parentURL?.includes("/electron/") && specifier.startsWith(".") ? specifier.replace(/\\.js$/, ".ts") : specifier, context);
  }});
  const link = fs.linkSync;
  fs.linkSync = (temp, target) => {
    if (process.argv[2] === "after") link(temp, target);
    fs.writeSync(1, "ready");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  };
  modules.syncBuiltinESMExports();
  require("./electron/pdf/save.ts").publishCopy(process.argv[1], Buffer.from("complete"));
`;

it.runIf(process.platform === "win32").each(["before", "after"])(
  "removes only its own temporary file on forced exit %s publishing", async timing => {
    const dir = folder();
    const target = join(dir, "copy.pdf");
    const other = ".clearpdf-other.tmp";
    writeFileSync(join(dir, other), "untouched");
    const child = spawn(process.execPath, ["-e", pauseWriter, target, timing], { windowsHide: true });
    const exit = once(child, "exit");
    try {
      await Promise.race([once(child.stdout, "data"), exit]);
      expect(child.exitCode, child.stderr.read()?.toString()).toBeNull();
      expect(readdirSync(dir).filter(name => name.endsWith(".tmp"))).toHaveLength(2);
    } finally {
      child.kill();
      await exit;
    }
    const expected = timing === "after" ? [other, "copy.pdf"] : [other];
    expect(readdirSync(dir).sort()).toEqual(expected);
    if (timing === "after") expect(readFileSync(target, "utf8")).toBe("complete");
  },
);
