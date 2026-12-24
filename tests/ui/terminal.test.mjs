import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launch, openLab, switchToLabel } from "./lib/harness.mjs";

// Distributions differ in /etc/bash.bashrc: Debian's always replaces the prompt
// with one that holds the full path, which can fill a small terminal. The
// scratch home's .bashrc runs after it, so the tests choose their own prompt.
const usePrompt = (app, ps1) => writeFile(join(app.home, ".bashrc"), `PS1=${ps1}\n`);
// Prints once it is the foreground job. A key sent earlier signals only the shell.
const SLEEP = "sh -c 'echo asleep-$((1+1)); exec sleep 60'";

test("interactive Linux terminal", { timeout: 120000 }, async t => {
  const app = await launch("terminal", {environment:{ SHELL:"/bin/bash" }});
  t.after(() => app.close());
  await usePrompt(app, "'\\W\\$ '");
  const w = app.wd;
  const first = await openLab(app,"mt-lab");
  const click = label => w.execute('return [...document.querySelectorAll("button")].find(b=>b.textContent.trim().startsWith(arguments[0]))?.click()', [label]);
  const screen = () => w.execute('return [...document.querySelectorAll(".xterm-rows")].filter(el=>el.clientWidth).map(el=>el.innerText).join("").replaceAll("\\u00a0"," ") || document.querySelector("[data-terminal-panel]")?.innerText');
  const wait = re => app.waitFor(String(re), async()=>{ const value=await screen();return {done:re.test(value),value};},8000);
  const type = s => w.keys(...s.split(""),"\uE007");
  await click("Terminal");
  await wait(/[$#]\s*$/);
  await type("echo $((123+456))");
  await wait(/579/);
  await type("stty size");
  const size = (await wait(/\d+ \d+/)).match(/\d+ \d+/)[0];
  await w.command("POST","/window/rect",{width:980,height:700});
  await new Promise(r=>setTimeout(r,500));
  await type("stty size");
  const changed = await wait(new RegExp("(?!"+size+")\\b\\d+ \\d+"));
  assert.ok(changed);
  await type(SLEEP);
  await wait(/asleep-2/);
  await w.keys(["\uE009","c"]);
  await type("echo $((700+3))");
  await wait(/703/);
  await type("git rev-parse --is-inside-work-tree");
  await wait(/true/);
  await type("vim -Nu NONE -i NONE -n");
  await wait(/^~\s*$/m); // The welcome text needs more rows than a small window has.
  await w.keys("i",..."terminalvim");
  await wait(/terminalvim/);
  await w.keys("\uE00C");
  await type(":q!");
  await wait(/[$#]\s*$/);
  assert.doesNotMatch(await screen(), /terminalvim/);
  await type("gdb -nx -q");
  await wait(/\(gdb\)/);
  await type("print 37*3");
  await wait(/= 111/);
  await type("quit");
  await wait(/[$#]\s*$/);
  await type("export LANE=alpha");
  const ownerId = await w.execute('return Number(document.querySelector("[data-session]").dataset.session)');
  await w.execute(`const s=document.querySelector('[aria-label="New terminal directory"]');s.value="root";s.dispatchEvent(new Event("change",{bubbles:true}));`);
  await click("+ New");
  await wait(/[$#]\s*$/);
  await type("echo x${LANE:-independent}");
  await wait(/xindependent/);
  await type("echo in-${PWD##*/}"); // The full path may wrap.
  await wait(/in-mt-lab/);
  await type("exit 3");
  await wait(/exited with code 3/);
  await click("bash · CSharpConsole");
  await type("echo $LANE-ready"); await wait(/alpha-ready/);
  await type("yes flood");
  await wait(/flood\s*flood/);
  const start = Date.now();
  await click("Output");
  await app.waitFor("responsive panel under flood", async () => ({done: await w.execute('return !document.querySelector(".xterm").clientWidth')}), 3000, 30);
  app.record("flood panel switch", {ms:Date.now()-start});
  await new Promise(r=>setTimeout(r,1000));
  await click("Terminal");
  await w.keys(["\uE009","c"]);
  await type("echo $LANE-done");
  await wait(/alpha-done/);
  await app.screenshot("after-interrupt");
  await w.execute('window.dispatchEvent(new CustomEvent("craidd:exit-scope",{detail:"ide"}));');
  await app.waitFor("cancel close",async()=>({done:await w.execute('const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Cancel"); b?.click();return !!b;')}));
  await switchToLabel(app,"main");
  await openLab(app,"mt-lab");
  await assert.rejects(app.invoke("set_linked_window_visible", { targetLabel:first, visible:false }), /Close running terminals/);
  await assert.rejects(app.invoke("terminal_read",{id:ownerId}),/Terminal closed/);
  await assert.rejects(app.invoke("terminal_control",{id:ownerId,control:{Input:"wrong"}}),/Terminal closed/);
  await app.invoke("terminal_close",{id:ownerId});
  await switchToLabel(app,first);
  await w.execute('document.querySelector(".xterm textarea").focus()');
  await type("echo $LANE-safe");
  await wait(/alpha-safe/);
  await type("exit 7");
  await wait(/exited with code 7/);
});

test("terminal host reaps jobs on close and survives shell crashes", {timeout:120000}, async t => {
  const {readFile} = await import("node:fs/promises");
  const {processIdentity} = await import("./lib/harness.mjs");
  const app = await launch("terminal-cleanup", {environment:{SHELL:"/bin/bash"}});
  t.after(() => app.close());
  await openLab(app, "mt-lab");
  const start = async () => (await app.invoke("terminal_open",{cwd:app.home, rows:24, cols:80}))[0];
  const send = (id, Input) => app.invoke("terminal_control",{id,control:{Input}});
  const close = id => app.invoke("terminal_close",{id});
  await assert.rejects(app.invoke("terminal_open",{cwd:app.home+"/missing", rows:24, cols:80}),/Invalid directory/);
  // Exercise the native solution transition with a real second .cln, even
  // though the File menu normally opens a different native window for it.
  const old = await start();
  const {lab} = await import("./lib/harness.mjs");
  await app.invoke("update_linked_window", {update:{
    solutionPath:lab("rust-debug-smoke"),canBuild:false,canRun:false,canDebug:false,
    status:"idle",output:"",dirtyCount:0,revision:1,rendererId:"terminal-regression"
  }});
  await assert.rejects(send(old,"x"),/Terminal closed/);
  for (let i=0; i<12; i++) {
    const id = await start();
    await send(id,"sleep 90 & echo $$ $! > jobs-"+i+"\r");
    const procs = await app.waitFor("shell and child",async()=>{
      const pids = (await readFile(app.home+"/jobs-"+i,"utf8")).trim().split(" ");
      const [shell,job] = await Promise.all(pids.map(processIdentity));
      const helper = await processIdentity(shell.parent);
      return {done:job.parent===shell.pid,value:[shell,job,helper]};
    },5000,40);
    if (i===0) {
      await send(id,"kill -KILL $$\r");
      assert.equal(await app.invoke("terminal_exit",{id}),137);
    } else await close(id);
    await app.waitFor("all owned processes reaped",async()=>{
      const remaining = await Promise.all(procs.map(p=>processIdentity(p.pid).catch(()=>null)));
      return {done:remaining.every((p,j)=>!p||p.birth!==procs[j].birth),remaining};
    },5000,50);
    await assert.rejects(send(id,"x"),/Terminal closed/);
  }
});

test("explorer terminal, Unicode, ANSI, job control and hidden panel", {timeout:90000}, async t => {
  const app = await launch("terminal-explorer",{environment:{SHELL:"/bin/bash"}});
  t.after(()=>app.close());
  await usePrompt(app, "'\\W\\$ '");
  const w=app.wd;
  await openLab(app,"mt-lab");
  const click = label => w.execute('const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim().startsWith(arguments[0])); b?.click(); return !!b', [label]);
  const wait = re => app.waitFor(String(re),async()=>{
    const value=await w.execute('return document.querySelector(".xterm-rows")?.innerText.replaceAll("\\u00a0"," ") ?? ""');
    return {done:re.test(value),value};
  },6000);
  await w.execute(`
    const row=[...document.querySelectorAll("div")].reverse().find(el=>el.textContent.trim()==="RustConsole");
    row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:90,clientY:480,button:2}));
  `);
  await app.waitFor("terminal action", async()=>({done:await click("Open in Integrated Terminal")}),3000);
  await wait(/RustConsole.*[$#]/);
  // Exercise the actual paste listener without touching the operator's clipboard.
  const paste = text => w.execute(`
    const dt=new DataTransfer(); dt.setData("text/plain",arguments[0]);
    document.querySelector(".xterm textarea").dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:dt}));
  `,[text]);
  await paste("printf '\\033[31mCymru-λ\\033[0m\\n'");
  await w.keys("\uE007");
  await wait(/Cymru-λ\s*\n/);
  assert.ok(await w.execute('return [...document.querySelectorAll(".xterm-rows span")].some(e=>e.textContent.includes("Cymru-λ") && e.className.includes("fg-1"))'));
  const styles = await w.execute(`
    const row=document.querySelector(".xterm-rows");
    const red=row.querySelector(".xterm-fg-1");
    return {font:getComputedStyle(row).fontFamily,plain:getComputedStyle(row).color,red:getComputedStyle(red).color};
  `);
  assert.match(styles.font,/monospace/);
  assert.notEqual(styles.red,styles.plain);
  await app.screenshot("ansi");
  await w.keys(...SLEEP,"\uE007");
  await wait(/asleep-2/);
  await w.keys(["\uE009","z"]);
  await wait(/Stopped/);
  await w.keys("f","g","\uE007",["\uE009","c"]);
  await wait(/[$#]\s*$/);
  await w.keys(..."export CHECK=kept","\uE007");
  await click("View");
  assert.ok(await click("Toggle Panel"));
  await app.waitFor("panel hidden",async()=>({done:await w.execute('return !document.querySelector(".xterm").clientWidth')}));
  await click("View");
  await click("Toggle Panel");
  await wait(/[$#]\s*$/);
  await w.keys(..."echo $CHECK-ok","\uE007");
  await wait(/kept-ok/);
  await app.screenshot("terminal");
});

test("terminal theme, prompt and controls preserve the shell", {timeout:60000}, async t => {
  const app = await launch("terminal-style", {environment:{SHELL:"/bin/bash", NO_COLOR:undefined, PS1:undefined}});
  t.after(()=>app.close());
  // Put back the prompt Craidd offered in the shell's starting environment.
  await usePrompt(app, "$(tr '\\0' '\\n' < /proc/$$/environ | sed -n 's/^PS1=//p')");
  const w = app.wd;
  await openLab(app,"mt-lab");
  const click = selector => w.execute("document.querySelector(arguments[0]).click()", [selector]);
  const until = (label, expression) => app.waitFor(label, async()=>({done:await w.execute("return "+expression)}),5000);
  await w.execute('Array.from(document.querySelectorAll("button")).find(b=>b.innerText==="Terminal").click()');
  await until("coloured directory", 'document.querySelector(".xterm-fg-6")?.textContent.includes("CSharpConsole")');
  const session = () => w.execute("return document.querySelector('[data-session]').dataset.session");
  const before = await session();
  await w.keys(..."echo testing","\uE007");
  await until("sample output", 'document.querySelector(".xterm-rows").innerText.includes("testing")');
  await app.screenshot("portico");
  await w.execute(`localStorage.setItem("craidd:ide-theme","classic-dark");
    window.dispatchEvent(new StorageEvent("storage",{key:"craidd:ide-theme",newValue:"classic-dark"}));`);
  await until("classic palette", 'getComputedStyle(document.querySelector(".xterm-rows")).color==="rgb(238, 238, 238)"');
  await click('[aria-label="Maximise terminal"]');
  await until("expanded", 'document.querySelector(".xterm").offsetHeight > innerHeight/2');
  await w.execute(`const size=document.querySelector('[aria-label="Terminal font size"]');
    size.value="16";size.dispatchEvent(new Event("change",{bubbles:true}));
    localStorage.setItem("craidd:ide-theme","light");
    window.dispatchEvent(new StorageEvent("storage",{key:"craidd:ide-theme",newValue:"light"}));`);
  await until("light palette and 16px", 'getComputedStyle(document.querySelector(".xterm-rows")).fontSize==="16px" && getComputedStyle(document.querySelector(".xterm-rows")).color==="rgb(37, 51, 70)"');
  await app.screenshot("light");
  await click('[aria-label="Restore terminal"]');
  await click(".term-clear");
  await until("screen cleared", '!document.querySelector(".xterm-rows").innerText.includes("testing")');
  assert.equal(await session(),before);
  await w.keys(..."echo $((37+42))","\uE007");
  await until("same shell accepts input", 'document.querySelector(".xterm-rows").innerText.includes("79")');
});
