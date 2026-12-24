// Driving Craidd's debugger as a user does, for the Node and Tauri suites.
import { execFileSync } from "node:child_process";
import { connect } from "node:net";
import { launch } from "./harness.mjs";
import { editorOf, ownProcesses } from "./editor.mjs";
import { WebDriver } from "./webdriver.mjs";

const SESSION = `
  const label = [...document.querySelectorAll("div")].find((el) => el.textContent.trim() === "Session");
  const lines = label ? [...label.parentElement.children].slice(1).map((el) => el.textContent.trim()) : [];
  return { status: lines[0] ?? null, where: lines[1] ?? null, reason: lines[2] ?? null };`;
const SECTION = `
  const label = [...document.querySelectorAll("div")].find((el) => el.textContent.trim() === arguments[0]);
  return label ? label.parentElement.innerText : "";`;
const OUTPUT = `
  const tab = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Output"); tab?.click();
  return tab ? tab.closest(".flex-col").innerText : "";`;

/** `program` matches the command line of what is being debugged. */
export async function start(t, name, program, environment = {}) {
  const app = await launch(name, { environment });
  t.after(() => app.close());
  const ed = editorOf(app);
  const ide = {
    app, ed,
    session: () => app.wd.execute(SESSION),
    section: (title) => app.wd.execute(SECTION, [title]),
    output: () => app.wd.execute(OUTPUT),
    /** A program with a window of its own takes the keyboard when it opens; a user would click back here. */
    front: async () => app.invoke("focus_linked_window", { targetLabel: await app.wd.execute("return window.__TAURI_INTERNALS__.metadata.currentWindow.label;") }),
    async breakpoint(file, line) {
      await ide.front();
      await ed.open(...file.split("/"));
      await ed.goTo(line);
      await app.wd.keys(WebDriver.KEYS.F9);
      await app.waitFor(`${file}:${line} listed`, async () => ({ done: (await app.wd.execute("return document.body.innerText;")).includes(`${file.split("/").at(-1)}:${line}`) }), 10_000, 50);
    },
    async key(...keys) { await ide.front(); await ed.focus(); await app.wd.keys(...keys); },
    async at(where, ms = 20_000) {
      const stop = await app.waitFor(`paused at ${where}`, async () => { const value = await ide.session(); return { done: value.status === "paused" && value.where === where, value: { ...value, output: value.status === "paused" ? "" : (await ide.output()).slice(-600) } }; }, ms, 50);
      await ide.front();
      return stop;
    },
    async ended(ms = 15_000) {
      return app.waitFor("session over", async () => { const value = await ide.session(); return { done: !["paused", "running", "starting", "building"].includes(value.status), value }; }, ms, 50);
    },
    said: (pattern, ms = 10_000) => app.waitFor(`output ${pattern}`, async () => { const value = await ide.output(); return { done: pattern.test(value), value }; }, ms, 50),
    /** Programs this IDE is debugging, with the addresses each listens on. */
    async programs() {
      const listening = execFileSync("ss", ["-ltnpH"], { encoding: "utf8" }).split("\n");
      return (await ownProcesses(app, program)).map((pid) => ({ pid, ports: listening.filter((line) => line.includes(`pid=${pid},`)).map((line) => line.trim().split(/\s+/)[3]) }));
    },
  };
  return ide;
}

export const connects = (host, port) => new Promise((resolve) => {
  const socket = connect({ host, port, timeout: 1000 });
  for (const [name, answer] of [["connect", true], ["error", false], ["timeout", false]]) socket.once(name, () => { socket.destroy(); resolve(answer); });
});
