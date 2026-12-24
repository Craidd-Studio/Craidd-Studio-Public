// A real browser (headless Chrome, its own empty profile) tries a WebSocket and a fetch at a debug port.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function browserTries(port, socketPaths) {
  const page = `<!doctype html><body><script>
const paths = ${JSON.stringify(socketPaths)}, out = [];
const show = () => fetch("/result", { method: "POST", body: "RESULT " + out.join(" ; ") });
const socket = (path) => new Promise((done) => { const s = new WebSocket("ws://127.0.0.1:${port}" + path); s.onopen = () => { out.push(path + " OPENED"); s.close(); done(); }; s.onerror = () => { out.push(path + " refused"); done(); }; });
(async () => {
  await fetch("http://127.0.0.1:${port}/").then((r) => r.text()).then((t) => out.push("fetch READ " + t.length), () => out.push("fetch refused"));
  for (const path of paths) await socket(path);
  show();
})();
</script>`;
  let got;
  const answer = new Promise((resolve) => { got = resolve; });
  const server = createServer((request, response) => {
    if (request.url !== "/result") { response.setHeader("content-type", "text/html"); return response.end(page); }
    let body = ""; request.on("data", (chunk) => { body += chunk; }); request.on("end", () => { response.end(); got(body); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const profile = await mkdtemp(join(tmpdir(), "chrome-"));
  // Started here and stopped here, by its own handle.
  const chrome = spawn("google-chrome-stable", ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-background-networking", "--disable-component-update", `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: "ignore", env: { ...process.env, HOME: profile } });
  const result = await Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve("no result from the browser in 30 s"), 30_000))]);
  chrome.kill("SIGTERM");
  server.closeAllConnections(); server.close();
  return result;
}

/** A raw WebSocket handshake with chosen Origin and Host; returns the status line. */
export async function handshake(port, path, headers = {}) {
  const { connect } = await import("node:net");
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(`GET ${path} HTTP/1.1\r\n` + Object.entries({ Host: `127.0.0.1:${port}`, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13", ...headers }).map(([k, v]) => `${k}: ${v}\r\n`).join("") + "\r\n"));
    const finish = (line) => { socket.destroy(); resolve(line); };
    socket.setTimeout(3000, () => finish("no answer"));
    socket.once("data", (data) => finish(String(data).split("\r\n")[0]));
    socket.once("error", (error) => finish(error.code));
    socket.once("close", () => resolve("closed"));
  });
}
