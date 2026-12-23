import { check, openLab, sleep } from "./flib.mjs";
await check("comment-"+process.env.TAG,"Rust comment straight after a semicolon",async t=>{ await openLab(t.app,"loop-lab"); await sleep(1500); await t.open(["src","main.rs"]); await sleep(1500);
 t.note("colours",await t.wd.execute("const c=w=>{const s=[...document.querySelectorAll('.view-line span span')].find(e=>e.textContent.includes(w));return s?getComputedStyle(s).color:null};return{glued:c('glued'),spaced:c('spaced')}")); await t.shot("comment"); return "RECORDED"; });
