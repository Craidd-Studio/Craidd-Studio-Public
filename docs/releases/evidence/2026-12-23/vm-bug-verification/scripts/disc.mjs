import { check, sleep } from "./flib.mjs"; import {mkdir,symlink} from "node:fs/promises"; import {join} from "node:path";
await check("disc-"+process.env.TAG,"discovery of lldb-dap-21 and of netcoredbg outside PATH",async t=>{
 await mkdir(join(t.app.home,".local/opt/netcoredbg"),{recursive:true}); await symlink(process.env.NETCOREDBG,join(t.app.home,".local/opt/netcoredbg/netcoredbg"));
 for(const l of ["rust","csharp"]) t.note(l,{missing:(await t.app.invoke("ensure_project_toolchain",{language:l})).debuggerMissing,after:JSON.stringify(await t.app.invoke("scan_toolchain",{language:l})).includes("debugger\",\"path")});
 return "RECORDED";
},{env:{PATH:process.env.CLEANPATH,CARGO_HOME:"/nonexistent"}});
