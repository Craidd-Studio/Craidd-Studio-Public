import { check, openLab, sleep, ROOT, K } from "./flib.mjs"; import {appendFile,writeFile} from "node:fs/promises"; import {join} from "node:path";
await check("misc-"+process.env.TAG,"outside edit, File Discovery, one-thread Step, Open Recent",async t=>{
 await openLab(t.app,"mt-lab"); await sleep(1500); await t.open(["C++ LDI Library","CMakeLists.txt"]);
 const f=join(ROOT,"workspaces/mt-lab/NativeLdi/CMakeLists.txt"); const seen=()=>t.wd.execute("return window.document.body.innerText.includes('Changed on disk')||[...document.querySelectorAll('.view-line')].some(e=>e.innerText.includes('outsideEdit'))||!!document.querySelector('[title=\"Changed on disk\"]')");
 const {readFile}=await import("node:fs/promises"); await writeFile(f,"# outsideEdit\n"+await readFile(f,"utf8")); await writeFile(join(ROOT,"workspaces/mt-lab/zz-new-file.txt"),"x");
 await sleep(20000); t.note("outside edit, window kept focus 20 s",{seen:await seen(),newFileListed:await t.has("zz-new-file.txt")});
 await t.wd.execute("window.dispatchEvent(new Event('focus'))"); await sleep(2000); t.note("after a focus event",{seen:await seen(),reloaded:await t.wd.execute("return [...document.querySelectorAll('.view-line')].some(e=>e.innerText.includes('outsideEdit'))")}); await t.shot("outside");
 await t.open(["Rust MT Console","src","main.rs"]); await t.breakpoint(process.env.BP??25); await t.pickConfig("Rust Console · Basic"); await t.debug(); const s=await t.waitPaused(/main\.rs/,40000); await sleep(1500);
 const th=await t.threads(); t.note("Rust worker paused",{s,threads:th.rows?.length,oneThread:await t.titleBtn("Experimental: Step selected thread only"),fallback:await t.has("can resume all threads")}); await t.shot("threads"); await t.dismiss(); await t.stop(); await sleep(1000);
 t.note("output kept after Stop",{tail:(await t.output()).slice(-160)});
 await t.click("File"); await sleep(300); await t.click("Open Recent…"); await sleep(1500); t.note("Open Recent",{solutionStillShown:await t.has("Multi-Thread Lab"),text:(await t.text()).slice(0,300)}); await t.shot("open-recent");
 return "RECORDED";
});
