// Drive the real editor by keyboard and read what the user would see. Used by the language-server scenarios.
import { readdir, readFile } from "node:fs/promises";
import { WebDriver } from "./webdriver.mjs";

const { CONTROL, SHIFT, ENTER, ESCAPE } = WebDriver.KEYS;
export const F1 = "\uE031", F2 = "\uE032", F12 = "\uE03C", HOME = "\uE011", END = "\uE010", BACKSPACE = "\uE003";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VISIBLE = "const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };";

/** Processes under this test's own driver whose command line matches: never anyone else's. */
export async function ownProcesses(app, pattern) {
  const found = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const command = (await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " ");
    if (!pattern.test(command)) continue;
    for (let pid = Number(name), hops = 0; pid > 1 && hops < 15; hops += 1) {
      if (pid === app.driverPid) { found.push(Number(name)); break; }
      const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => null);
      if (!stat) break;
      pid = Number(stat.split(")").at(-1).trim().split(/\s+/)[1]);
    }
  }
  return found;
}
/** Resident and peak memory of one process, in MB. */
export async function memory(pid) {
  const status = await readFile(`/proc/${pid}/status`, "utf8");
  const mb = (key) => Math.round(Number(new RegExp(`${key}:\\s+(\\d+)`).exec(status)?.[1] ?? 0) / 1024);
  return { rssMb: mb("VmRSS"), peakMb: mb("VmHWM") };
}

