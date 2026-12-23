import { check, openLab, sleep } from "./flib.mjs";
const M=`const ls=[...document.querySelectorAll('.monaco-editor .view-line')];const sp=ls.flatMap(l=>[...l.querySelectorAll('span span')]);
const nums=[...document.querySelectorAll('.monaco-editor .line-numbers')].map(e=>({n:+e.textContent,top:Math.round(e.getBoundingClientRect().top)})).filter(x=>x.n).sort((a,b)=>a.n-b.n);
const gaps=[];for(let i=1;i<nums.length;i++)if(nums[i].n!==nums[i-1].n+1)gaps.push(nums[i].n);
return {lines:ls.length,zeroHeight:ls.filter(l=>l.getBoundingClientRect().height<2).length,tops:new Set(ls.map(l=>Math.round(l.getBoundingClientRect().top))).size,colours:new Set(sp.map(s=>getComputedStyle(s).color)).size,numbers:nums.length,numberTops:new Set(nums.map(x=>x.top)).size,gaps,violations:window.__csp??null}`;
await check("editor-"+process.env.TAG,"embedded editor rendering",async t=>{
 await openLab(t.app,"mt-lab"); await sleep(1500);
 await t.wd.execute("window.__csp={};document.addEventListener('securitypolicyviolation',e=>{window.__csp[e.effectiveDirective]=(window.__csp[e.effectiveDirective]||0)+1})");
 let ok=true;
 for(const [p,f,name] of [["Rust MT Console","src/main.rs","rust"],["C# MT Console","Program.cs","cs"],["C++ MT Console","main.cpp","cpp"]]){
  await t.open([p,...f.split("/")]).catch(e=>t.note("open failed",{f,e:String(e)})); await sleep(1200);
  const m=await t.wd.execute(M); t.note(name,m); await t.shot(name);
  ok&&=m.lines>5&&m.zeroHeight===0&&m.colours>=4&&m.tops===m.lines&&!m.gaps.length;
 }
 return ok?"PASS":"FAIL";
});
