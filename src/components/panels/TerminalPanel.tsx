import { usePreferences, type IdeTheme } from "../../store/preferencesStore";
import { confirmAction } from "../../lib/confirmAction";
import { handleCommittedText } from "../../lib/terminalInput";
import "./terminal.css";
import { useBuild } from "../../store/buildStore";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useSolution } from "../../store/solutionStore";

type Tab = { key: number; cwd: string | null; title: string; ended?: boolean };
let next = 0;

function palette(theme: IdeTheme) {
  if (theme === "light") return {
    background: "#ffffff", foreground: "#253346", cursor: "#176eaf", selectionBackground: "#cce3f8",
    black: "#172538", red: "#ae2234", green: "#11683e", yellow: "#89500b", blue: "#1959a1",
    magenta: "#823999", cyan: "#006a75", white: "#4c5a6b", brightBlack: "#5c687b",
    brightRed: "#c12541", brightGreen: "#137445", brightYellow: "#935a00", brightBlue: "#075fbc",
    brightMagenta: "#9036a3", brightCyan: "#00737c", brightWhite: "#172538",
  };
  const classic = theme === "classic-dark";
  return {
    background: classic ? "#1e1e1e" : "#0e1117", foreground: classic ? "#eeeeee" : "#e4e9f1",
    cursor: "#80bcff", selectionBackground: "#314e71", black: "#293343",
    red: "#ff8e94", green: "#84dba7", yellow: "#f5ca7a", blue: "#80bcff",
    magenta: "#c9a6ff", cyan: "#6adce0", white: "#d4dbe5", brightBlack: "#939eae",
    brightRed: "#ffa7a9", brightGreen: "#a3edba", brightYellow: "#ffe097", brightBlue: "#96caff",
    brightMagenta: "#ddc0ff", brightCyan: "#9debf0", brightWhite: "#ffffff",
  };
}

function basename(path: string | null) {
  return path ? path.split("/").filter(Boolean).pop() ?? "/" : "Home";
}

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
  const tabStrip = useRef<HTMLDivElement>(null);
  const [large, maximise] = useState(false);
  const [size, setSize] = useState(14);
  const [solutionStart, setSolutionStart] = useState(false);
  const selected = tabs.find(t => t.key === active);
  const terminals = useRef(new Map<number, Terminal>());
  const theme = usePreferences(s => s.ideTheme);
  useEffect(() => {
    if (!visible) maximise(false);
    else tabStrip.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [visible, active]);
  useEffect(() => {
    setSolutionStart(false);
  }, [projectDir, root]);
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
  // The question can stay open while tabs change, so read them again afterwards.
  const latest = useRef({ tabs, active });
  latest.current = { tabs, active };
  async function close(tab: Tab) {
    if (!tab.ended && !await confirmAction("Close this terminal and stop its running processes?", "Close terminal")) return;
    const rest = latest.current.tabs.filter(t => t.key !== tab.key);
    setTabs(rest);
    if (latest.current.active === tab.key) select(rest[rest.length - 1]?.key ?? 0);
  }
  return <div hidden={!visible} data-terminal-panel className={"term-panel" + (large ? " expanded" : "")}>
    <div className="term-bar">
      <div className="term-tabs scroll-thin" ref={tabStrip}>
        {tabs.map(t => <div key={t.key} className={"term-tab" + (active === t.key ? " selected" : "")}>
          <button aria-pressed={active === t.key} title={t.cwd ?? "Home"} onClick={() => {
            select(t.key);
            terminals.current.get(t.key)?.focus();
          }}>
            <i className={t.ended ? "ended" : ""} />{t.title} · {basename(t.cwd)}
          </button>
          <button className="term-close" title="Close terminal" aria-label={"Close terminal " + t.key} onClick={() => void close(t)}>×</button>
        </div>)}
      </div>
      <button title="New terminal" onClick={() => create(solutionStart ? root : projectDir ?? root)}>+ New</button>
      {projectDir && <select aria-label="New terminal directory" value={solutionStart ? "root" : "project"}
        onChange={e => setSolutionStart(e.target.value === "root")}>
        <option value="project">{basename(projectDir)}</option>
        <option value="root">Solution root</option>
      </select>}
      <button className="term-clear" disabled={!selected} onClick={() => {
        const term = terminals.current.get(active);
        term?.clear();
        term?.focus();
      }}>Clear</button>
      <button aria-label={large ? "Restore terminal" : "Maximise terminal"} title={large ? "Restore terminal" : "Maximise terminal"}
        onClick={() => { maximise(!large); terminals.current.get(active)?.focus(); }}>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d={large ? "M1 5h4V1m6 0v4h4M1 11h4v4m6 0v-4h4" : "M1 6V1h5m4 0h5v5M1 10v5h5m4 0h5v-5"} />
        </svg>
      </button>
    </div>
    {tabs.map(t => <Session key={t.key} cwd={t.cwd} visible={visible && active === t.key}
      size={size} theme={theme} register={term => {
        if (term) terminals.current.set(t.key, term);
        else terminals.current.delete(t.key);
      }}
      report={(title, ended) => setTabs(all => all.map(item => item.key === t.key ? { ...item, title, ended } : item))} />)}
    <div className="term-status">
      <span className={selected?.ended ? "stopped" : "running"}>{!selected ? "No terminals" : selected.ended ? "Ended" : selected.title === "Starting…" ? "Starting" : "Running"}</span>
      <span className="truncate" title={selected?.cwd ?? "Starting directory"}>{selected?.cwd?.split("/").filter(Boolean).slice(-2).join("/") || (selected ? basename(selected.cwd) : "")}</span>
      <span className="term-keys">Ctrl+Shift+C / V</span>
      <select aria-label="Terminal font size" value={size} onChange={e => setSize(Number(e.target.value))}>
        {[13,14,16].map(n => <option key={n} value={n}>{n}px</option>)}
      </select>
      UTF-8
    </div>
  </div>;
}

