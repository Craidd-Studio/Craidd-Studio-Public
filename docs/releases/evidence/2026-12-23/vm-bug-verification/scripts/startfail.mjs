import { check, openLab, sleep } from "./flib.mjs"; import {writeFile,chmod} from "node:fs/promises"; import {join} from "node:path"; import {spawn} from "node:child_process";
await check("startfail-"+process.env.TAG,"adapter that dies at startup; ordinary attach refused; stale banner; wizard; Ctrl+P",async t=>{
 const nets=process.env.NETCOREDBG;
 await openLab(t.app,"mt-lab"); await sleep(6500);
 const banner=()=>t.wd.execute("return document.body.innerText.match(/Debugger not detected[^]{0,90}/)?.[0]??null");
 t.note("banner before",{b:await banner()});
 t.note("path set",{r:await t.app.invoke("set_tool_default",{language:"csharp",role:"debugger",path:nets}).then(()=>"ok",e=>String(e))});
 await sleep(8000); t.note("banner 8 s after choosing a valid path",{b:await banner(),check:await t.app.invoke("ensure_project_toolchain",{language:"csharp"}).then(c=>c.debuggerMissing,e=>String(e))}); await t.shot("banner");
 const id=n=>t.app.invoke(n);
 // Ctrl+P
 await t.open(["Rust MT Console","src","main.rs"]); const before=await t.wd.execute("return document.querySelectorAll('[role=dialog],dialog[open],input').length");
 await t.wd.keys(["\uE009","p"]); await sleep(700); t.note("Ctrl+P",{before,after:await t.wd.execute("return document.querySelectorAll('[role=dialog],dialog[open],input').length")}); await t.wd.keys("\uE00C");
 // dying adapter
 const fake=join(t.app.home,"lldb-dap"); await writeFile(fake,`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "lldb-dap version 23.1.7"; exit 0; fi\necho "dlopen() error: libfake.so: cannot open shared object file" >&2\nexit 1\n`); await chmod(fake,0o755);
 t.note("fake adapter",{r:await t.app.invoke("set_tool_default",{language:"rust",role:"debugger",path:fake}).then(()=>"ok",e=>String(e))});
 await t.pickConfig("Rust Console · Basic"); await t.debug(); await sleep(15000);
 t.note("after F5 with dying adapter",{s:await t.session(),out:(await t.output()).slice(-700)}); await t.shot("dying-adapter");
 // attach to an ordinary process
 await t.app.invoke("set_tool_default",{language:"rust",role:"debugger",path:null}).catch(()=>{});
 const p=spawn("sleep",["120"]); await sleep(300);
 const birth=Number((await (await import("node:fs/promises")).readFile(`/proc/${p.pid}/stat`,"utf8")).split(")").at(-1).trim().split(/\s+/)[19]);
 await t.click("Run"); await sleep(400); await t.click("Attach to Process…"); await sleep(2500);
 await t.wd.execute(`const i=document.querySelector('[aria-label="Search processes"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,arguments[0]);i.dispatchEvent(new Event('input',{bubbles:true}))`,[String(p.pid)]); await sleep(700);
 const row=await t.wd.execute(`const l=document.querySelector('[aria-label="Running processes"]');const r=l&&[...l.querySelectorAll('button,[role=option],li,tr')].find(e=>e.innerText.includes(arguments[0]));if(!r)return null;r.click();return r.innerText.slice(0,120)`,[String(p.pid)]); await sleep(300);
 const fired=await t.wd.execute(`const d=document.querySelector('[role=dialog]');const b=d&&[...d.querySelectorAll('button')].find(x=>/^Attach debugger$/i.test(x.innerText.trim())&&!x.disabled);if(!b)return false;b.click();return true`);
 await sleep(5000); t.note("attach ordinary",{row,fired,s:await t.session(),out:(await t.output()).slice(-400),dialog:await t.wd.execute("return document.querySelector('[role=dialog]')?.innerText.slice(-300)??null")}); await t.shot("attach-refused"); p.kill();
 return "RECORDED";
});
