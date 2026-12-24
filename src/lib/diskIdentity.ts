/**
 * What a tab last read from, or wrote to, disk: the file's modification time
 * and size as stat reported them then, and a hash of the text itself.
 *
 * A modification time alone does not identify a file's content: `cp -p`,
 * `rsync -t`, `touch -r` and archive extraction all write new bytes while
 * keeping (or lowering) the time. So any difference in time or size is a
 * change, and when both look unchanged the file is re-read and hashed.
 */
export interface DiskIdentity {
  mtimeMs: number;
  size: number;
  hash: string;
}

export interface DiskStat {
  exists: boolean;
  readable?: boolean;
  mtimeMs: number;
  size: number;
}

/**
 * A file's text without its byte-order mark, and the mark to write back. Monaco
 * drops a mark from the text it is given, so a tab that kept it in `content`
 * would differ from its own editor: typing would lose the mark, and showing the
 * tab again would type it into line 1. Everything that opens or reloads a file
 * goes through this; only `withMark` text is hashed or written.
 */
export function splitMark(text: string): { content: string; mark: string } {
  const mark = /^\uFEFF*/.exec(text)![0];
  return { content: text.slice(mark.length), mark };
}
export const withMark = (tab: { content: string; mark?: string }): string => (tab.mark ?? "") + tab.content;

/** SHA-256 of the text's UTF-8 bytes, as hex: the bytes `read_file` read and `overwrite_file` writes. */
export async function contentHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function identityOf(text: string, stat: Pick<DiskStat, "mtimeMs" | "size"> | undefined): Promise<DiskIdentity> {
  return { mtimeMs: stat?.mtimeMs ?? 0, size: stat?.size ?? 0, hash: await contentHash(text) };
}

/** The cheap check: stat alone shows the file changed (a different time, earlier or later, or size). */
export function statChanged(synced: DiskIdentity, stat: DiskStat): boolean {
  return stat.mtimeMs !== synced.mtimeMs || stat.size !== synced.size;
}

/**
 * Has the existing file at `stat` changed since `synced`? Stat first; only when
 * it looks unchanged is the file read (`read`) and its hash compared.
 */
export async function diskChanged(synced: DiskIdentity, stat: DiskStat, read: () => Promise<string>): Promise<boolean> {
  if (statChanged(synced, stat)) return true;
  return (await contentHash(await read())) !== synced.hash;
}

export interface DiskCheck {
  diskState: "inSync" | "deleted" | "newer";
  /** The file's text, when it was read and differs from what the tab last synced. */
  text?: string;
  /** The identity of what is on disk now, when it was read. */
  identity?: DiskIdentity;
}

/**
 * A tab's disk state from a fresh stat, decided by content whenever the file
 * is read. A stat that differs is always confirmed by reading, so a file
 * restored to the synced text is in sync again (its new time and size are
 * adopted). A stat that looks unchanged is read only with `verifySame`.
 * A file that exists but cannot be read is neither deleted nor changed.
 */
export async function checkDisk(synced: DiskIdentity, stat: DiskStat, read: () => Promise<string>, verifySame: boolean): Promise<DiskCheck> {
  if (!stat.exists) return { diskState: "deleted" };
  if (stat.readable === false) return { diskState: "inSync" };
  const changed = statChanged(synced, stat);
  if (!changed && !verifySame) return { diskState: "inSync" };
  let text: string;
  try { text = await read(); } catch { return { diskState: changed ? "newer" : "inSync" }; }
  const identity = { mtimeMs: stat.mtimeMs, size: stat.size, hash: await contentHash(text) };
  if (identity.hash === synced.hash) return changed ? { diskState: "inSync", identity } : { diskState: "inSync" };
  return { diskState: "newer", text, identity };
}
