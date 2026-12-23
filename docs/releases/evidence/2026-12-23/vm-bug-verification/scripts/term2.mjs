import { check, openLab, sleep, K } from "./flib.mjs"; import {spawn,execFileSync} from "node:child_process";
const xt=(...a)=>execFileSync("python3",[process.env.XT,...a.map(String)]);
await check("term2-"+process.env.TAG,"real X input: selections and symbols",async t=>{
 const w=t.wd; await openLab(t.app,"mt-lab"); await sleep(800);
 await w.execute("window.__pr=[];window.prompt=m=>{window.__pr.push(m);return null}");
 await w.execute('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Terminal").click()'); await sleep(2500);
 const screen=()=>w.execute('return [...document.querySelectorAll(".xterm-rows")].filter(e=>e.clientWidth).map(e=>e.innerText).join("").replaceAll("\\u00a0"," ").trim().slice(-300)');
 if(process.env.GB) execFileSync("xmodmap",["-e","keycode 198 = sterling"]); const own=spawn("python3",["-c","import gi\ngi.require_version('Gtk','3.0');gi.require_version('Gdk','3.0')\nfrom gi.repository import Gtk,Gdk\nfor s,x in ((Gdk.SELECTION_CLIPBOARD,'clipTEXT'),(Gdk.SELECTION_PRIMARY,'primTEXT')): Gtk.Clipboard.get(s).set_text(x,-1)\nGtk.main()"],{stdio:"inherit"}); await sleep(1500);
 const p=await w.execute('const r=[...document.querySelectorAll(".xterm-screen")].find(e=>e.clientWidth).getBoundingClientRect();return{x:Math.round(screenX+r.x+80),y:Math.round(screenY+(outerHeight-innerHeight)+r.y+25),screenX,screenY,oh:outerHeight,ih:innerHeight}');
 await w.execute("window.__m=[];addEventListener('mousedown',e=>window.__m.push([e.button,e.clientX,e.clientY,e.target.className]),true);window.__k=[];addEventListener('keydown',e=>window.__k.push(e.key),true)");
 const pids=execFileSync("pgrep",["-af","ibus-engine|ibus-daemon"]).toString().split("\n").length; xt("click",p.x,p.y,1); await sleep(400);
 const want=await w.execute('const r=[...document.querySelectorAll(".xterm-screen")].find(e=>e.clientWidth).getBoundingClientRect();return[Math.round(r.x+80),Math.round(r.y+25)]'); const got=(await w.execute("return window.__m"))[0]; const X=p.x+want[0]-got[1],Y=p.y+want[1]-got[2];
 xt("click",X,Y,1); await sleep(300); xt("click",X,Y,2); await sleep(1200);
 t.note("middle click",{p,events:await w.execute("return window.__m"),screen:await screen()}); await t.shot("middle");
 xt("keys","Return"); xt("keys","Control_L+Shift_L+v"); await sleep(1000); t.note("Ctrl+Shift+V",{prompts:await w.execute("return window.__pr"),screen:await screen()});
 own.kill(); xt("keys","Return"); if(process.env.GB){ xt("keys","e","c","h","o","space","sterling","sterling","x","sterling","sterling","Return"); await sleep(1200); t.note("four pound signs",{keys:await w.execute("return window.__k.slice(-14)"),screen:await screen()}); await t.shot("pounds"); }
 return "RECORDED";
},{env:{SHELL:"/bin/bash",...(process.env.GB?{GTK_IM_MODULE:"ibus",XMODIFIERS:"@im=ibus"}:{GTK_IM_MODULE:"gtk-im-context-simple"})}});
