import { check, openLab, sleep, K } from "./flib.mjs";
await check("vim-"+process.env.TAG,"Escape on the question while Vim is in insert mode",async t=>{
 const w=t.wd; await openLab(t.app,"mt-lab"); await sleep(800); await w.execute('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Terminal").click()'); await sleep(2500);
 const mode=()=>w.execute('return /INSERT/.test([...document.querySelectorAll(".xterm-rows")].filter(e=>e.clientWidth).map(e=>e.innerText).join(""))');
 await w.keys(..."vim -Nu NONE -i NONE -n",K.ENTER); await sleep(1500); await w.keys("i"); await sleep(500); const before=await mode();
 await w.execute('document.querySelector(".term-tab.selected .term-close").click()'); await sleep(500); await w.keys(K.ESCAPE); await sleep(1500);
 t.note("insert mode",{before,after:await mode()}); return "RECORDED"; },{env:{SHELL:"/bin/bash"}});
