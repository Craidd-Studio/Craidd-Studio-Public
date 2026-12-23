import { check, openLab, sleep } from "./flib.mjs"; import {spawn} from "node:child_process";
await check("perf-"+process.env.TAG,"CPU sampling set-up area on a short window",async t=>{
 const p=spawn("python3",["-c","\nwhile True: pass"]); try{
 await openLab(t.app,"mt-lab"); await sleep(1000); await t.wd.command("POST","/window/rect",{width:1280,height:696}); await sleep(500);
 await t.click("Run"); await sleep(400); await t.click("Attach to Process…"); await sleep(2500);
 await t.wd.execute(`const i=document.querySelector('[aria-label="Search processes"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,arguments[0]);i.dispatchEvent(new Event('input',{bubbles:true}))`,[String(p.pid)]); await sleep(700);
 await t.wd.execute(`const l=document.querySelector('[aria-label="Running processes"]');[...l.querySelectorAll('button,[role=option],li,tr')].find(e=>e.innerText.includes(arguments[0]))?.click()`,[String(p.pid)]); await sleep(300);
 t.note("profile only",{ok:await t.wd.execute(`const b=[...document.querySelectorAll('[role=dialog] button')].find(x=>/^Profile only$/i.test(x.innerText.trim())&&!x.disabled);b?.click();return !!b`)}); await sleep(2500);
 await t.click("CPU sampling",{exact:false}).catch(e=>t.note("no CPU tab",{e:String(e)})); await sleep(800); await t.click("Open in Editor Panel",{exact:false}).catch(e=>t.note("no editor panel",{e:String(e)})); await sleep(1200);
 const area=()=>t.wd.execute(`const s=[...document.querySelectorAll('.perf-setup')].find(e=>e.clientHeight);if(!s)return null;const r=s.getBoundingClientRect(),b=[...s.querySelectorAll('button')].find(b=>/^Start/.test(b.innerText)),q=b?.getBoundingClientRect();return{client:s.clientHeight,scroll:s.scrollHeight,start:!!b,startVisible:q?q.top>=r.top&&q.bottom<=r.bottom:null,ih:innerHeight}`);
 t.note("before review",{a:await area()}); await t.shot("setup");
 t.note("review",{ok:await t.wd.execute(`const b=[...document.querySelectorAll('.perf-setup button')].find(b=>b.innerText.trim()==='Review capture'&&!b.disabled);b?.click();return !!b`)}); await sleep(1500); t.note("after review",{a:await area()}); await t.shot("reviewed");
 return "RECORDED";}finally{p.kill()}
});
