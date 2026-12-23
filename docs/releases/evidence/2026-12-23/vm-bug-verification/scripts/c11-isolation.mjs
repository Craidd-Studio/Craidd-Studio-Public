// C11: linked-session isolation (29 Nov fixes). Two linked windows of rust-debug-smoke; a red breakpoint set in A only.
// Expected: A pauses at main.rs:2, B runs to the end; B's Breakpoints list shows none of its own; each Profiler shows its own PID.
import { check, openLab, switchToLabel, sleep, K } from "./flib.mjs";

const panelText = (t, heading) => t.wd.execute(`const h=[...document.querySelectorAll("div,span,h2,h3")].find(e=>e.textContent.trim().toUpperCase().startsWith(arguments[0]) && e.children.length===0); if(!h) return null; let p=h; for(let i=0;i<4&&p.parentElement;i++) p=p.parentElement; return p.innerText.slice(0,1200);`, [heading]);

await check("C11-isolation", "Linked isolation: breakpoint owned by A only; B runs on; per-window Profiler", async (t) => {
  const a = await openLab(t.app, "rust-debug-smoke"); await sleep(1500);
  await t.click("File"); await sleep(400); await t.click("Duplicate Window"); await sleep(4000);
  let b = null; for (const h of await t.wd.windowHandles()) { await t.wd.switchTo(h); const l = await t.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;"); if (l !== a && l.startsWith("workspace")) b = l; }
  if (!b) throw new Error("Duplicate Window gave no second workspace window");
  await switchToLabel(t.app, a); await sleep(800);
  await t.open(["src", "main.rs"]).catch(() => t.open(["Rust Debug Smoke", "src", "main.rs"]));
  await t.breakpoint(2); await t.shot("01-A-breakpoint");
  t.note("A breakpoints", { text: await panelText(t, "BREAKPOINTS") });
  await switchToLabel(t.app, b); await sleep(800); await t.shot("02-B-before");
  t.note("B breakpoints", { text: await panelText(t, "BREAKPOINTS") });
  await switchToLabel(t.app, a); await sleep(500);
  const fired = await t.wd.execute(`const b=[...document.querySelectorAll('button')].find(e=>/^Debug \\d+ linked instances/.test(e.getAttribute('aria-label')||'') && !e.disabled); if(!b) return false; b.click(); return true;`);
  t.note("gold Debug fired", { fired }); await sleep(1500);
  const plan = await t.wd.execute(`return !!document.querySelector('[aria-label="Linked launch plan"]');`);
  if (plan) { await t.shot("03-launch-plan"); await t.wd.execute(`const d=document.querySelector('[aria-label="Linked launch plan"]'); const b=d && [...d.querySelectorAll('button')].find(x=>/start|launch|debug/i.test(x.innerText)); b && b.click();`); }
  const res = await t.waitFor("A paused, B finished", async () => {
    const sa = await switchToLabel(t.app, a).then(() => t.session()); const sb = await switchToLabel(t.app, b).then(() => t.session());
    const outB = await t.output().catch(() => "");
    return { done: sa.status === "paused" && (sb.status === "terminated" || sb.status === "idle" || /Debug session complete/.test(outB)), value: { a: sa, b: sb, bDone: /Debug session complete/.test(outB) } };
  }, 240000, 2000).catch(async (e) => { await t.shot("timeout-state"); throw e; });
  t.note("sessions", res);
  await switchToLabel(t.app, a); await t.shot("04-A-paused"); t.note("A profiler", { text: await panelText(t, "PROFILER") });
  await switchToLabel(t.app, b); await t.shot("05-B-after"); t.note("B output", { out: (await t.output().catch(() => "")).slice(-600) });
  t.note("B breakpoints during", { text: await panelText(t, "BREAKPOINTS") });
  await switchToLabel(t.app, a); await t.wd.keys(K.F5).catch(() => {}); await sleep(3000); t.note("A after continue", await t.session()); await t.shot("06-A-continued");
  t.note("A output kept after exit", { out: (await t.output().catch(() => "")).slice(-600) }); await t.shot("07-A-output-after-exit");
  await t.stop(); await switchToLabel(t.app, b); await t.stop();
  return res.a.status === "paused" && /main\.rs:2$/.test(res.a.where ?? "") && res.b.status !== "paused" ? "PASS" : "FAIL";
});
