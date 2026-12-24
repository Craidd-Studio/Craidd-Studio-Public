// How the server ends: shutdown/exit, stdin closed, SIGTERM; registration refused or accepted.
import { Server, sleep, NO_ATA, write } from "./lsp-probe.mjs"; import path from "node:path";
const root = write(path.join(process.argv[2], "exit"), { "tsconfig.json": "{}", "a.ts": "export const a = 1;\n" });
await Promise.all([false, true].flatMap((acceptRegistration) => ["exit", "exit+eof", "eof", "SIGTERM"].map(async (how) => {
  const s = await new Server(root, { settings: NO_ATA, acceptRegistration }).start(); s.open(path.join(root, "a.ts")); await s.diags(path.join(root, "a.ts")); await sleep(300);
  let sd; if (how.startsWith("exit")) { sd = await s.request("shutdown", null, 3000); s.notify("exit", undefined); } if (how.includes("eof")) s.p.stdin.end(); if (how === "SIGTERM") s.p.kill("SIGTERM");
  const t = performance.now(); const e = await Promise.race([s.done, sleep(6000).then(() => "still running after 6 s")]); console.log(`accept=${acceptRegistration}`, how.padEnd(9), "shutdown", sd ? (sd.timeout ? "timeout" : JSON.stringify(sd.error ?? sd.result)) : "-", "->", JSON.stringify(e), Math.round(performance.now() - t), "ms", s.logs.filter((l) => /error/i.test(l)).slice(0, 2)); s.p.kill("SIGKILL");
})));
