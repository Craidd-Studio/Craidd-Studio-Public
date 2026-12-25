import type { LspRange } from "./protocol.ts";

/**
 * Project-wide rename (S4-7c), without Monaco or Tauri so it can be tested. The backend checks and writes files that
 * are not open; files that are open are edited in the editor, where Undo works, and are not saved. Nothing changes
 * before `apply`, and a rename that cannot be finished is taken back.
 */

const RESERVED = new Set(`break case catch class const continue debugger default delete do else enum export extends false finally for
  function if import in instanceof new null return super switch this throw true try typeof var void while with
  implements interface let package private protected public static yield await arguments eval undefined
  any unknown never string number boolean object symbol bigint`.split(/\s+/));
const NAME = /^#?[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u;

/** Why `name` cannot replace `old`; null when it can. The server accepts anything, "not valid" included. */
export function nameProblem(old: string, name: string): string | null {
  if (!name) return "Type a new name.";
  if (name === old) return "That is already its name.";
  if (!NAME.test(name)) return `"${name}" is not a valid name. Use letters, digits, _ and $, and do not start with a digit.`;
  if (RESERVED.has(name)) return `"${name}" is a reserved word or a built-in type.`;
  if (old.startsWith("#") !== name.startsWith("#")) return old.startsWith("#") ? "A private name must keep its #." : "Only private names start with #.";
  return null;
}

/** Quoted property names and module paths are not names Craidd renames. */
export const isName = (text: string): boolean => NAME.test(text);

export interface PlanFile {
  path: string; name: string; count: number;
  /** The tab that has the file open; null when it is not. */
  tab: string | null;
  edits: { range: LspRange; newText: string }[];
  hash: string; hasNewName: boolean;
}
export interface RenamePlan { ticket: number; files: PlanFile[]; notes: string[]; stamps: string[] }
export interface RenameTarget { fileId: string; session: number; line: number; character: number; old: string }
export interface RenameTab { fileId: string; name: string; dirty: boolean; inSync: boolean; readOnly: boolean }

export interface RenameHost {
  /** The window's open files in this server's languages. */
  tabs(): RenameTab[];
  /** Reload clean tabs that changed on disk, and give the server every tab of this project. */
  settle(target: RenameTarget): Promise<void>;
  onServer(fileId: string, session: number): boolean;
  /** Epoch and version of the open text, to notice any change. */
  stamp(fileId: string): string;
  /** Rejects with the reason when there is no answer. */
  ask(target: RenameTarget, name: string): Promise<Omit<RenamePlan, "stamps">>;
  text(fileId: string): string;
  textAt(fileId: string, range: LspRange): string;
  /** One undo step; returns the edits that take it back. */
  edit(fileId: string, edits: PlanFile["edits"]): PlanFile["edits"];
  undo(fileId: string): void;
  /** Tell the other windows what is unsaved: from then on this window cannot be hidden. */
  publish(): Promise<void>;
  write(ticket: number, revert: boolean): Promise<void>;
}

export interface Applied {
  ticket: number; old: string; name: string; edits: number;
  /** Files changed on disk, and files changed in the editor. */
  written: number; open: { fileId: string; before: string; after: string; back: PlanFile["edits"] }[];
}

const base = (path: string) => path.split("/").pop() ?? path;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The files this rename would change, or a rejection naming what stops it. Changes nothing. */
export async function planRename(host: RenameHost, target: RenameTarget, name: string): Promise<RenamePlan> {
  await host.settle(target);
  // The server would answer from the disk for these, and miss or misplace what was typed.
  const unseen = host.tabs().find((tab) => tab.dirty && !tab.readOnly && !host.onServer(tab.fileId, target.session));
  if (unseen) throw new Error(`${unseen.name} has unsaved changes that the language server cannot see. Save it first.`);
  // A tab reloaded while the dialog was open may have moved the name away from where F2 was pressed.
  const { line, character, old } = target;
  if (!host.textAt(target.fileId, { start: { line, character: Math.max(0, character - old.length) }, end: { line, character: character + old.length } }).includes(old)) {
    throw new Error(`${base(target.fileId)} has changed, and "${old}" is no longer where you pressed F2. Close this and press F2 on it again.`);
  }
  const stamps = () => host.tabs().map((tab) => `${tab.fileId} ${host.stamp(tab.fileId)}`);
  const before = stamps();
  const plan = await host.ask(target, name);
  if (stamps().join("\n") !== before.join("\n")) throw new Error("A file changed while the language server was working. Try again.");
  const tabs = new Map(host.tabs().map((tab) => [tab.fileId, tab]));
  for (const file of plan.files) {
    if (file.tab === null) continue;
    const tab = tabs.get(file.tab);
    if (!tab || tab.readOnly) throw new Error(`${file.name} is open read-only.`);
    if (!tab.inSync) throw new Error(`${file.name} has changed on disk since you opened or edited it. Reload or save it first.`);
    if (file.edits.some((edit) => host.textAt(tab.fileId, edit.range) !== target.old)) {
      throw new Error(`${file.name} is not what the language server has. Wait a moment and try again.`);
    }
    if (/\.[cm]?jsx?$/.test(file.path) && file.edits.some((edit) => isExportsMember(host, tab.fileId, edit.range))) {
      throw new Error(`"${target.old}" is exported with "exports.${target.old} = …" in ${base(file.name)}. The language server does not find its uses in other files, so renaming it could break them. Nothing was changed.`);
    }
    file.hasNewName = new RegExp(`(?<![\\p{ID_Continue}$])${name.replace(/\$/g, "\\$")}(?![\\p{ID_Continue}$])`, "u").test(host.text(tab.fileId));
  }
  const touched = new Set(plan.files.map((file) => file.tab));
  const notes = [...plan.notes];
  const taken = plan.files.filter((file) => file.hasNewName).map((file) => base(file.name));
  if (taken.length > 0) notes.push(`"${name}" is already used in ${taken.slice(0, 3).join(", ")}${taken.length > 3 ? ` and ${taken.length - 3} more` : ""}. Check that the two do not clash.`);
  return { ...plan, notes, stamps: before.filter((stamp) => touched.has(stamp.slice(0, stamp.lastIndexOf(" ")))) };
}

