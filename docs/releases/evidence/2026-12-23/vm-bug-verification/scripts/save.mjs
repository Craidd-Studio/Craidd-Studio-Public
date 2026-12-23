import { check, openLab, sleep, K } from "./flib.mjs"; import {readFile} from "node:fs/promises"; import {join} from "node:path"; import {ROOT} from "./flib.mjs";
await check("save-"+process.env.TAG,"save when a directory fsync returns EINVAL",async t=>{
 const rel="workspaces/mt-lab/"+(process.env.SHIM?"RustConsole/src/main.rs":"CppConsole/main.cpp")+"", path=join(ROOT,rel);
 await openLab(t.app,"mt-lab"); await sleep(1500);
 await t.open(process.env.SHIM?["Rust MT Console","src","main.rs"]:["C++ MT Console","main.cpp"]);
 await t.wd.execute("window.__al=[];window.alert=m=>{window.__al.push(String(m))}");
 const mark="// v"+Date.now(); await t.wd.execute('document.querySelector(".monaco-editor textarea").focus()'); await sleep(300); await t.wd.keys([K.CONTROL,"\uE011"]); await t.wd.keys(...mark,K.ENTER); await sleep(600);
 t.note("typed",{first:await t.wd.execute("return [...document.querySelectorAll('.view-line')].map(e=>e.innerText.replaceAll('\\u00a0',' ')).find(x=>x.includes(arguments[0]))??null",[mark]),unsaved:(await t.app.invoke("get_application_windows")).map(w=>w.dirtyCount)});
 await t.wd.keys([K.CONTROL,"s"]); await sleep(2000);
 const alerts=await t.wd.execute("return window.__al"); const disk=(await readFile(path,"utf8")).includes(mark);
 const direct=await t.app.invoke("overwrite_file",{path:join(t.app.home,"probe.txt"),content:"x"}).then(()=>"ok",e=>String(e));
 const probe=await readFile(join(t.app.home,"probe.txt"),"utf8").catch(()=>null);
 const shown=await t.wd.execute("return document.body.innerText.match(/[^\\n]*(Save failed|Could not save)[^\\n]*/g)");
 const dirty=(await t.app.invoke("get_application_windows")).map(w=>w.dirtyCount);
 await t.shot("after-save"); t.note("result",{alerts,shown,contentOnDisk:disk,direct,probeWritten:probe==="x",dirty});
 return !disk&&!alerts.length?"INCONCLUSIVE":alerts.length||shown?.length||direct!=="ok"?"FAIL":"PASS";
},{env:process.env.SHIM?{LD_PRELOAD:process.env.SHIM}:{}});
