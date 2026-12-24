// The embedded page must allow inline styles: xterm.js needs them for 24-bit
// colours and Monaco for every line. `tauri dev` sends no policy, so only an
// embedded build can show the fault. See docs/bugs/29-11-2026/packaged-editor-csp.md.
import test from "node:test";
import assert from "node:assert/strict";
import { launch, openLab } from "./lib/harness.mjs";

test("the embedded policy allows terminal and editor styles, not inline scripts", { timeout: 90000 }, async t => {
  const app = await launch("inline-styles", { environment: { SHELL: "/bin/sh" } });
  t.after(() => app.close());
  const w = app.wd;
  await openLab(app, "mt-lab");
  await w.execute(`window.blocked={};document.addEventListener("securitypolicyviolation",
    e=>{blocked[e.effectiveDirective]=(blocked[e.effectiveDirective]??0)+1})`);

  await w.execute('[...document.querySelectorAll("button")].find(b=>b.innerText==="Terminal").click()');
  const row = text => w.execute(`return [...document.querySelectorAll(".xterm-rows span")].filter(s=>s.textContent.includes(arguments[0]))
    .map(s=>({color:getComputedStyle(s).color,background:getComputedStyle(s).backgroundColor})).at(-1) ?? null`, [text]);
  await app.waitFor("prompt", async () => ({ done: /[$#]\s*$/.test((await w.execute('return document.querySelector(".xterm-rows")?.innerText ?? ""')).replaceAll("\u00a0", " ")) }), 8000);
  // %s keeps the words out of the typed line, so only the output matches.
  await w.keys(..."clear; printf '\\033[38;2;255;128;0mfore%s\\033[0m \\033[48;2;18;52;86mback%s\\033[0m\\n' GROUND GROUND", "\uE007");
  await app.waitFor("coloured output", async () => ({ done: !!await row("backGROUND") }), 8000);
  assert.equal((await row("foreGROUND")).color, "rgb(255, 128, 0)");
  assert.equal((await row("backGROUND")).background, "rgb(18, 52, 86)");
  await app.screenshot("truecolour");

  await w.click(await w.find("(//*[normalize-space(text())='Program.cs'])[1]"));
  const editor = await app.waitFor("editor lines", async () => {
    const value = await w.execute(`const lines=[...document.querySelectorAll(".monaco-editor .view-line")];
      return {lines:lines.length,flat:lines.filter(l=>l.getBoundingClientRect().height<2).length,
        tops:new Set(lines.map(l=>Math.round(l.getBoundingClientRect().top))).size,
        numbers:[...document.querySelectorAll(".monaco-editor .line-numbers")].filter(e=>e.textContent.trim()).length,
        colours:new Set(lines.flatMap(l=>[...l.querySelectorAll("span span")]).map(s=>getComputedStyle(s).color)).size}`);
    return { done: value.lines > 5 && value.colours > 1, value };
  }, 20000).catch(error => assert.fail(`editor not styled: ${error.message}`));
  app.record("editor", editor);
  await app.screenshot("editor");
  assert.equal(editor.flat, 0, "no collapsed lines");
  assert.equal(editor.tops, editor.lines, "no stacked lines");
  assert.ok(editor.numbers >= editor.lines - 1, "line numbers shown");
  assert.ok(editor.colours >= 4, "syntax colours shown");
  assert.deepEqual(await w.execute("return blocked"), {}, "nothing the app needs is blocked");

  await w.execute('const s=document.createElement("script");s.textContent="window.injected=true";document.head.append(s)');
  assert.equal(await w.execute("return window.injected ?? null"), null, "an injected inline script does not run");
});
