// Real keys through a running IBus. Opt in with CRAIDD_TEST_IBUS=1 on an X11
// desktop with a UK keyboard, xdotool and ibus: it takes the keyboard focus.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { launch, openLab } from "./lib/harness.mjs";

const run = (program, ...args) => execFileSync(program, args, { encoding: "utf8" }).trim();
const sleep = ms => new Promise(done => setTimeout(done, ms));
const KEYS = { "£": "shift+12", "¬": "shift+49", "€": "ISO_Level3_Shift+13", "'": "48", a: "38", "\n": "Return" };

test("symbols typed through IBus arrive once and Enter is kept", { timeout: 90000, skip: process.env.CRAIDD_TEST_IBUS !== "1" }, async t => {
  // The scratch HOME hides the user's IBus, so hand its address over.
  const app = await launch("terminal-ibus", { environment: { SHELL: "/bin/sh", GTK_IM_MODULE: "ibus", IBUS_ADDRESS: run("ibus", "address") } });
  t.after(() => app.close());
  const w = app.wd;
  await openLab(app, "mt-lab");
  await w.execute('[...document.querySelectorAll("button")].find(b=>b.innerText==="Terminal").click()');
  const screen = () => w.execute('return document.querySelector(".xterm-rows")?.innerText.replaceAll("\\u00a0"," ") ?? ""');
  const ready = () => app.waitFor("prompt", async () => ({ done: /[$#]\s*$/.test(await screen()) }), 8000);
  await ready();
  await w.execute(`window.stray=0;let started=false;document.addEventListener("compositionstart",()=>{started=true},true);
    document.addEventListener("compositionend",()=>{if(!started)window.stray++;started=false},true);
    document.querySelector(".xterm textarea").focus()`);
  const id = run("xdotool", "search", "--onlyvisible", "--class", "craidd-studio").split("\n").at(-1);
  run("xdotool", "windowactivate", "--sync", id);
  assert.equal(run("xdotool", "getactivewindow"), id, "Craidd has the keyboard");
  await sleep(500);
  const file = `${app.home}/typed`;
  for (const pause of [150, 0]) {
    const expected = "££¬€'a€\n€\n£a\n";
    await w.keys(...`cat > ${file}`, "\uE007");
    await sleep(300);
    for (const key of expected) { run("xdotool", "key", KEYS[key]); await sleep(pause); }
    await sleep(300);
    await w.keys(["\uE009", "d"]);
    await ready();
    assert.equal(await readFile(file, "utf8"), expected, `pause ${pause} ms`);
  }
  assert.ok(await w.execute("return window.stray") > 0, "IBus was really in use");
});
