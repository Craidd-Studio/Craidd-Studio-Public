// The bytes a program gets for a mouse click. Run on a private desktop, once per backend:
//   tests/ui/headless-desktop.sh node --test tests/ui/terminal-mouse.test.mjs
//   GDK_BACKEND=x11 tests/ui/headless-desktop.sh node --test tests/ui/terminal-mouse.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, openLab } from "./lib/harness.mjs";

const skip = process.env.CRAIDD_HEADLESS_DESKTOP === "1" ? false : "needs tests/ui/headless-desktop.sh";
const hex = (...bytes) => Buffer.from(bytes).toString("hex");
const text = (value) => Buffer.from(value).toString("hex");
const ROW = 5;
/** Old style: ESC [ M, then button, column and row, each plus 32, in one byte. A release does not name its button. */
const old = (column) => hex(0x1b, 0x5b, 0x4d, 32, column + 32, ROW + 32, 0x1b, 0x5b, 0x4d, 35, column + 32, ROW + 32);

async function terminal(t, name) {
  const app = await launch(name, { environment: { SHELL: "/bin/sh", PS1: "$ " } });
  t.after(() => app.close());
  await copyFile(fileURLToPath(new URL("./lib/mouse_bytes.py", import.meta.url)), join(app.home, "mouse.py"));
  const w = app.wd;
  await openLab(app, "mt-lab");
  await w.execute(`[...document.querySelectorAll("button")].find(b=>b.innerText==="Terminal").click()`);
  const screen = () => w.execute('return document.querySelector(".xterm-rows")?.innerText.replaceAll("\\u00a0"," ") ?? ""');
  const wait = re => app.waitFor(String(re), async () => { const value = await screen(); return { done: re.test(value), value }; }, 8000, 50);
  await wait(/\$\s*$/);
  // The whole window, so that columns past 95 exist.
  await w.execute(`document.querySelector('[aria-label="Maximise terminal"]').click()`);
  await new Promise(done => setTimeout(done, 500));
  /** Start the program, act, and return what it was sent. */
  async function received(modes, act) {
    await w.keys(..."clear", "\uE007");
    await wait(/^\s*\$\s*$/);
    await w.keys(...`python3 ~/mouse.py ${modes}`, "\uE007");
    const columns = Number(/ready (\d+)/.exec(await wait(/ready \d+/))[1]);
    assert.ok(columns >= 125, `the terminal is wide enough: ${columns} columns`);
    const click = async column => {
      const box = await w.execute('const s=document.querySelector(".xterm-screen"),r=s.getBoundingClientRect(),h=s.querySelector(".xterm-rows").firstElementChild.getBoundingClientRect().height;return{x:r.left,y:r.top,width:r.width,height:h}');
      await w.pointerAt(box.x + (column - 0.5) * box.width / columns, box.y + (ROW - 0.5) * box.height, true);
    };
    await act(click);
    return /got (\w+)\./.exec(await wait(/got \w+\./))[1];
  }
  return { app, w, received };
}

test("old-style mouse reports (1000 without 1006) reach the program byte for byte", { timeout: 90000, skip }, async t => {
  const { app, w, received } = await terminal(t, "terminal-mouse-old");
  // From column 96 on, the column's byte is above 127: as text it would become two bytes.
  for (const column of [10, 95, 96, 120]) assert.equal(await received("1000", click => click(column)), old(column), `column ${column}`);
  assert.equal(await received("1000", async click => { await w.keys("a", "é"); await click(120); await w.keys("b", "€"); }),
    text("aé") + old(120) + text("b€"), "typing around a click keeps its order and its UTF-8");
  await app.screenshot("old-style");
});

test("newer mouse reports (1006), typing, and clicks nobody asked for are as before", { timeout: 90000, skip }, async t => {
  const { w, received } = await terminal(t, "terminal-mouse-new");
  for (const column of [10, 120]) assert.equal(await received("1000 1006", click => click(column)), text(`\x1b[<0;${column};${ROW}M\x1b[<0;${column};${ROW}m`), `column ${column}`);
  assert.equal(await received("1000 1006", () => w.keys("x", "é", "€")), text("xé€"));
  assert.equal(await received("25", click => click(20)), "nothing", "no mouse mode, no report");
});
