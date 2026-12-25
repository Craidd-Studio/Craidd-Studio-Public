/** ◇ How often open files are checked for edits made by other programs. */
export const OUTSIDE_EDIT_CHECK_MS = 2000;

/**
 * Calls `check` about every `every` ms while `visible()`. The next call is only scheduled when the last one has
 * finished, so a slow disk never piles them up. Returns the function that stops it.
 */
export function watchOutsideEdits(check: () => Promise<unknown>, visible: () => boolean, every = OUTSIDE_EDIT_CHECK_MS): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const next = () => { if (!stopped) timer = setTimeout(() => { void run(); }, every); };
  const run = async () => {
    try { if (visible()) await check(); } catch { /* the next check tries again */ } finally { next(); }
  };
  next();
  return () => { stopped = true; clearTimeout(timer); };
}
