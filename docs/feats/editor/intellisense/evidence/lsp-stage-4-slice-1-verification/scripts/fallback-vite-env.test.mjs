// What the one error in the no-server fallback says. CRAIDD_SRC as for craidd-source.test.mjs.
import { test } from "node:test";
import { start, openSolution, sleep, note, join, chip } from "./lib.mjs";

test("fallback on src/vite-env.d.ts", { timeout: 200_000 }, async (t) => {
  const { app, ed } = await start(t, "v-fallback-vite-env", { environment: { PATH: process.env.PATH.split(":").filter((d) => !/npm-global|ts7/.test(d)).join(":") } });
  await openSolution(app, join(process.env.CRAIDD_SRC, "lab.cln"), "lab");
  await ed.open("src", "vite-env.d.ts"); await sleep(8000);
  await ed.goTo("1:25");
  note("marker", await ed.hover().catch((e) => e.message.slice(0, 80)));
  note("text", await ed.text());
  note("chip", (await chip(ed)).text);
  await app.screenshot("fallback-vite-env");
});
