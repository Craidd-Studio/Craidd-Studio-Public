import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the UI harness stops a tauri-driver that never becomes ready", async t => {
  const dir = await mkdtemp(join(tmpdir(), "craidd-driver-"));
  t.after(() => rm(dir, { recursive: true }));
  const driver = join(dir, "tauri-driver"), pidFile = join(dir, "pid");
  await writeFile(driver, `#!/bin/sh\necho $$ > '${pidFile}'\necho starting\nexec sleep 60\n`, { mode: 0o755 });
  process.env.TAURI_DRIVER = driver;
  process.env.CRAIDD_UI_APP = "/bin/true";
  const { launch, processIdentity } = await import("./ui/lib/harness.mjs");
  await assert.rejects(launch("driver-startup", { driverTimeout: 1000 }), /tauri-driver did not start/);
  const pid = Number(await readFile(pidFile, "utf8"));
  for (let i = 0; i < 50 && await processIdentity(pid).catch(() => null); i++) await new Promise(done => setTimeout(done, 20));
  await assert.rejects(processIdentity(pid), /ENOENT/, "the driver has exited");
});
