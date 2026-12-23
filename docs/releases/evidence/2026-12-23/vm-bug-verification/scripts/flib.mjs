// Ubuntu lane feature-check helpers, built on the repo's own UI harness. Test-only; not part of Craidd.
import { launch, openLab, openSolution, switchToLabel, ROOT } from "../lib/harness.mjs";
import { WebDriver } from "../lib/webdriver.mjs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
export { launch, openLab, openSolution, switchToLabel, ROOT, WebDriver };
export const K = WebDriver.KEYS;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RESULTS = new URL("./results/", import.meta.url).pathname;

/** One check: steps with notes and screenshots, written to results/<id>.json even if it throws. */
export async function check(id, title, body, { env = {}, scenario } = {}) {
  await mkdir(RESULTS, { recursive: true });
  const rec = { id, title, started: new Date().toISOString(), steps: [], verdict: "INCONCLUSIVE", error: null };
  let app;
  const note = (step, data = {}) => { rec.steps.push({ step, ...data }); console.log(`[${id}] ${step}`, Object.keys(data).length ? JSON.stringify(data).slice(0, 400) : ""); };
  try {
    app = await launch(scenario ?? `feat-${id}`, { environment: env });
    rec.evidence = app.dir;
    const t = tools(app, note);
    rec.verdict = (await body(t)) ?? rec.verdict;
  } catch (error) {
    rec.error = String(error?.stack ?? error).slice(0, 2000);
    if (rec.verdict === "INCONCLUSIVE") rec.verdict = "ERROR";
    if (app) await app.screenshot("error-state").catch(() => {});
  } finally {
    if (app) await app.close().catch(() => {});
    rec.finished = new Date().toISOString();
    await writeFile(join(RESULTS, `${id}.json`), JSON.stringify(rec, null, 1));
    console.log(`[${id}] VERDICT ${rec.verdict}${rec.error ? " ERROR " + rec.error.split("\n")[0] : ""}`);
  }
  return rec;
}

