// Minimal LSP client for the Stage 4 qualification. It offers the same client
// capabilities as src-tauri/src/lsp/caps.rs, unless a scenario adds more.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const TS7 = process.env.TS7; // the native tsc executable
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const uri = (p) => pathToFileURL(p).href;
const IDS = { ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascriptreact", rs: "rust" };
export const idOf = (p) => IDS[p.split(".").pop()];

export const craiddCaps = () => ({
  general: { positionEncodings: ["utf-16"], staleRequestSupport: { cancel: true, retryOnContentModified: [] } },
  textDocument: {
    synchronization: { dynamicRegistration: false, didSave: true, willSave: false, willSaveWaitUntil: false },
    completion: { dynamicRegistration: false, contextSupport: true, completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], resolveSupport: { properties: ["documentation", "detail"] }, insertReplaceSupport: true } },
    hover: { dynamicRegistration: false, contentFormat: ["markdown", "plaintext"] },
    definition: { dynamicRegistration: false, linkSupport: false },
    signatureHelp: { dynamicRegistration: false, contextSupport: true, signatureInformation: { documentationFormat: ["markdown", "plaintext"], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
    references: { dynamicRegistration: false },
    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
    publishDiagnostics: { relatedInformation: true, versionSupport: true, tagSupport: { valueSet: [1, 2] } },
    diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false, relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
  },
  window: { workDoneProgress: true },
  workspace: { workspaceFolders: true, configuration: true, diagnostics: { refreshSupport: true } },
});

export class Server {
  constructor(root, o = {}) {
    this.root = root; this.o = o; this.t0 = performance.now();
    this.p = spawn(o.cmd ?? TS7, o.args ?? ["--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...o.env } });
    this.seq = 0; this.wait = new Map(); this.push = new Map(); this.serverRequests = []; this.logs = []; this.stderr = ""; this.refreshes = 0; this.exit = null; this.version = new Map();
    this.done = new Promise((r) => this.p.on("close", (code, signal) => { this.exit = { code, signal }; for (const w of this.wait.values()) w({ error: { message: "server exited" } }); r(this.exit); }));
    this.p.on("error", (e) => { this.stderr += e; }); this.p.stdin.on("error", () => {});
    this.p.stderr.on("data", (d) => { this.stderr += d; });
    let buf = Buffer.alloc(0);
    this.p.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const h = buf.indexOf("\r\n\r\n"); if (h < 0) return;
        const n = +/Content-Length: (\d+)/i.exec(buf.subarray(0, h).toString())[1]; if (buf.length < h + 4 + n) return;
        const m = JSON.parse(buf.subarray(h + 4, h + 4 + n)); buf = buf.subarray(h + 4 + n); this.receive(m);
      }
    });
  }
  write(m) { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); this.p.stdin.write(`Content-Length: ${b.length}\r\n\r\n`); this.p.stdin.write(b); }
  notify(method, params) { this.write({ method, params }); }
  request(method, params, ms = 30000) {
    const id = ++this.seq; const at = performance.now();
    return new Promise((r) => {
      const t = setTimeout(() => { this.wait.delete(id); r({ timeout: true, ms }); }, ms);
      this.wait.set(id, (m) => { clearTimeout(t); this.wait.delete(id); r({ result: m.result, error: m.error, ms: performance.now() - at }); });
      this.write({ id, method, params });
    });
  }
  receive(m) {
    if (m.method && m.id !== undefined) {
      this.serverRequests.push({ method: m.method, params: m.params });
      if (m.method === "workspace/configuration") return this.write({ id: m.id, result: m.params.items.map((i) => (this.o.settings ?? {})[i.section] ?? null) });
      if (m.method === "workspace/diagnostic/refresh") { this.refreshes++; return this.write({ id: m.id, result: null }); }
      if (m.method === "client/registerCapability" && !this.o.acceptRegistration) return this.write({ id: m.id, error: { code: -32803, message: "Dynamic registration is not supported by this client" } });
      return this.write({ id: m.id, result: null });
    }
    if (m.method) {
      if (m.method === "textDocument/publishDiagnostics") this.push.set(m.params.uri, m.params.diagnostics);
      else if (/logMessage|showMessage/.test(m.method)) this.logs.push(m.params.message);
      return;
    }
    this.wait.get(m.id)?.(m);
  }
  async start() {
    const caps = craiddCaps(); this.o.caps?.(caps);
    const r = await this.request("initialize", { processId: process.pid, rootUri: uri(this.root), workspaceFolders: [{ uri: uri(this.root), name: path.basename(this.root) }], capabilities: caps, initializationOptions: this.o.init ?? {} }, this.o.initMs ?? 30000);
    this.init = r.result; this.initError = r.error ?? (r.timeout ? { message: "timeout" } : undefined); if (r.result) this.notify("initialized", {});
    this.readyMs = performance.now() - this.t0; return this;
  }
  open(f, text = fs.readFileSync(f, "utf8")) { this.version.set(f, 1); this.notify("textDocument/didOpen", { textDocument: { uri: uri(f), languageId: idOf(f), version: 1, text } }); return text; }
  change(f, text) { const v = this.version.get(f) + 1; this.version.set(f, v); this.notify("textDocument/didChange", { textDocument: { uri: uri(f), version: v }, contentChanges: [{ text }] }); }
  close(f) { this.notify("textDocument/didClose", { textDocument: { uri: uri(f) } }); }
  at(method, f, position, extra = {}) { return this.request(`textDocument/${method}`, { textDocument: { uri: uri(f) }, position, ...extra }); }
  async diags(f) { const r = await this.request("textDocument/diagnostic", { textDocument: { uri: uri(f) }, identifier: this.init?.capabilities.diagnosticProvider?.identifier }); r.items = r.result?.items ?? []; return r; }
  mem() { return tree(this.p.pid); }
  async stop() { if (this.exit) return this.exit; await this.request("shutdown", null, 5000); this.notify("exit", null); const t = setTimeout(() => this.p.kill("SIGKILL"), 5000); const e = await this.done; clearTimeout(t); return e; }
}
/** Resident memory of a process and its children, in MB, plus the names. */
export function tree(pid) {
  let mb = 0; const names = [];
  const walk = (p) => { try { const s = fs.readFileSync(`/proc/${p}/status`, "utf8"); mb += +/VmRSS:\s+(\d+)/.exec(s)[1] / 1024; names.push(/Name:\s+(.*)/.exec(s)[1]); for (const t of fs.readdirSync(`/proc/${p}/task`)) for (const c of fs.readFileSync(`/proc/${p}/task/${t}/children`, "utf8").trim().split(" ").filter(Boolean)) walk(c); } catch {} };
  walk(pid); return { mb: Math.round(mb), names };
}
/** Position of `needle` (plus `add` characters) in `text`. */
export function pos(text, needle, add = 0) { const i = text.indexOf(needle); if (i < 0) throw new Error(`not found: ${needle}`); const b = text.slice(0, i + add).split("\n"); return { line: b.length - 1, character: b.at(-1).length }; }
export const brief = (d) => d.map((x) => `TS${x.code} ${String(x.message).split("\n")[0].slice(0, 110)}`);
export const flat = (r) => (Array.isArray(r) ? r : r?.items ?? []);
export const NO_ATA = { "js/ts": { tsserver: { automaticTypeAcquisition: { enabled: false } } }, typescript: { disableAutomaticTypeAcquisition: true }, javascript: {}, editor: {} };
export function write(root, files) { for (const [k, v] of Object.entries(files)) { const p = path.join(root, k); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 1)); } return root; }