/** Spaces, line ends and comments, which may stand between any two parts of `exports.name = …`. */
const BETWEEN = String.raw`(?:\s|//[^\n]*\n|/\*(?:[^*]|\*(?!/))*\*/)*`;
const BEFORE_MEMBER = new RegExp(String.raw`(^|[^.\w$])(module${BETWEEN}\.${BETWEEN})?exports${BETWEEN}\.${BETWEEN}$`);
const BEFORE_VALUE = new RegExp(String.raw`^${BETWEEN}=(?!=)`);

/** The left side of `exports.name = …`, however it is laid out. */
function isExportsMember(host: RenameHost, fileId: string, { start, end }: LspRange): boolean {
  return BEFORE_VALUE.test(host.textAt(fileId, { start: end, end: { line: 2 ** 30, character: 0 } }))
    && BEFORE_MEMBER.test(host.textAt(fileId, { start: { line: 0, character: 0 }, end: start }));
}

const identity = (plan: RenamePlan) => JSON.stringify([plan.files, plan.stamps]);

/**
 * Apply what the user was shown. The question is asked again first, and a different answer is returned to be shown
 * instead of applied. Rejects with every file as it was, or with the names of those that are not.
 */
export async function applyRename(host: RenameHost, target: RenameTarget, name: string, shown: RenamePlan): Promise<{ applied: Applied } | { changed: RenamePlan }> {
  const plan = await planRename(host, target, name);
  if (identity(plan) !== identity(shown)) return { changed: plan };
  // No waiting from here to the last edit, so nothing can come between the check and the edits.
  if (plan.stamps.some((stamp) => host.stamp(stamp.slice(0, stamp.lastIndexOf(" "))) !== stamp.slice(stamp.lastIndexOf(" ") + 1))) return { changed: plan };
  const open: Applied["open"] = [];
  const written = plan.files.filter((file) => file.tab === null).length;
  try {
    for (const file of plan.files) {
      if (file.tab === null) continue;
      const before = host.text(file.tab);
      const back = host.edit(file.tab, file.edits);
      open.push({ fileId: file.tab, before, after: host.text(file.tab), back });
    }
    if (written > 0) {
      // Unsaved edits keep this window from being hidden halfway, which would lose them.
      if (open.length > 0) await host.publish();
      await host.write(plan.ticket, false);
    }
  } catch (error) { throw new Error(message(error) + takeBack(host, open)); }
  return { applied: { ticket: plan.ticket, old: target.old, name, written, open, edits: plan.files.reduce((n, file) => n + file.count, 0) } };
}

/** Undo this call's own edits; says which files that failed for. */
function takeBack(host: RenameHost, open: { fileId: string; before: string }[]): string {
  const stuck = open.filter((file) => {
    try { host.undo(file.fileId); return host.text(file.fileId) !== file.before; } catch { return true; }
  });
  return stuck.length > 0 ? ` These open files still have the new name: ${stuck.map((file) => base(file.fileId)).join(", ")}.` : "";
}

/** Put every file back. Refuses, changing nothing, when one has been changed since. A file already undone is left alone. */
export async function revertRename(host: RenameHost, applied: Applied): Promise<void> {
  const tabs = new Set(host.tabs().map((tab) => tab.fileId));
  const todo = [];
  for (const file of applied.open) {
    if (!tabs.has(file.fileId)) throw new Error(`${base(file.fileId)} has been closed. Open it and try again.`);
    const text = host.text(file.fileId);
    if (text === file.before) continue;
    if (text !== file.after) throw new Error(`${base(file.fileId)} has changed since the rename, so nothing was reverted.`);
    todo.push({ fileId: file.fileId, before: text, back: file.back });
  }
  const done: typeof todo = [];
  try {
    for (const file of todo) { host.edit(file.fileId, file.back); done.push(file); }
    if (applied.written > 0) await host.write(applied.ticket, true);
  } catch (error) { throw new Error(message(error) + takeBack(host, done)); }
}
