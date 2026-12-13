import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { nativeFiles, nativeManifest } from "../dist-electron/electron/native.js";
import { extractFile, getRawHeader, statFile } from "@electron/asar";
import { FuseState, FuseV1Options as Fuse, getCurrentFuseWire } from "@electron/fuses";
import { NtExecutable, NtExecutableResource } from "resedit";

export function archiveHash(archive) {
  return createHash("sha256").update(getRawHeader(archive).headerString).digest("hex");
}

export async function verifyPackage(folder) {
  const exe = join(folder, "ClearPDF.exe");
  const resources = join(folder, "resources");
  const archive = join(resources, "app.asar");
  const wire = await getCurrentFuseWire(exe);
  for (const option of [Fuse.OnlyLoadAppFromAsar, Fuse.EnableEmbeddedAsarIntegrityValidation]) {
    assert.equal(wire[option], FuseState.ENABLE, Fuse[option]);
  }
  for (const option of [Fuse.RunAsNode, Fuse.EnableNodeOptionsEnvironmentVariable, Fuse.EnableNodeCliInspectArguments]) {
    assert.equal(wire[option], FuseState.DISABLE, Fuse[option]);
  }
  assert.equal(existsSync(join(resources, "app")), false);
  assert.equal(extractFile(archive, "native.json").toString("utf8"), nativeManifest(archive + ".unpacked"));
  for (const path of nativeFiles) {
    assert.ok(statFile(archive, join(path)).unpacked && existsSync(join(archive + ".unpacked", path)), path);
  }
  const executable = NtExecutable.from(readFileSync(exe), { ignoreCert: true });
  const entries = NtExecutableResource.from(executable).entries.filter(entry =>
    entry.type === "INTEGRITY" && entry.id === "ELECTRONASAR");
  assert.equal(entries.length, 1);
  const metadata = JSON.parse(Buffer.from(entries[0].bin).toString("utf8"));
  assert.deepEqual(metadata, [{ file: "resources\\app.asar", alg: "sha256", value: archiveHash(archive) }]);
  for (const path of ["dist-electron/electron/main.js", "dist/index.html", "native.json",
    "dist-electron/electron/pdf/worker-entry.js", "dist-electron/electron/pdf/worker.js"]) {
    const file = statFile(archive, join(path));
    assert.ok(!file.unpacked && file.integrity?.algorithm === "SHA256", path);
  }
}
