import { check, openLab, sleep } from "./flib.mjs"; import {execFileSync} from "node:child_process";
await check("cls-"+process.env.TAG,"X11 window class",async t=>{ await openLab(t.app,"rust-debug-smoke"); await sleep(1000); t.note("WM_CLASS",{c:execFileSync("python3",[process.env.CLS]).toString().trim()}); return "RECORDED"; });
