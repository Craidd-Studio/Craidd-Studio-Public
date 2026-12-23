import { check, openLab, sleep, K } from "./flib.mjs"; import {spawn} from "node:child_process";
await check("term-"+process.env.TAG,"24-bit colour, Ctrl+Shift+V, middle click",async t=>{
 const w=t.wd; await openLab(t.app,"mt-lab"); await sleep(1000);
 await w.execute("window.__csp={};document.addEventListener('securitypolicyviolation',e=>{window.__csp[e.effectiveDirective]=(window.__csp[e.effectiveDirective]||0)+1});window.__pr=[];window.prompt=m=>{window.__pr.push(m);return null}");
 await w.execute('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Terminal").click()'); await sleep(2500);
 const screen=()=>w.execute('return [...document.querySelectorAll(".xterm-rows")].filter(e=>e.clientWidth).map(e=>e.innerText).join("").replaceAll("\\u00a0"," ")');
 await w.keys(..."printf '\\033[38;2;255;128;0mTRUE\\033[0m\\n'",K.ENTER); await sleep(900);
 const tc=await w.execute('const s=[...document.querySelectorAll(".xterm-rows span")].filter(e=>e.textContent.trim()==="TRUE").at(-1);return s?{style:s.getAttribute("style"),shown:getComputedStyle(s).color}:null');
 t.note("24-bit",{tc,csp:await w.execute("return window.__csp")}); await t.shot("truecolour");
 const own=spawn("python3",["-c",`import gi
gi.require_version('Gtk','3.0');gi.require_version('Gdk','3.0')
from gi.repository import Gtk,Gdk
for s,x in ((Gdk.SELECTION_CLIPBOARD,'clipTEXT'),(Gdk.SELECTION_PRIMARY,'primTEXT')): Gtk.Clipboard.get(s).set_text(x,-1)
Gtk.main()`],{stdio:"inherit"}); await sleep(1500);
 await w.keys([K.CONTROL,K.SHIFT,"v"]); await sleep(1200); t.note("Ctrl+Shift+V",{prompts:await w.execute("return window.__pr"),pasted:/clipTEXT/.test(await screen())}); await t.shot("ctrl-shift-v");
 const r=await w.execute('const r=[...document.querySelectorAll(".xterm-screen")].find(e=>e.clientWidth).getBoundingClientRect();return{x:Math.round(r.x+60),y:Math.round(r.y+20)}');
 await w.command("POST","/actions",{actions:[{type:"pointer",id:"mouse",parameters:{pointerType:"mouse"},actions:[{type:"pointerMove",duration:50,origin:"viewport",...r},{type:"pointerDown",button:1},{type:"pointerUp",button:1}]}]}); await sleep(1200);
 const s=await screen(); t.note("middle click",{prim:/primTEXT/.test(s),clip:/clipTEXT/.test(s),tail:s.trim().slice(-160)}); await t.shot("middle-click"); own.kill();
 return "RECORDED";
},{env:{SHELL:"/bin/bash"}});
