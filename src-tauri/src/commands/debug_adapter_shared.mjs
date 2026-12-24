// What Craidd's two debug adapters share: the Debug Adapter Protocol (DAP) on standard
// input and output, source maps, and how JavaScript values read in the debugger.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_CHILDREN = 1000;
const MAX_TEXT = 1000;

// ── DAP transport ─────────────────────────────────────────
/** Calls `receive` with each message on the stream, as text. */
export function onMessages(stream, receive) {
  let input = Buffer.alloc(0);
  stream.on("data", (data) => {
    input = Buffer.concat([input, data]);
    for (;;) {
      const end = input.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(input.subarray(0, end))[1]);
      if (input.length < end + 4 + length) return;
      const text = input.toString("utf8", end + 4, end + 4 + length);
      input = input.subarray(end + 4 + length);
      receive(text);
    }
  });
}

export function sendText(stream, text) {
  const body = Buffer.from(text);
  stream.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
}

let sequence = 0;
export const emit = (message) => sendText(process.stdout, JSON.stringify({ seq: ++sequence, ...message }));
export const event = (name, body = {}) => emit({ type: "event", event: name, body });
export const say = (text) => event("output", { category: "console", output: `${text}\n` });

// ── Source maps ───────────────────────────────────────────
/** The text of a map held in a data: address. */
export function inlineMap(url) {
  const comma = url.indexOf(",");
  return /;base64/.test(url.slice(0, comma)) ? Buffer.from(url.slice(comma + 1), "base64").toString() : decodeURIComponent(url.slice(comma + 1));
}

const DIGITS = new Map([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((letter, value) => [letter, value]));

/** `entries` are [line, column, file, source line, source column], in generated order and zero-based.
 *  Sources that aren't on disk are left out, so their code is shown as JavaScript. */
export function readMap(raw, base) {
  const entries = [];
  const sources = new Map();
  for (const { offset, map } of raw.sections ?? [{ offset: { line: 0, column: 0 }, map: raw }]) {
    const files = map.sources.map((source) => {
      const name = (map.sourceRoot ? `${map.sourceRoot.replace(/\/$/, "")}/` : "") + (source ?? "");
      if (/^[a-z][a-z\d+.-]+:/i.test(name) && !name.startsWith("file:")) return null;
      const file = name.startsWith("file:") ? fileURLToPath(name) : path.resolve(base, name);
      return source && existsSync(file) ? file : null;
    });
    let source = 0, sourceLine = 0, sourceColumn = 0;
    map.mappings.split(";").forEach((row, index) => {
      let column = index === 0 ? offset.column : 0;
      for (const segment of row ? row.split(",") : []) {
        const values = [];
        let value = 0, shift = 0;
        for (const letter of segment) {
          const digit = DIGITS.get(letter);
          value |= (digit & 31) << shift;
          if (digit & 32) { shift += 5; continue; }
          values.push(value & 1 ? -(value >>> 1) : value >>> 1);
          value = shift = 0;
        }
        column += values[0];
        if (values.length > 3) { source += values[1]; sourceLine += values[2]; sourceColumn += values[3]; }
        const file = values.length > 3 ? files[source] : null;
        const entry = [index + offset.line, column, file, sourceLine, sourceColumn];
        entries.push(entry);
        if (file) sources.has(file) ? sources.get(file).push(entry) : sources.set(file, [entry]);
      }
    });
  }
  return { entries, sources };
}

/** The source position a generated one came from, or null. */
export function originalOf({ entries }, line, column) {
  let low = 0, high = entries.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (entries[middle][0] < line || (entries[middle][0] === line && entries[middle][1] <= column)) low = middle + 1; else high = middle;
  }
  const entry = entries[low - 1];
  return entry?.[2] ? { file: entry[2], line: entry[3] + 1, column: entry[4] + 1 } : null;
}

/** Where a source line starts in the generated code, moving down to the next line that has any. */
export function generatedOf({ sources }, file, line) {
  let best = null;
  for (const entry of sources.get(file) ?? []) {
    if (entry[3] >= line - 1 && (!best || entry[3] < best[3])) best = entry;
  }
  return best && { lineNumber: best[0], columnNumber: best[1] };
}

// ── Values ────────────────────────────────────────────────
export const firstLine = (text = "") => String(text).split("\n")[0];
const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

function preview({ subtype, overflow, properties, entries, description }) {
  const text = ({ type, subtype: kind, value }) => (type === "string" ? JSON.stringify(value) : type === "function" ? "ƒ" : kind === "null" ? "null" : value || (type === "object" ? "Object" : value ?? type));
  if (entries) return `${description} {${entries.map(({ key, value }) => (key ? `${key.type === "string" ? JSON.stringify(key.description) : key.description} => ` : "") + value.description).join(", ")}${overflow ? ", …" : ""}}`;
  const list = properties.map((item) => (subtype === "array" ? text(item) : `${item.name}: ${text(item)}`)).join(", ") + (overflow ? ", …" : "");
  if (subtype === "array") return `${description} [${list}]`;
  return `${description === "Object" ? "" : `${description} `}{${list}}`;
}

export function show(value) {
  if (!value) return "undefined";
  if (value.type === "string") return clip(JSON.stringify(value.value));
  if (value.type === "function") return clip(firstLine(value.description));
  if (value.type === "object" && value.subtype !== "null") {
    return clip(["array", undefined, "map", "set"].includes(value.subtype) && value.preview ? preview(value.preview) : firstLine(value.description ?? value.className));
  }
  return clip(String(value.unserializableValue ?? value.value ?? value.description ?? value.subtype ?? value.type));
}
