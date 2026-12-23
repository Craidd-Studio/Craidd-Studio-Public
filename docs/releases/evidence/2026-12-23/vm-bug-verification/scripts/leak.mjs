import { check, openLab, sleep, K } from "./flib.mjs"; import {execFileSync} from "node:child_process";
const xt=(...a)=>execFileSync("python3",[process.env.XT,...a.map(String)]);
await check("leak-"+process.env.TAG,"does the key that answers a question reach the shell?",async t=>{
 const w=t.wd; await openLab(t.app,"mt-lab"); await sleep(800);
 await w.execute('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Terminal").click()'); await sleep(2500);
 const screen=()=>w.execute('return [...document.querySelectorAll(".xterm-rows")].filter(e=>e.clientWidth).map(e=>e.innerText).join("").replaceAll("\\u00a0"," ").trimEnd()');
 const ask=async()=>{await w.execute('document.querySelector(".term-tab.selected .term-close").click()');await sleep(500);return w.execute('return !!document.querySelector("dialog.confirm-action[open]")')};
 const real=process.env.REAL==="1"; const press=async(name,code)=>real?xt("keys",name):w.keys(code);
 await w.keys(..."cat -v",K.ENTER); await sleep(500); const out={};
 for(const [name,code] of [["Escape",K.ESCAPE],["Return",K.ENTER]]){
  const before=await screen(); const asked=await ask(); await press(name,code); await sleep(700);
  const open=await w.execute('return !!document.querySelector("dialog.confirm-action[open]")'); await w.keys("z",K.ENTER); await sleep(500);
  out[name]={asked,closed:!open,before:before.split("\n").slice(-2),after:(await screen()).split("\n").slice(-5)}; }
 t.note("result real="+real,out); await t.shot("leak"); return /\^\[z/.test(JSON.stringify(out.Escape.after))?"FAIL":"PASS";
},{env:{SHELL:"/bin/bash",GTK_IM_MODULE:"gtk-im-context-simple"}});