export function editorOf(app) {
  const { wd } = app;
  const run = (script, args) => wd.execute(VISIBLE + script, args);
  const editor = {
    /** The language server's words in the status bar, and what a hover on them says. */
    chip: () => run(`const el = [...document.querySelectorAll("button[title], span[title]")].find((e) => e.closest("[class*='border-t']") && /^Root: |^Phase: |language server/im.test(e.title + e.textContent) && !e.closest(".monaco-editor") && !e.getAttribute("aria-label") && !/^Warnings|^Errors/.test(e.title));
      return el ? { text: el.textContent.trim(), title: el.title } : { text: "", title: "" };`),
    waitChip: (pattern, ms = 60_000) => app.waitFor(`chip ${pattern}`, async () => { const value = await editor.chip(); return { done: pattern.test(value.text), value }; }, ms, 100),
    /** Open a file by clicking through File Discovery, folder by folder. */
    async open(...segments) {
      await app.waitFor(`${segments.join("/")} in File Discovery`, async () => {
        const value = await run(`const parts = arguments[0];
          const head = [...document.querySelectorAll("span, div, button")].find((el) => el.childElementCount === 0 && /^file discovery$/i.test(el.textContent.trim()));
          const all = [...document.querySelectorAll("span, div")].filter((el) => el.childElementCount === 0 && shown(el) && el.getBoundingClientRect().left < head.getBoundingClientRect().left + 250 && (head.compareDocumentPosition(el) & 4) && !el.closest(".monaco-editor"));
          let from = 0, deepest = null, depth = 0;
          for (const part of parts) {
            const at = all.findIndex((el, k) => k >= from && el.textContent.trim() === part);
            if (at < 0) break;
            deepest = all[at]; from = at + 1; depth += 1;
          }
          if (!deepest) return "missing";
          deepest.scrollIntoView({ block: "center" }); deepest.click();
          return depth === parts.length ? "opened" : parts[depth - 1];`, [segments]);
        if (value !== "opened") await sleep(600); // a folder was unfolded, and lists its files a moment later
        return { done: value === "opened", value };
      }, 20_000, 50);
      await app.waitFor(`${segments.at(-1)} shown in the editor`, async () => ({ done: Boolean((await editor.uri())?.endsWith(`/${segments.join("/")}`)) }), 10_000, 50);
    },
    uri: () => run(`const e = [...document.querySelectorAll(".monaco-editor[data-uri]")].find(shown); return e ? decodeURIComponent(e.dataset.uri) : null;`),
    focus: () => run(`const e = [...document.querySelectorAll(".monaco-editor")].find(shown); (e?.querySelector("textarea.inputarea") ?? e?.querySelector(".native-edit-context") ?? e?.querySelector("textarea"))?.focus(); return document.activeElement?.className;`),
    /** `at` is line or line:column, 1-based. */
    async goTo(at) {
      await wd.keys(ESCAPE); await editor.focus();
      await wd.keys([CONTROL, "g"]); await sleep(200);
      await wd.keys(...String(at)); await sleep(250); await wd.keys(ENTER); await sleep(200);
    },
    async command(name) { await editor.focus(); await wd.keys(F1); await sleep(300); await wd.keys(...name); await sleep(300); await wd.keys(ENTER); },
    type: (text) => wd.keys(...text.split("").map((c) => (c === "\n" ? ENTER : c))),
    suggestions: () => run(`const w = [...document.querySelectorAll(".suggest-widget.visible")].find(shown); return w ? [...w.querySelectorAll(".monaco-list-row")].map((r) => r.getAttribute("aria-label")) : [];`),
    async complete() { await editor.focus(); await wd.keys([CONTROL, " "]); return app.waitFor("completion list", async () => { const value = await editor.suggestions(); return { done: value.length > 0, value }; }, 5_000, 50); },
    async hover() {
      await editor.command("Show or Focus Hover");
      return app.waitFor("hover", async () => { const value = await run(`return [...document.querySelectorAll(".monaco-hover")].filter(shown).map((h) => h.innerText).join("\\n---\\n");`); return { done: value.trim().length > 0 && !/^Loading/.test(value), value }; }, 5_000, 50);
    },
    async signature() {
      await editor.focus(); await wd.keys([CONTROL, SHIFT, " "]);
      return app.waitFor("signature help", async () => { const value = await run(`return [...document.querySelectorAll(".parameter-hints-widget.visible")].filter(shown).map((h) => h.innerText).join("");`); return { done: value.length > 0, value }; }, 5_000, 50);
    },
    async define(ending) {
      await editor.focus(); await wd.keys(F12);
      return app.waitFor(`definition in ${ending}`, async () => { const value = await editor.uri(); return { done: Boolean(value?.endsWith(ending)), value }; }, 5_000, 50).catch(async (error) => {
        // One key press, seen once to go nowhere: a message means the server had no answer, a stray focus or cursor that the key was lost.
        const seen = await run(`return { focus: document.activeElement?.className, inFront: document.hasFocus(), message: [...document.querySelectorAll(".monaco-editor-overlaymessage")].map((e) => e.innerText).join(" "), cursor: document.querySelector(".cursors-layer .cursor")?.style.cssText };`);
        throw new Error(`${error.message} ${JSON.stringify(seen)}`);
      });
    },
    async fixes() {
      await editor.focus(); await wd.keys([CONTROL, "."]);
      return app.waitFor("quick fixes", async () => { const value = await run(`return [...document.querySelectorAll(".action-widget .monaco-list-row")].filter(shown).map((r) => r.innerText.trim());`); return { done: value.length > 0, value }; }, 5_000, 50);
    },
    /** What the rename dialog or its result panel says; empty when neither is there. */
    renaming: () => run(`return [...document.querySelectorAll("[role=dialog][aria-label^='Rename'], [aria-label='Rename result']")].filter(shown).map((e) => e.innerText).join("\\n");`),
    waitRename: (pattern, ms = 15_000) => app.waitFor(`rename: ${pattern}`, async () => { const value = await editor.renaming(); return { done: pattern.test(value), value }; }, ms, 50),
    press: (label) => run(`const b = [...document.querySelectorAll("[role=dialog] button, [aria-label='Rename result'] button")].find((b) => b.textContent.trim() === arguments[0]); if (!b || b.disabled) throw new Error("no button " + arguments[0]); b.click();`, [label]),
    /** F2 at `at`, type `name`, and wait for `expect` in the dialog. */
    async rename(at, name, expect = /Nothing has been changed yet/) {
      await editor.goTo(at); await wd.keys(F2);
      await editor.waitRename(/^Rename /);
      await sleep(150);
      await wd.keys(...name); await wd.keys(ENTER);
      return editor.waitRename(expect);
    },
    escape: () => wd.keys(ESCAPE),
    async tab(name) { await run(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim().replace(/[\\d\\s()]+$/, "") === arguments[0])?.click();`, [name]); },
    /** The Problems rows, as text. The tab stays selected. */
    async problems() { await editor.tab("Problems"); return run(`const strip = [...document.querySelectorAll("button")].find((b) => /^Problems/.test(b.textContent.trim())); return strip.closest(".flex-col").innerText;`); },
    waitProblems: (test, what, ms = 30_000) => app.waitFor(what, async () => { const value = await editor.problems(); return { done: test(value), value }; }, ms, 100),
    /** Let the page draw what it already knows: Problems and the editor get a result together, but Monaco draws one frame later. */
    drawn: () => wd.executeAsync("const done = arguments[arguments.length - 1]; requestAnimationFrame(() => requestAnimationFrame(() => done()));"),
    squiggles: () => run(`const e = [...document.querySelectorAll(".monaco-editor")].find(shown); return e ? e.querySelectorAll(".squiggly-error").length : -1;`),
    /** Call before a file is opened: from then on every web worker this window starts is noted. */
    watchWorkers: () => run(`const Original = window.Worker; window.__workers = [];
      window.Worker = class extends Original { constructor(url, options) { super(url, options); window.__workers.push(String(url)); } };`),
    /** Whether Monaco's own TypeScript worker was started since. The editor's own worker shows the watch works. */
    async monacoWorker() {
      const started = await run("return window.__workers;");
      if (!started.some((url) => /editor\.worker/.test(url))) throw new Error(`No worker was noted at all: ${JSON.stringify(started)}`);
      return started.some((url) => /ts\.worker/.test(url));
    },
    text: () => run(`const e = [...document.querySelectorAll(".monaco-editor")].find(shown); return [...e.querySelectorAll(".view-line")].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map((l) => l.textContent.replaceAll("\\u00a0", " ")).join("\\n");`),
  };
  return editor;
}
