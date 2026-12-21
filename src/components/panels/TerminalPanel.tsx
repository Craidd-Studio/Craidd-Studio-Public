import { useBuild } from "../../store/buildStore";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useSolution } from "../../store/solutionStore";

type Tab = { key: number; cwd: string | null; title: string; ended?: boolean };
let next = 0;

export default function TerminalPanel({ visible }: { visible: boolean }) {
  const root = useSolution(s => s.rootPath);
  const solution = useSolution(s => s.clnPath);
  const model = useSolution(s => s.solution);
  const config = useBuild(s => s.selectedConfigName);
  const target = [...(model?.configs ?? []), ...(model?.inferredConfigs ?? [])].find(c => c.name === config)?.target;
  const project = model?.projects.find(p => !p.missing && p.path === (target && target !== "." ? target : model.defaultProject));
  const folder = project?.path.split("/").slice(0, -1).join("/");
  const projectDir = folder && folder !== "." && root
    ? (folder.startsWith("/") ? folder : root + "/" + folder) : null;
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, select] = useState(0);
  function create(cwd: string | null) {
    if (tabs.length >= 8) { alert("Close a terminal first. Each window supports eight tabs."); return; }
    const key = ++next;
    setTabs(t => [...t, { key, cwd, title: "Starting…" }]);
    select(key);
  }
  useEffect(() => {
    setTabs([]);
    select(0);
  }, [root, solution]);
  useEffect(() => {
    const open = (event: Event) => create((event as CustomEvent<string>).detail);
    window.addEventListener("craidd:new-terminal", open);
    return () => window.removeEventListener("craidd:new-terminal", open);
  }, [tabs.length]);
  useEffect(() => {
    if (visible && !tabs.length) create(projectDir ?? root);
  }, [visible]);
  function close(tab: Tab) {
    if (!tab.ended && !confirm("Close this terminal and stop its running processes?")) return;
    const rest = tabs.filter(t => t !== tab);
    setTabs(rest);
    if (active === tab.key) select(rest[rest.length - 1]?.key ?? 0);
  }
  return <div hidden={!visible} className="flex flex-col min-h-0 flex-1 bg-zinc-950" data-terminal-panel>
    <div className="flex items-center gap-1 px-2 h-7 shrink-0 overflow-x-auto bg-zinc-900 text-xs text-zinc-400">
      {tabs.map(t => <div key={t.key} className={active === t.key ? "flex bg-zinc-800 text-white" : "flex"}>
        <button className="px-2 whitespace-nowrap" aria-pressed={active === t.key} title={t.cwd ?? "Home"} onClick={event => {
          select(t.key);
          if (t.key === active) event.currentTarget.closest("[data-terminal-panel]")?.querySelector<HTMLElement>("[data-session]:not([hidden]) textarea")?.focus();
        }}>{t.key} · {t.title}</button>
        <button className="px-1 hover:bg-red-900" title="Close terminal" onClick={() => close(t)}>×</button>
      </div>)}
      <button className="px-2 hover:text-white whitespace-nowrap" title={projectDir ?? root ?? "Home"} onClick={() => create(projectDir ?? root)}>+ New terminal</button>
      {projectDir && <button className="px-2 hover:text-white whitespace-nowrap" title={root ?? ""} onClick={() => create(root)}>+ Solution root</button>}
      <span className="ml-auto whitespace-nowrap pr-2 text-zinc-500">Ctrl+Shift+C / V</span>
    </div>
    {tabs.map(t => <Session key={t.key} cwd={t.cwd} visible={visible && active === t.key}
      report={(title, ended) => setTabs(all => all.map(item => item.key === t.key ? { ...item, title, ended } : item))} />)}
  </div>;
}

