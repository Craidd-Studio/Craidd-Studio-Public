import { launch, openSolution } from "./lib/harness.mjs"; import { WebDriver } from "./lib/webdriver.mjs"; import { execFileSync as run } from "node:child_process"; import { readFileSync } from "node:fs";
const [b, dir, shot] = process.argv.slice(2), { CONTROL, ENTER } = WebDriver.KEYS, sleep = ms => new Promise(r => setTimeout(r, ms));
const app = await launch(`seen-${b}`), w = app.wd;
try { await openSolution(app, `${dir}/demo.cln`, "demo"); await sleep(1000);
  await w.execute('[...document.querySelectorAll("span,div")].filter(e=>e.textContent.trim()==="main.cpp").at(-1).click()'); await sleep(2500);
  await w.execute('document.querySelector(".monaco-editor textarea").focus()'); const m = `// seen ${b} ${Date.now()}`;
  await w.keys([CONTROL, "\uE011"]); await w.keys(...m, ENTER); await sleep(500); await w.keys([CONTROL, "s"]); await sleep(2000);
  run("gnome-screenshot", ["-f", shot]); console.log(b, "on disk:", readFileSync(`${dir}/main.cpp`, "utf8").includes(m)); run("xdotool", ["key", "Return"]); await sleep(300);
} finally { app.crashed = true; await app.close(); }
