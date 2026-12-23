import { check, openLab, sleep } from "./flib.mjs";
await check("csdbg-"+process.env.TAG,"repository netcoredbg as shipped, C# session",async t=>{
 await openLab(t.app,"mt-lab"); await sleep(1500); await t.app.invoke("set_tool_default",{language:"csharp",role:"debugger",path:process.env.NETCOREDBG});
 await t.open(["C# MT Console","Program.cs"]); await t.breakpoint(21); await t.pickConfig("C# Console · Basic"); await t.debug();
 const s=await t.waitFor("end or pause",async()=>{const v=await t.session();return{done:["paused","terminated","error"].includes(v.status),value:v}},70000,700).catch(e=>String(e));
 await sleep(1500); t.note("session",{s,out:(await t.output()).slice(-900)}); await t.shot("result"); await t.stop(); return "RECORDED";
});
