import { check, openLab, sleep, ROOT, K } from "./flib.mjs"; import {appendFile,writeFile} from "node:fs/promises"; import {join} from "node:path";
await check("misc2-"+process.env.TAG,"outside edit, File Discovery, one-thread Step, Open Recent",async t=>{
 await openLab(t.app,"mt-lab"); await sleep(1500); await t.open(["C++ LDI Library","CMakeLists.txt"]);
 await t.open(["Rust MT Console","src","main.rs"]); await t.wd.command("POST","/window/rect",{width:1800,height:1000}); await sleep(1200);
 const g=await t.wd.execute("const e=[...document.querySelectorAll('.monaco-editor .line-numbers')].find(e=>e.textContent.trim()==='26');if(!e)return null;const r=e.getBoundingClientRect(),m=e.closest('.margin').getBoundingClientRect();return{x:m.x+9,y:r.y+r.height/2}"); await t.wd.pointerAt(g.x,g.y,true); await sleep(900); t.note("breakpoint",{listed:await t.has("main.rs:26")}); t.note("snapshot",{r:JSON.stringify(await t.app.invoke("get_toolchain",{language:"rust"}).catch(e=>String(e))).match(/.{0,60}lldb-dap.{0,200}/)?.[0]}); await t.pickConfig("Rust Console · Basic"); await t.debug(); const s=await t.waitPaused(/main\.rs/,40000); await sleep(1500);
 const th=await t.threads(); t.note("Rust worker paused",{s,threads:th.rows?.length,oneThread:await t.titleBtn("Experimental: Step selected thread only"),fallback:await t.has("can resume all threads")}); await t.shot("threads"); await t.dismiss(); await t.stop(); await sleep(1000);
 t.note("output kept after Stop",{tail:(await t.output()).slice(-160)});
 await t.click("File"); await sleep(300); await t.click("Open Recent…"); await sleep(1500); t.note("Open Recent",{solutionStillShown:await t.has("Multi-Thread Lab"),text:(await t.text()).slice(0,300)}); await t.shot("open-recent");
 await t.app.invoke("get_application_windows"); const n0=(await t.app.invoke("get_application_windows")).length; await t.wd.execute('document.activeElement?.blur?.()'); await t.wd.keys([K.CONTROL,"q"]).catch(()=>{}); await sleep(1500);
 let n1="window gone",dlg=null; try{ n1=(await t.app.invoke("get_application_windows")).length; dlg=(await t.wd.execute("return document.querySelector('dialog[open],[role=dialog]')?.innerText??null")); }catch{} t.note("Ctrl+Q",{n0,n1,dlg});
 return "RECORDED";
});