function Session({ cwd, visible, report, size, theme, register }: {
  cwd: string | null; visible: boolean; size: number; theme: IdeTheme;
  report: (name: string, ended: boolean) => void;
  register: (term: Terminal | null) => void;
}) {
  const view = useRef<{ term: Terminal; resize: () => void } | null>(null);
  useEffect(() => {
    if (!view.current) return;
    view.current.term.options.theme = palette(theme);
    view.current.term.options.fontSize = size;
    const frame = requestAnimationFrame(view.current.resize);
    return () => cancelAnimationFrame(frame);
  }, [theme, size]);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = host.current!;
    const term = new Terminal({
      scrollback: 5000, fontSize: size, lineHeight: 1.3,
      fontFamily: '"JetBrains Mono", "Adwaita Mono", "Liberation Mono", monospace',
      cursorStyle: "bar", cursorWidth: 2, cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
      // OSC 8 links in untrusted process output must not launch external apps.
      linkHandler: { activate: () => {} },
      theme: palette(theme) });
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
    // Old-style mouse reports: one byte per character, and past column 95 not valid text.
    term.onBinary(data => send({ Bytes: Array.from(data, c => c.charCodeAt(0)) }));
    async function paste(text: string) {
      if (disposed || !text || term.options.disableStdin) return;
      if (text.length > 16384) return alert("Paste at most 16,384 characters at a time.");
      if (/[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(text)) {
        if (!await confirmAction("Paste multiple lines or control characters? This may run commands.", "Paste")) return;
        if (disposed || term.options.disableStdin) return;
      }
      term.paste(text);
    }
    function onPaste(e: ClipboardEvent) {
      e.stopImmediatePropagation();
      e.preventDefault();
      void paste(e.clipboardData?.getData("text/plain") ?? "");
    }
    // WebKitGTK does not let the page read the clipboard, so the backend does.
    async function pasteClipboard(primary = false) {
      try {
        const text = await invoke<string | null>("terminal_clipboard", { primary });
        if (text) return await paste(text);
        if (!primary && !disposed) alert("Nothing to paste. The clipboard holds no text, or the desktop refused access to it.");
      } catch (e) {
        if (!disposed) alert("Paste failed: " + String(e));
      }
    }
    // On a middle click WebKitGTK sends a paste event holding the clipboard, not
    // the PRIMARY selection. Cancelling mouseup stops that event.
    function onMiddleClick(e: MouseEvent) {
      if (e.button !== 1) return;
      e.preventDefault();
      // A program that tracks the mouse gets the click itself; Shift overrides that.
      if (term.modes.mouseTrackingMode === "none" || e.shiftKey) void pasteClipboard(true);
    }
    node.addEventListener("mouseup", onMiddleClick, true);
    node.addEventListener("paste", onPaste, true);
    const skipKey = handleCommittedText(node, text => term.input(text));
    term.attachCustomKeyEventHandler(e => {
      if (skipKey(e)) return false;
      if (!e.ctrlKey || !e.shiftKey || e.altKey || !["KeyC", "KeyV"].includes(e.code)) return true;
      e.preventDefault();
      if (e.type === "keydown") {
        if (e.code === "KeyC") {
          if (term.hasSelection() && !document.execCommand("copy")) {
            if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(term.getSelection()).catch(() => alert("Copy unavailable"));
            else alert("Copy unavailable");
          }
        } else void pasteClipboard();
      }
      return false;
    });
    term.onResize(({ rows, cols }) => send({ Resize: [rows, cols] }));
    function resize() {
      if (!node.clientWidth || !node.clientHeight) return;
      const d = fit.proposeDimensions();
      if (d) term.resize(Math.min(400, d.cols), Math.min(200, Math.max(2, d.rows)));
    }
    view.current = { term, resize };
    register(term);
    let wasHidden = true;
    const observer = new ResizeObserver(() => {
      resize();
      const shown = node.clientWidth > 0 && node.clientHeight > 0;
      if (shown && wasHidden) term.focus();
      wasHidden = !shown;
    });
    observer.observe(node);
    let quiet: ReturnType<typeof setTimeout> | undefined;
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
        // A command probably finished: whoever cannot watch files looks now.
        clearTimeout(quiet);
        quiet = setTimeout(() => window.dispatchEvent(new CustomEvent("craidd:terminal-quiet")), 1000);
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
      clearTimeout(quiet);
      node.removeEventListener("paste", onPaste, true);
      node.removeEventListener("mouseup", onMiddleClick, true);
      observer.disconnect();
      close();
      register(null);
      view.current = null;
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
