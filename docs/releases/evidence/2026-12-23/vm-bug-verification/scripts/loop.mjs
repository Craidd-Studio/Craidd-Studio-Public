import { check, openLab, switchToLabel, sleep } from "./flib.mjs";
await check("loop-"+process.env.TAG,"Linked Debug of two programs that never stop",async t=>{
 const a=await openLab(t.app,"loop-lab"); await sleep(1500); await t.click("File"); await sleep(400); await t.click("Duplicate Window"); await sleep(3500);
 let b=null; for(const h of await t.wd.windowHandles()){await t.wd.switchTo(h);const l=await t.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label");if(l!==a&&l.startsWith("workspace"))b=l;}
 const vis=(await t.app.invoke("get_application_windows")).map(x=>[x.windowLabel,x.visible]); t.note("duplicate",{b,vis}); await switchToLabel(t.app,a); await sleep(500);
 await t.wd.execute(`[...document.querySelectorAll('button')].find(e=>/^Debug \\d+ linked instances/.test(e.getAttribute('aria-label')||'')&&!e.disabled)?.click()`); await sleep(1500);
 await t.wd.execute(`const d=document.querySelector('[aria-label="Linked launch plan"]');d&&[...d.querySelectorAll('button')].find(x=>/start|launch|debug/i.test(x.innerText))?.click()`);
 const both=async()=>{const o={};for(const l of [a,b]){await switchToLabel(t.app,l);o[l===a?"A":"B"]=(await t.session()).status}return o};
 const t0=Date.now(); let run=null; const line=[]; let last="";
 while(Date.now()-t0<110000){const s=await both();const k=JSON.stringify(s);if(k!==last){line.push([Math.round((Date.now()-t0)/1000),s]);last=k}
  if(s.A==="running"&&s.B==="running")run??=Date.now();else if(run)break; if(run&&Date.now()-run>50000)break; if(Date.now()-t0>45000&&!run)break; await sleep(1500);}
 const r={}; for(const l of [a,b]){await switchToLabel(t.app,l);const o=await t.output();r[l===a?"A":"B"]={notStopped:(o.match(/notStopped/g)??[]).length,ticks:(o.match(/tick/g)??[]).length};}
 const held=run?Math.round((Date.now()-run)/1000):0; await t.shot("running"); t.note("result",{line,held,r});
 for(const l of [a,b]){await switchToLabel(t.app,l);await t.stop();} const kept=/tick/.test(await t.output()); t.note("after stop",{kept,s:await both()});
 return held>=50&&!r.A.notStopped&&!r.B.notStopped&&kept?"PASS":"FAIL";
});
