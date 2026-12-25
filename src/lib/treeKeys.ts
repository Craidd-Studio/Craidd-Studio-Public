import type { FocusEvent, KeyboardEvent } from "react";

/** Attributes every row of a tree carries. Rows are found in the page in the order they are shown, whatever draws them. */
export const TREE_ROW = "[data-tree-row]";

export type TreeMove = { to: number } | "toggle" | "open" | null;

/** What a key does on row `at`. `level` rises by one or more inside a folder; `expanded` is undefined for a file. */
export function treeMove(key: string, rows: { level: number; expanded?: boolean }[], at: number): TreeMove {
  const row = rows[at];
  if (!row) return null;
  switch (key) {
    case "ArrowDown": return at + 1 < rows.length ? { to: at + 1 } : null;
    case "ArrowUp": return at > 0 ? { to: at - 1 } : null;
    case "Home": return { to: 0 };
    case "End": return { to: rows.length - 1 };
    case "Enter": case " ": return "open";
    case "ArrowRight":
      if (row.expanded === false) return "toggle";
      return row.expanded && rows[at + 1]?.level > row.level ? { to: at + 1 } : null;
    case "ArrowLeft": {
      if (row.expanded) return "toggle";
      for (let i = at - 1; i >= 0; i -= 1) if (rows[i].level < row.level) return { to: i };
      return null;
    }
    default: return null;
  }
}


/**
 * Keyboard access for a file tree: Tab reaches the tree once, the arrow keys, Home and End move between its rows,
 * Right and Left unfold and fold, Enter and Space do what a click does. Spread the result on the tree's container.
 */
export const treeKeys = (label: string) => ({
  role: "tree", "aria-label": label, tabIndex: 0,
  onFocus: (event: FocusEvent<HTMLElement>) => {
    const tree = event.currentTarget;
    // Reached with Tab. A click on the empty space below the rows moves nothing.
    if (event.target !== tree || !tree.matches(":focus-visible")) return;
    (tree.querySelector<HTMLElement>(`${TREE_ROW}[aria-selected='true']`) ?? tree.querySelector<HTMLElement>(TREE_ROW))?.focus();
  },
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
    const tree = event.currentTarget;
    const target = event.target as HTMLElement;
    // Not while a name is being typed, and not for a button inside the tree.
    if (!target.matches(TREE_ROW) || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.shiftKey) {
      // The tree itself is the previous Tab stop, and it would send the focus straight back.
      if (event.key === "Tab") { tree.tabIndex = -1; setTimeout(() => { tree.tabIndex = 0; }); }
      return;
    }
    const rows = [...tree.querySelectorAll<HTMLElement>(TREE_ROW)];
    const at = rows.indexOf(target);
    const move = treeMove(event.key, rows.map((row) => ({ level: Number(row.getAttribute("aria-level")),
      expanded: row.hasAttribute("aria-expanded") ? row.getAttribute("aria-expanded") === "true" : undefined })), at);
    if (!move) return;
    event.preventDefault();
    if (typeof move === "object") rows[move.to].focus();
    else rows[at].click();
  },
});
