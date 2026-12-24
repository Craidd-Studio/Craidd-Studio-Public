// Hand-style checks A1-A3 on the real desktop: xdotool keys and clicks, xed as the copy source.
import { launch, openLab } from "./lib/harness.mjs"; import { spawn, execFileSync as x } from "node:child_process"; import { writeFileSync, existsSync } from "node:fs"; import { join } from "node:path";
const [tag, L] = process.argv.slice(2), sleep = ms => new Promise(r => setTimeout(r, ms)), py = (...a) => x("python3", [`${L}/sel.py`, ...a], { encoding: "utf8" }).trim();
const xd = (...a) => x("xdotool", a, { encoding: "utf8" }).trim(), shot = n => x("gnome-screenshot", ["-f", `${L}/shots/${tag}-${n}.png`]);
const out = (n, ok, d = "") => console.log(ok ? "PASS" : "FAIL", n, d);
const app = await launch(`hand-${tag}`, { environment: { SHELL: "/bin/sh", PS1: "$ " } }), w = app.wd; let owner; const mk = n => join(app.home, n);
const screen = async () => (await w.execute('return document.querySelector(".xterm-rows")?.innerText ?? ""')).replaceAll("\u00a0", " ");
const count = async s => (await screen()).split(s).length - 1;
const ask = () => w.execute('return document.querySelector("dialog.confirm-action[open]")?.innerText ?? null');
const press = b => w.execute('[...document.querySelectorAll("dialog.confirm-action button")].find(e=>e.textContent===arguments[0]).click()', [b]);
let win; const front = async () => { xd("windowactivate", "--sync", win); await sleep(400); };
const typed = async (s, ms = 700) => { xd("type", "--delay", "40", "--", s); xd("key", "Return"); await sleep(ms); };
async function copyFromXed(name, text) { const f = mk(name); writeFileSync(f, text); const p = spawn("xed", ["--new-window", f], { stdio: "ignore", env: process.env }); let id = "";
  for (let i = 0; i < 40 && !id; i++) { await sleep(200); try { id = xd("search", "--onlyvisible", "--name", name).split("\n")[0]; } catch {} }
  xd("windowactivate", "--sync", id); await sleep(700); xd("key", "ctrl+a"); await sleep(200); xd("key", "ctrl+c"); await sleep(400); console.log("  after copy in xed:", py("read")); await front(); return async () => { xd("windowactivate", "--sync", id); xd("key", "ctrl+q"); await sleep(500); await front(); }; }
async function own(c, p) { owner?.kill(); owner = spawn("python3", [`${L}/sel.py`, "own", c, p]); await new Promise(r => owner.stdout.once("data", r)); await sleep(200); }
try {
  await openLab(app, "mt-lab"); win = xd("search", "--onlyvisible", "--class", "craidd-studio").split("\n").at(-1); await front();
  await w.execute('[...document.querySelectorAll("button")].find(b=>b.innerText==="Terminal").click()'); await sleep(2500);
  await typed(`cd '${app.home}'; clear`);
  // A1
  let done = await copyFromXed("one.txt", "touch A1_one"); xd("key", "ctrl+shift+v"); await sleep(900); let n = await count("touch A1_one"), q = await ask(); shot("a1-one"); xd("key", "Return"); await sleep(600);
  out("A1 one line", n === 1 && !q && existsSync(mk("A1_one")), `on screen ${n}x, question ${q}, ran ${existsSync(mk("A1_one"))}`); await done();
  done = await copyFromXed("two.txt", "touch A1_two\ntouch A1_three\n"); xd("key", "ctrl+shift+v"); await sleep(900); q = await ask(); shot("a1-two-question"); await press("Cancel"); await sleep(700);
  out("A1 two lines, Cancel", !!q && !await count("A1_two") && !existsSync(mk("A1_two")), JSON.stringify(q)); xd("key", "ctrl+shift+v"); await sleep(900); await press("Paste"); await sleep(700); if (!existsSync(mk("A1_three"))) { xd("key", "Return"); await sleep(500); } shot("a1-two-sent");
  out("A1 two lines, Paste", existsSync(mk("A1_two")) && existsSync(mk("A1_three"))); await done();
  // A2
  await typed("clear"); await own("CLIP1", "PRIM1"); let box = await w.execute('window.addEventListener("mousemove",e=>{window.at=[e.clientX,e.clientY]},true); const r=document.querySelector(".xterm-screen").getBoundingClientRect(); return [r.x+r.width/2,r.y+r.height/2]');
  xd("mousemove", "640", "400"); await sleep(200); xd("mousemove", "642", "402"); await sleep(300); const at = await w.execute("return window.at"); const to = [642 + box[0] - at[0], 402 + box[1] - at[1]].map(v => String(Math.round(v)));
  const mid = async () => { console.log("  before click:", py("read")); xd("mousemove", ...to); await sleep(200); xd("click", "2"); await sleep(1000); };
  await mid(); out("A2 PRIMARY once, clipboard not", await count("PRIM1") === 1 && !await count("CLIP1"), `PRIM1 ${await count("PRIM1")}x, CLIP1 ${await count("CLIP1")}x`); shot("a2-primary"); xd("key", "ctrl+u"); await sleep(200);
  await own("CLIP1", "touch A2_one\ntouch A2_two\n"); await mid(); q = await ask(); shot("a2-question"); await press("Cancel"); await sleep(600); out("A2 two lines ask, Cancel", !!q && !existsSync(mk("A2_one")), JSON.stringify(q));
  await mid(); await press("Paste"); await sleep(700); if (!existsSync(mk("A2_two"))) { xd("key", "Return"); await sleep(500); } out("A2 two lines, Paste", existsSync(mk("A2_one")) && existsSync(mk("A2_two")));
  await typed("vim -Nu NONE -i NONE -n --cmd 'set mouse=a' -c 'let @@=\"VIMREG\"' m.txt", 1800); await own("CLIP1", "PRIM1"); await mid(); shot("a2-vim"); const v = [await count("VIMREG"), await count("PRIM1"), await count("CLIP1")];
  out("A2 vim gets the click", v[0] === 1 && !v[1] && !v[2], `vim's own register ${v[0]}x, PRIM1 ${v[1]}x, CLIP1 ${v[2]}x`); xd("key", "Escape"); await typed(":q!", 700);
  // A3
  await typed("clear; printf '\\033[38;2;255;128;0mFGFGFGFGFG\\033[0m \\033[48;2;0;80;160m          BGBG\\033[0m\\n'", 900);
  const c = await w.execute('const f=t=>[...document.querySelectorAll(".xterm-rows span")].filter(s=>s.textContent.includes(t)).map(s=>getComputedStyle(s)).at(-1); return [f("FGFG")?.color,f("BGBG")?.backgroundColor]'); shot("a3-colours");
  out("A3 24-bit colours", c[0] === "rgb(255, 128, 0)" && c[1] === "rgb(0, 80, 160)", c.join(" / "));
  // A1 empty clipboard, last: the real alert blocks WebDriver
  owner?.kill(); py("empty"); await sleep(300); console.log("  emptied:", py("read")); xd("mousemove", "1270", "20"); await front(); xd("key", "ctrl+shift+v"); await sleep(1300); shot("a1-empty"); xd("key", "Return"); await sleep(400);
} catch (e) { console.log("ERROR", e.stack.split("\n").slice(0, 3).join(" | ")); shot("error"); } finally { owner?.kill(); app.crashed = true; await app.close(); }
