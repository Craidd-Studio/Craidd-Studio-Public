// Part C on a scratch folder of the vboxsf share. Args: lane folder
import { launch, openSolution } from "./lib/harness.mjs"; import { editorOf } from "./lib/editor.mjs"; import { execFileSync as x } from "node:child_process"; import { readFileSync as rd, writeFileSync as wr, readdirSync, mkdirSync, rmSync, existsSync } from "node:fs";
const L = process.argv[2], D = `${L}/share/c`, sleep = ms => new Promise(r => setTimeout(r, ms)), xd = (...a) => x("xdotool", a, { encoding: "utf8" }).trim(), shot = n => x("gnome-screenshot", ["-f", `${L}/shots/${n}.png`]);
rmSync(D, { recursive: true, force: true }); mkdirSync(D, { recursive: true });
wr(`${D}/demo.cln`, '[solution]\nname = "demo"\nversion = "1.0"\nprojects = ["demo.craidd"]\n'); wr(`${D}/demo.craidd`, '[project]\nname = "demo"\nlanguage = "typescript"\nroot = "."\n');
wr(`${D}/save.txt`, "one\n"); wr(`${D}/ext.txt`, "original\n"); wr(`${D}/bom.txt`, Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from("first\n")]));
console.log(x("findmnt", ["-no", "FSTYPE", "-T", D], { encoding: "utf8" }).trim());
const app = await launch("share-c"), w = app.wd, ed = editorOf(app); const say = (n, ok, d) => console.log(ok ? "PASS" : "FAIL", n, d ?? "");
const dirty = async () => (await app.invoke("get_application_windows")).reduce((a, b) => a + (b.dirtyCount ?? 0), 0);
try {
  await openSolution(app, `${D}/demo.cln`, "demo"); await w.execute("window.__a=[];window.alert=m=>{window.__a.push(String(m))}");
  await ed.open("save.txt"); const r = [];
  for (const n of [1, 2]) { await ed.goTo("1:1"); await w.keys(...`s${n}-`); await sleep(900); const b = await dirty(); await w.keys(["\uE009", "s"]); await sleep(1500); r.push([b, await dirty(), rd(`${D}/save.txt`, "utf8"), await w.execute("return window.__a.splice(0)")]); }
  say("C1 two saves", r.every(([b, a, , al]) => b === 1 && a === 0 && !al.length) && r[1][2] === "s2-s1-one\n", JSON.stringify(r)); shot("c1-saved");
  await ed.open("bom.txt"); await ed.goTo("1:1"); await w.keys(..."new "); await sleep(300); await w.keys(["\uE009", "s"]); await sleep(1500); const hex = rd(`${D}/bom.txt`).toString("hex");
  say("C3 byte-order mark kept", hex === "efbbbf" + Buffer.from("new first\n").toString("hex"), hex + " alerts " + JSON.stringify(await w.execute("return window.__a.splice(0)")));
  const win = xd("search", "--onlyvisible", "--class", "craidd-studio").split("\n").at(-1); const front = () => xd("windowactivate", "--sync", win);
  await ed.open("ext.txt"); front(); await sleep(600);
  const ask = async (n, text, before) => { wr(`${D}/../want`, text); const t0 = Date.now(); while (existsSync(`${D}/../want`)) await sleep(50); const changed = Date.now(); console.log(`  C2 ${n}: host wrote after ${changed - t0} ms; guest reads ${JSON.stringify(rd(`${D}/ext.txt`, "utf8"))}`); return changed; };
  const shown = async (text, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await ed.text()).includes(text)) return Date.now() - t0; await sleep(200); } return null; };
  await ask("focused", "host-one"); const a = await shown("host-one", 20000); console.log(`  C2 focused: ${a === null ? "NOT shown within 20 s" : `shown after ${a} ms`}; window focused ${await w.execute("return document.hasFocus()")}`); shot("c2-focused-20s");
  const other = xd("search", "--onlyvisible", "--class", "gnome-terminal").split("\n").at(-1); xd("windowactivate", "--sync", other); await sleep(1500); console.log("  C2 away: focused", await w.execute("return document.hasFocus()")); front(); const b = await shown("host-one", 8000); console.log(`  C2 first change after switching away and back: ${b === null ? "NOT shown in 8 s" : `shown after ${b} ms`}`);
  xd("windowactivate", "--sync", other); await sleep(800); await ask("away", "host-two"); await sleep(1500); const early = (await ed.text()).includes("host-two"); front(); const c = await shown("host-two", 8000); console.log(`  C2 changed while away: shown before return ${early}; after return ${c === null ? "NOT in 8 s" : `${c} ms`}; dialogs ${JSON.stringify(await w.execute("return [window.__a.splice(0),[...document.querySelectorAll('dialog[open],[role=dialog]')].map(e=>e.innerText.slice(0,120))]"))}; unsaved ${await dirty()}`); shot("c2-after-return");
  console.log("leftovers", JSON.stringify(readdirSync(D).filter(f => /craidd-save|~$|tmp/.test(f))));
} catch (e) { console.log("ERROR", e.stack.split("\n").slice(0, 3).join(" | ")); shot("c-error"); } finally { app.crashed = true; await app.close(); }
