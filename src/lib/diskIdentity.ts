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

/**
 * A tab's disk state from a fresh stat. With `read`, a stat that looks
 * unchanged is confirmed by content; without it, only the stat is compared.
 * A file that exists but cannot be read is neither deleted nor changed.
 */
export async function diskStateOf(synced: DiskIdentity, stat: DiskStat, read: (() => Promise<string>) | null): Promise<"inSync" | "deleted" | "newer"> {
  if (!stat.exists) return "deleted";
  if (stat.readable === false) return "inSync";
  if (statChanged(synced, stat)) return "newer";
  if (!read) return "inSync";
  try { return (await contentHash(await read())) === synced.hash ? "inSync" : "newer"; }
  catch { return "inSync"; }
}