function Session({ cwd, visible, report }: { cwd: string | null; visible: boolean; report: (name: string, ended: boolean) => void }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = host.current!;
    const term = new Terminal({
      scrollback: 5000, fontSize: 13, lineHeight: 1.15, fontFamily: "monospace", cursorBlink: true,
      // OSC 8 links in untrusted process output must not launch external apps.
      linkHandler: { activate: () => {} },
      theme: { background: "#09090b", foreground: "#e4e4e7", cursor: "#60a5fa" } });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node);
    // Tauri stamps the static head style with this page's style nonce.
    // Authorize only xterm's own initial sheets before any PTY data arrives.
    const nonce = document.querySelector<HTMLStyleElement>("head style[nonce]")?.nonce;
    if (nonce) {
      for (const style of node.querySelectorAll("style")) {
        style.nonce = nonce;
        if (!style.sheet) style.textContent = style.textContent;
      }
    }
    let id: number | undefined;
    let disposed = false;
    let queue = Promise.resolve();
    const close = () => {
      if (id !== undefined) void invoke("terminal_close", { id }).catch(console.error);
      id = undefined;
    };
    term.options.disableStdin = true;
    let pending = 0;
    function send(control: object) {
      if (disposed || term.options.disableStdin) return;
      if (pending >= 256) {
        term.options.disableStdin = true;
        report("Input stalled · close tab", false);
        return;
      }
      pending++;
      queue = queue.then(async () => {
        if (!disposed && id !== undefined) await invoke("terminal_control", { id, control });
      }).catch(e => { if (!disposed) term.writeln("\r\nInput failed: " + String(e)); }).finally(() => { pending--; });
    }
    term.onData(data => {
      if (data.length > 16400) return alert("Paste at most 16,384 characters at a time.");
      send({ Input: data });
    });
    function paste(text: string) {
      if (disposed || !text || term.options.disableStdin) return;
      if (text.length > 16384) return alert("Paste at most 16,384 characters at a time.");
      if (/[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(text) && !confirm("Paste multiple lines or control characters? This may run commands.")) return;
      term.paste(text);
    }
    function onPaste(e: ClipboardEvent) {
      e.stopImmediatePropagation();
      e.preventDefault();
      paste(e.clipboardData?.getData("text/plain") ?? "");
    }
    node.addEventListener("paste", onPaste, true);
    term.attachCustomKeyEventHandler(e => {
      if (!e.ctrlKey || !e.shiftKey || e.altKey || !["KeyC", "KeyV"].includes(e.code)) return true;
      e.preventDefault();
      if (e.type === "keydown") {
        if (e.code === "KeyC") {
          if (term.hasSelection() && !document.execCommand("copy")) {
            if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(term.getSelection()).catch(() => alert("Copy unavailable"));
            else alert("Copy unavailable");
          }
        } else if (!document.execCommand("paste")) {
          const fallback = () => paste(prompt("Paste terminal input") ?? "");
          if (navigator.clipboard?.readText) void navigator.clipboard.readText().then(paste).catch(fallback);
          else fallback();
        }
      }
      return false;
    });
    term.onResize(({ rows, cols }) => send({ Resize: [rows, cols] }));
    function resize() {
      if (!node.clientWidth || !node.clientHeight) return;
      const d = fit.proposeDimensions();
      if (d) term.resize(Math.min(400, d.cols), Math.min(200, Math.max(2, d.rows)));
    }
    let wasHidden = true;
    const observer = new ResizeObserver(() => {
      resize();
      const shown = node.clientWidth > 0 && node.clientHeight > 0;
      if (shown && wasHidden) term.focus();
      wasHidden = !shown;
    });
    observer.observe(node);
    async function run() {
      resize();
      const [handle, name] = await invoke<[number, string]>("terminal_open", { cwd, rows: term.rows, cols: term.cols });
      id = handle;
      if (disposed) return close();
      term.options.disableStdin = false;
      node.dataset.session = String(handle);
      report(name, false);
      send({ Resize: [term.rows, term.cols] });
      // At most one outstanding 16 KiB chunk. Never ACK on delivery:
      // a hidden or busy renderer must push back through the pipe to the PTY.
      while (!disposed) {
        const bytes = new Uint8Array(await invoke<ArrayBuffer>("terminal_read", { id }));
        if (disposed) return;
        if (!bytes.length) break;
        await new Promise<void>(done => term.write(bytes, done));
      }
      if (disposed) return;
      const code = await invoke<number>("terminal_exit", { id });
      id = undefined;
      if (!disposed) {
        report(name + " · exit " + code, true);
        term.options.disableStdin = true;
        term.writeln("\r\n[Process exited with code " + code + "]");
      }
    }
    // Strict Mode may dispose the first mount before any native process starts.
    const timer = setTimeout(() => void run().catch(e => {
      close();
      if (!disposed) { report("Failed", true); term.options.disableStdin = true; term.writeln(String(e).replace(/[\x00-\x1f]/g, " ")); }
    }), 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      node.removeEventListener("paste", onPaste, true);
      observer.disconnect();
      close();
      term.dispose();
    };
  }, [cwd]);
  useEffect(() => {
    if (visible) {
      host.current?.querySelector("textarea")?.focus();
    }
  }, [visible]);
  return <div hidden={!visible} className="flex-1 min-h-0 overflow-hidden mx-2 my-1" ref={host} />;
}
