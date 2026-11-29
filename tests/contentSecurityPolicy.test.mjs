import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { app: { security } } = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));

// Monaco needs inline styles. A Tauri style nonce would disable 'unsafe-inline'
// in embedded builds only, so tauri dev would not show the fault.
test("only style-src is exempt from Tauri's CSP changes", () => {
  // Never true, and never script-src: both would remove Tauri's script protection.
  assert.deepEqual(security.dangerousDisableAssetCspModification, ["style-src"]);
});

test("the configured CSP is unchanged", () => {
  assert.equal(security.csp, "default-src 'self'; connect-src ipc: http://ipc.localhost; "
    + "img-src 'self' asset: http://asset.localhost blob: data:; font-src 'self' data:; "
    + "style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:");
});
