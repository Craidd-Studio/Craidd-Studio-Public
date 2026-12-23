// Lane check: edit and Ctrl+S in a scratch project. Args: label folder [readonly]
import { launch, openSolution } from "./lib/harness.mjs";
import { WebDriver } from "./lib/webdriver.mjs";
import { readFile, readdir } from "node:fs/promises";
const [label, dir, readonly] = process.argv.slice(2), { CONTROL, ENTER } = WebDriver.KEYS;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const app = await launch(`save-${label}`), w = app.wd;
try {
  await openSolution(app, `${dir}/demo.cln`, "demo"); await sleep(1200);
  await w.execute('[...document.querySelectorAll("span,div")].filter(e=>e.textContent.trim()==="main.cpp").at(-1).click()');
  await app.waitFor("editor", async () => ({ done: await w.execute('return !!document.querySelector(".monaco-editor .view-line")') }), 15000);
  await w.execute('window.__a=[];window.alert=m=>{window.__a.push(String(m))};document.querySelector(".monaco-editor textarea").focus()'); await sleep(400);
  const mark = `// ${label} ${Date.now()}`, dirty = async () => (await app.invoke("get_application_windows")).map(x => x.dirtyCount).reduce((a, b) => a + (b ?? 0), 0);
  const tries = [];
  for (const n of [1, 2]) {
    await w.keys([CONTROL, "\uE011"]); await w.keys(...`${mark} ${n}`, ENTER); await sleep(700);
    const before = await dirty(); await w.keys([CONTROL, "s"]); await sleep(1800);
    tries.push({ unsavedBefore: before, unsavedAfter: await dirty(), onDisk: (await readFile(`${dir}/main.cpp`, "utf8")).includes(`${mark} ${n}`), alerts: await w.execute("return window.__a.splice(0)"),
      dialog: await w.execute(`return [...document.querySelectorAll(".fixed.inset-0")].map(e=>e.innerText.replace(/\\s+/g," ").slice(0,140)).join("|")`) });
    if (readonly) break;
  }
  await app.screenshot("after-save");
  const left = (await readdir(dir)).filter(f => !["demo.cln", "demo.craidd", "main.cpp"].includes(f));
  const clean = tries.every(t => t.unsavedBefore > 0 && t.unsavedAfter === 0 && t.onDisk && !t.alerts.length);
  const refused = tries.every(t => t.unsavedAfter > 0 && !t.onDisk && t.alerts.length > 0);
  console.log(`${label}: ${clean ? "SAVES CLEANLY" : refused ? "FAILS AND SAYS SO" : tries.every(t => t.onDisk && t.alerts.length) ? "FALSE ALERT (text is on disk)" : "OTHER"} ${JSON.stringify(tries)} leftovers=${JSON.stringify(left)}`);
} finally { await app.close(); }
