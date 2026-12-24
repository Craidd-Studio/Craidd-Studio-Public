// A window hidden just after a rename that edits open files only, against hiding just after typing.
import { test } from "node:test";
import { project, start, openSolution, switchToLabel, sleep, options, note, snapshot, differ, at, ask, tabs, clickTab, WebDriver } from "./lib.mjs";

const M = `export function area(size: number) { return size; }\n`;
const U = `import { area } from "./m";\nexport const v = area(1);\n`;

for (const how of ["rename", "CONTROL typing"]) {
  test(`hidden at once after ${how}`, { timeout: 600_000 }, async (t) => {
    const seen = [];
    for (const delay of [0, 20, 60, 150, 900]) {
      const lab = await project(t, { "src/m.ts": M, "src/u.ts": U });
      const { app, ed } = await start(t, "v2-hide");
      const A = await openSolution(app, lab.cln, "lab");
      const B = await openSolution(app, lab.cln, "lab");
      await ed.open("src", "u.ts"); await sleep(700);
      await ed.open("src", "m.ts"); await ed.waitChip(/^typescript$/); await sleep(1500);
      const hide = `setTimeout(() => window.__TAURI_INTERNALS__.invoke("set_linked_window_visible", { targetLabel: ${JSON.stringify(B)}, visible: false }).then(() => localStorage.setItem("hid", "accepted"), (e) => localStorage.setItem("hid", String(e))), ${delay});`;
      await app.wd.execute(`localStorage.removeItem("hid");`);
      if (how === "rename") {
        await ask(app, ed, at(M, "area"), "zone");
        // Hide `delay` ms after the open files have been edited, as the dialog closes.
        await app.wd.execute(`const tick = () => { if (document.querySelector("[aria-label='Rename result']")) { ${hide} } else requestAnimationFrame(tick); };
          [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent.trim() === "Rename").click(); tick();`);
      } else {
        await ed.goTo("2:1"); await app.wd.keys("x"); await app.wd.execute(hide);
      }
      await sleep(delay + 1500);
      await switchToLabel(app, A);
      const hid = await app.wd.execute(`return localStorage.getItem("hid");`);
      let gone = false;
      try { await switchToLabel(app, B); } catch { gone = true; }
      await switchToLabel(app, A);
      const out = { delay, reply: String(hid).slice(0, 60), windowGone: gone };
      if (gone) {
        await sleep(500);
        await app.invoke("set_linked_window_visible", { targetLabel: B, visible: true }); await sleep(5000);
        await switchToLabel(app, B);
        out.tabs = await tabs(app);
        await clickTab(app, "m.ts"); await sleep(800); out.m = (await ed.text()).trim();
        await clickTab(app, "u.ts"); await sleep(800); out.u = (await ed.text()).trim();
      }
      seen.push(out);
      await app.close();
    }
    note(how, seen);
  });
}