export function tools(app, note) {
  const wd = app.wd;
  const t = {
    app, wd, note,
    shot: async (name) => { const f = await app.screenshot(name); note(`screenshot ${name}`); return f; },
    text: () => wd.execute("return document.body.innerText;"),
    has: async (s) => (await t.text()).includes(s),
    /** Click the first visible element whose own first text line equals `label` (or title/aria-label starts with it). */
    click: async (label, { after = null, exact = true } = {}) => {
      const ok = await wd.execute(`
        const [label, exact, afterSel] = arguments;
        const vis = (e) => e.offsetParent !== null || e.getClientRects().length;
        const first = (e) => (e.innerText || "").trim().split("\\n")[0].trim();
        const all = [...document.querySelectorAll("button,a,[role=button],[role=menuitem],[role=option],[role=treeitem],li,div,span")].filter(vis);
        const match = (e) => exact ? first(e) === label : first(e).startsWith(label);
        let cands = all.filter((e) => match(e) && ![...e.children].some((c) => match(c) && vis(c)));
        if (!cands.length) cands = [...document.querySelectorAll("[title],[aria-label]")].filter(vis).filter((e) => (e.title || "").startsWith(label) || (e.getAttribute("aria-label") || "").startsWith(label));
        if (afterSel && window.__lastClicked) cands = cands.filter((e) => window.__lastClicked.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
        const el = cands[0]; if (!el) return false;
        el.scrollIntoView({ block: "center" }); el.click(); window.__lastClicked = el; return true;`, [label, exact, after]);
      if (!ok) throw new Error(`click: nothing visible labelled "${label}"`);
      await sleep(250);
    },
    /** Open a file through Solution Explorer by clicking each segment in order (e.g. ["Rust MT Console","src","main.rs"]). */
    open: async (segments) => {
      await wd.execute("window.__lastClicked = null;");
      for (const [i, s] of segments.entries()) {
        if (i < segments.length - 1) { // folder: click (toggle) only when its next item is not already visible after it
          const open = await wd.execute(`const [label, next, useAfter]=arguments; const vis=(e)=>e.getClientRects().length>0; const first=(e)=>(e.innerText||'').trim().split('\\n')[0].trim();
            let c=[...document.querySelectorAll('button,a,[role=treeitem],li,div,span')].filter(vis).filter(e=>first(e)===label && ![...e.children].some(x=>vis(x)&&first(x)===label));
            if (useAfter && window.__lastClicked) c=c.filter(e=>window.__lastClicked.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING);
            const node=c[0]; if(!node) return null;
            const nx=[...document.querySelectorAll('button,a,[role=treeitem],li,div,span')].filter(vis).filter(e=>first(e)===next && (node.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING));
            const r=node.getBoundingClientRect(); const child=nx.find(e=>{const q=e.getBoundingClientRect(); return q.top>r.top && q.top-r.top<400 && q.left>r.left;});
            if (child) { window.__lastClicked=node; return true; } return false;`, [s, segments[i + 1], i > 0]);
          if (open === true) { note("tree node already open", { node: s }); continue; }
        }
        await t.click(s, { after: i > 0 }); await sleep(350);
      }
      await t.waitFor(`editor shows ${segments.at(-1)}`, async () => ({ done: await wd.execute(`return [...document.querySelectorAll('[role=tab],div')].some(e => (e.innerText||'').trim() === arguments[0]) && !!document.querySelector('.monaco-editor');`, [segments.at(-1)]) }), 15000);
      await sleep(500);
    },
    waitFor: (d, probe, ms = 20000, iv = 300) => app.waitFor(d, probe, ms, iv),
    /** Monaco: go to line[:col] by Ctrl+G. */
    goTo: async (pos) => {
      await wd.execute(`document.querySelector(".monaco-editor textarea").focus();`);
      await wd.keys([K.CONTROL, "g"]); await sleep(300);
      await wd.keys(...String(pos).split(""), K.ENTER); await sleep(250);
    },
    lineOf: async (relPath, marker) => {
      const lines = (await readFile(join(ROOT, relPath), "utf8")).split("\n");
      const i = lines.findIndex((l) => l.includes(marker)); if (i < 0) throw new Error(`${marker} not in ${relPath}`); return i + 1;
    },
    breakpoint: async (line) => { await t.goTo(line); await wd.keys(K.F9); await sleep(400); },
    pickConfig: async (name) => {
      // 30 Nov 2026 picker: top level "Power configurations", then "Projects" rows whose › opens a side panel of that project's configs.
      const opened = await wd.execute(`const bb=[...document.querySelectorAll('button')].find(b=>(b.title||'').startsWith('Build')); let chip=null; if(bb){ let n=bb.closest('div.relative')?.nextElementSibling; while(n && !chip){ const c=n.matches('button')?n:n.querySelector('button'); if(c && !/linked|^Build/i.test((c.getAttribute('aria-label')||'')+' '+(c.title||''))) chip=c; n=n.nextElementSibling; } } if(!chip) chip=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().top<70 && (b.innerText||'').includes('·') && !(b.innerText||'').startsWith('Viewing')); if(!chip) return null; chip.click(); return chip.innerText.trim();`);
      note("picker opened from", { opened });
      await sleep(700);
      // Rows are <button><span>name</span><span>›</span></button>; click the button whose name span matches.
      const clickRow = (label) => wd.execute(`const sp=[...document.querySelectorAll('button > span')].filter(e=>e.getClientRects().length && e.textContent.trim()===arguments[0]); const b=sp.length && sp[sp.length-1].closest('button'); if(!b) return false; b.scrollIntoView({block:'center'}); b.click(); return true;`, [label]);
      let ok = await clickRow(name);
      if (!ok) {
        const projects = await wd.execute(`const h=[...document.querySelectorAll('div')].find(e=>e.children.length===0 && e.textContent.trim().toLowerCase()==='projects'); if(!h) return []; const col=h.closest('.overflow-y-auto')||document; return [...col.querySelectorAll('button > span.truncate')].filter(s=>h.compareDocumentPosition(s)&Node.DOCUMENT_POSITION_FOLLOWING).map(s=>s.textContent.trim());`);
        for (const p of projects) {
          await wd.execute(`const sp=[...document.querySelectorAll('button > span')].filter(e=>e.getClientRects().length && e.textContent.trim()===arguments[0]); const b=sp.length && sp[sp.length-1].closest('button'); if(b) for (const ev of ['pointerover','pointerenter','mouseover','mouseenter']) b.dispatchEvent(new MouseEvent(ev,{bubbles:true}));`, [p]); await sleep(450);
          ok = await wd.execute(`const els=[...document.querySelectorAll('*')].filter(e=>e.getClientRects().length && e.children.length===0 && e.textContent.trim()===arguments[0]); const el=els[els.length-1]; if(!el) return false; (el.closest('button,[role=menuitem],[role=option]')||el).click(); return true;`, [name]);
          if (ok) { note("config found under project", { project: p }); break; }
        }
        if (!ok) { await t.shot(`picker-missing-${name.replace(/[^A-Za-z0-9]+/g, "-")}`); note("picker projects scanned", { projects }); }
      }
      await sleep(400);
      await t.dismiss();
      const sel = await t.selectedConfig(); note("config selected", { want: name, got: sel }); return sel;
    },
    /** Fire another debug configuration from the Debug button's ▾ ("Other debug configurations"); it launches at once. */
    debugVariant: async (name) => {
      const opened = await wd.execute(`const b=[...document.querySelectorAll('button')].find(e=>(e.title||'')==='Other debug configurations'); if(!b) return false; b.click(); return true;`);
      await sleep(500);
      const fired = opened && await wd.execute(`const sp=[...document.querySelectorAll('button > span')].filter(e=>e.getClientRects().length && e.textContent.trim()===arguments[0]); const b=sp.length && sp[0].closest('button'); if(!b) return false; b.click(); return true;`, [name]);
      note("debug variant", { name, opened, fired });
      if (!fired) { await t.shot(`variant-missing-${name.replace(/[^A-Za-z0-9]+/g, "-")}`); throw new Error(`debug variant not offered: ${name}`); }
    },
    selectedConfig: () => wd.execute(`const b=[...document.querySelectorAll('button')].find(b=>(b.title||'').startsWith('Debug — ')); return b ? b.title : null;`),
    dismiss: async () => { await wd.pointerAt(1700, 1040, true).catch(() => {}); await sleep(250); },
    session: () => wd.execute(`
      const label = [...document.querySelectorAll("div")].find((el) => el.textContent.trim() === "Session");
      const block = label && label.parentElement; const lines = block ? [...block.children].slice(1).map((el) => el.textContent.trim()) : [];
      return { status: lines[0] ?? null, where: lines[1] ?? null, reason: lines[2] ?? null };`),
    waitPaused: async (lineRe, ms = 240000) => t.waitFor("debugger paused", async () => { const s = await t.session(); return { done: s.status === "paused" && (!lineRe || lineRe.test(s.where ?? "")), value: s }; }, ms, 700),
    debug: async () => { await wd.execute(`document.querySelector(".monaco-editor textarea")?.focus();`); await wd.keys(K.F5); },
    stop: async () => { await wd.keys([K.SHIFT, K.F5]).catch(() => {}); await sleep(1500); },
    titleBtn: (prefix) => wd.execute(`const b=[...document.querySelectorAll('button,[role=button]')].find(e=>(e.title||e.getAttribute('aria-label')||'').startsWith(arguments[0])); return b ? {title: b.title || b.getAttribute('aria-label'), disabled: b.disabled} : null;`, [prefix]),
    clickTitle: async (prefix) => { const ok = await wd.execute(`const b=[...document.querySelectorAll('button,[role=button]')].find(e=>(e.title||e.getAttribute('aria-label')||'').startsWith(arguments[0]) && !e.disabled); if(!b) return false; b.click(); return true;`, [prefix]); if (!ok) throw new Error(`no enabled control titled ${prefix}`); await sleep(400); },
    threads: async () => {
      const opened = await wd.execute(`const b=[...document.querySelectorAll('button')].find(e=>/^(Threads, |Inspection focus )/.test(e.getAttribute('aria-label')||'')); if(!b) return null; if(!document.querySelector('[aria-label="Threads in this debugger session"]')) b.click(); return b.getAttribute('aria-label');`);
      await sleep(600);
      const rows = await wd.execute(`const d=document.querySelector('[aria-label="Threads in this debugger session"]'); return d ? [...d.querySelectorAll('[aria-label]')].map(e=>e.getAttribute('aria-label')).filter(a=>/, ID \\d+/.test(a)) : [];`);
      return { button: opened, rows };
    },
    pickThread: async (namePart) => { const ok = await wd.execute(`const d=document.querySelector('[aria-label="Threads in this debugger session"]'); const r=d && [...d.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'').includes(arguments[0])); if(!r) return false; r.click(); return true;`, [namePart]); await sleep(900); return ok; },
    output: () => wd.execute(`const tab=[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Output'); tab&&tab.click(); const p=[...document.querySelectorAll('pre.whitespace-pre-wrap')].filter(e=>e.getClientRects().length).pop(); return p? p.innerText.slice(-2500):'';`),
    readText: async (relPath) => (await readFile(join(ROOT, relPath), "utf8").catch(() => "missing")).trim(),
  };
  return t;
}
