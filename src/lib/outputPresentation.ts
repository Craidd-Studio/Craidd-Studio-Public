/** Output is a text pane, not a terminal: remove styling/cursor commands. */
export function cleanOutput(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n/g, "\n")
    .split("\n").map((line) => line.split("\r").pop() ?? "").join("\n");
}

/** Cargo's rendered blocks already include a newline; don't add another. */
export function appendOutput(previous: string, text: string): string {
  const cleaned = cleanOutput(text).replace(/\n+$/, "");
  return cleaned ? (previous + cleaned + "\n").slice(-150_000) : previous;
}

let outputTurns = 0;
/** Each store claims a turn when its log becomes current. The latest turn wins. */
export function claimOutput(): number { return ++outputTurns; }

interface OutputLog { output: string; outputTurn: number }

export const debugIsActive = (status: string): boolean => ["building", "starting", "running", "paused"].includes(status);

/**
 * The log to show, used by the Output panel and for linked windows. An active
 * debug session shows its own log. After it ends, its log, including why it
 * ended, stays until something newer writes to the build log.
 */
export function currentLog(debug: OutputLog & { status: string }, build: OutputLog): "debug" | "build" {
  if ((debugIsActive(debug.status) || debug.outputTurn > build.outputTurn) && debug.output) return "debug";
  return build.output || !debug.output ? "build" : "debug";
}

export function currentOutput(debug: OutputLog & { status: string }, build: OutputLog): string {
  return currentLog(debug, build) === "debug" ? debug.output : build.output;
}

export function isAtOutputBottom(scrollTop: number, scrollHeight: number, clientHeight: number): boolean {
  return scrollHeight - clientHeight - scrollTop <= 24;
}
