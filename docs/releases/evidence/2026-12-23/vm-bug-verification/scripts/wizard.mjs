import { check, openLab, sleep } from "./flib.mjs";
await check("wizard-"+process.env.TAG,"wizard panel by keyboard, clean-machine banners",async t=>{
 const text=()=>t.wd.execute("return document.body.innerText.match(/Tools missing[^]{0,200}/)?.[0]??null"); const orders=[];
 for(let i=0;i<5;i++){ const {switchToLabel}=await import("./flib.mjs"); await switchToLabel(t.app,"main").catch(()=>{}); await openLab(t.app,"mt-lab"); await sleep(1800); orders.push(await text()); }
 t.note("Tools missing order, 5 windows",{orders}); await t.shot("banners");
 t.note("rust server",{r:await t.wd.execute("return [...document.querySelectorAll('[title]')].map(e=>e.title).filter(x=>/language_server/.test(x)).slice(0,2)")});
 await t.wd.command("POST","/window/rect",{width:1280,height:800}); await sleep(400);
 await t.click("Project"); await sleep(400); await t.shot("project-menu"); await t.click("Add → New Blank Project…",{exact:false}); await sleep(1000);
 const d=await t.wd.execute("const e=document.querySelector('.pw-details'),r=e.getBoundingClientRect();return{focusable:e.querySelectorAll('button,a,input,[tabindex]').length,tabindex:e.getAttribute('tabindex'),scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,vw:innerWidth,vh:innerHeight}");
 const visited=[]; for(let i=0;i<30;i++){await t.wd.keys("\uE004"); visited.push(await t.wd.execute("const a=document.activeElement;return a.closest('.pw-details')?'DETAILS':(a.innerText||a.ariaLabel||a.tagName).split('\\n')[0].slice(0,24)"));}
 t.note("wizard details",{...d,reached:visited.includes("DETAILS"),visited:[...new Set(visited)]}); await t.shot("wizard");
 return "RECORDED";
},{env:process.env.CLEANPATH?{PATH:process.env.CLEANPATH,CARGO_HOME:"/nonexistent"}:{}});
