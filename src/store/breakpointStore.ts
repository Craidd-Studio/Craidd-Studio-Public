import { create } from "zustand";

/** `scope` is a stable linked instance identity, or {@link ALL_INSTANCES}. */
export interface Breakpoint { file: string; line: number; scope: string; condition?: string | null }

export const ALL_INSTANCES = "all";

/** The session a breakpoint action addresses, and the solution's open sessions. */
export interface BreakpointTarget { instanceId: string | null; linkedIds: string[] }

const sameDefinition = (a: Breakpoint, b: Breakpoint) => a.file === b.file && a.line === b.line && a.scope === b.scope;

/** Definitions are solution-wide; each is keyed by file, line and owning instance. */
export function normalizeBreakpoints(points: Breakpoint[]): Breakpoint[] {
  const result: Breakpoint[] = [];
  for (const point of points) {
    const next = { file: point.file, line: point.line, scope: point.scope?.trim() || ALL_INSTANCES,
      condition: point.condition?.trim() || null };
    if (!result.some((item) => sameDefinition(item, next))) result.push(next);
  }
  return result;
}

/** Whether the debugger of `instanceId` activates this definition. */
export function activeIn(point: Breakpoint, instanceId: string | null): boolean {
  return point.scope === ALL_INSTANCES || (instanceId !== null && point.scope === instanceId);
}

/** The definition at a line that the target session activates, preferring its own. */
export function activeAt(points: Breakpoint[], file: string, line: number, instanceId: string | null): Breakpoint | undefined {
  const here = points.filter((point) => point.file === file && point.line === line);
  return here.find((point) => instanceId !== null && point.scope === instanceId)
    ?? here.find((point) => point.scope === ALL_INSTANCES);
}

/**
 * Toggle the red breakpoint for one session. A lone window has no sibling to
 * isolate from, so it creates an All instances definition that survives a
 * fresh reopen (which mints a new instance identity). With several linked
 * sessions, it creates a definition owned by the target session only.
 * Removing an All instances definition from one session keeps it for the
 * other open sessions.
 */
export function toggleFor(points: Breakpoint[], file: string, line: number, target: BreakpointTarget): Breakpoint[] {
  const { instanceId } = target;
  const others = [...new Set(target.linkedIds)].filter((id) => id && id !== instanceId);
  const at = (scope: string) => points.some((point) => point.file === file && point.line === line && point.scope === scope);
  const without = (scope: string) => points.filter((point) => point.file !== file || point.line !== line || point.scope !== scope);
  if (instanceId && at(instanceId)) return without(instanceId);
  if (at(ALL_INSTANCES)) {
    const shared = points.find((point) => point.file === file && point.line === line && point.scope === ALL_INSTANCES)!;
    if (!instanceId) return without(ALL_INSTANCES);
    return [...without(ALL_INSTANCES), ...others.filter((id) => !at(id))
      .map((scope) => ({ file, line, scope, condition: shared.condition ?? null }))];
  }
  const scope = instanceId && others.length > 0 ? instanceId : ALL_INSTANCES;
  return [...points, { file, line, scope, condition: null }];
}

interface BreakpointState {
  solutionPath: string | null;
  points: Breakpoint[];
  load: (solutionPath: string | null) => Promise<void>;
  toggle: (file: string, line: number, target: BreakpointTarget) => Promise<void>;
  setCondition: (file: string, line: number, condition: string, instanceId: string | null) => Promise<void>;
  /** Remove one definition; without `scope`, every definition at the line. */
  remove: (file: string, line: number, scope?: string) => Promise<void>;
  setScope: (file: string, line: number, from: string, to: string) => Promise<void>;
  moveLines: (file: string, moves: { from: number; to: number }[]) => Promise<void>;
  movePath: (oldPath: string, newPath: string) => Promise<void>;
}

async function persist(solutionPath: string, points: Breakpoint[]) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("save_breakpoints", { solutionPath, breakpoints: points });
}

export const useBreakpoints = create<BreakpointState>((set, get) => {
  const commit = async (next: Breakpoint[]) => {
    const { solutionPath, points } = get();
    if (!solutionPath) return;
    set({ points: next });
    try { await persist(solutionPath, next); } catch (error) { set({ points }); throw error; }
  };
  return {
    solutionPath: null,
    points: [],
    load: async (solutionPath) => {
      if (!solutionPath) { set({ solutionPath: null, points: [] }); return; }
      const { invoke } = await import("@tauri-apps/api/core");
      const points = normalizeBreakpoints(await invoke<Breakpoint[]>("load_breakpoints", { solutionPath }));
      set({ solutionPath, points });
    },
    toggle: async (file, line, target) => {
      if (!get().solutionPath) return;
      await commit(toggleFor(get().points, file, line, target));
    },
    setCondition: async (file, line, condition, instanceId) => {
      const { points, solutionPath } = get();
      if (!solutionPath) return;
      const red = activeAt(points, file, line, instanceId);
      if (!red) throw new Error("Add the red breakpoint first");
      await commit(points.map((point) => sameDefinition(point, red) ? { ...point, condition: condition.trim() || null } : point));
    },
    remove: async (file, line, scope) => {
      if (!get().solutionPath) return;
      await commit(get().points.filter((point) => point.file !== file || point.line !== line
        || (scope !== undefined && point.scope !== scope)));
    },
    setScope: async (file, line, from, to) => {
      const { points, solutionPath } = get();
      if (!solutionPath || from === to) return;
      await commit(normalizeBreakpoints(points.map((point) => point.file === file && point.line === line && point.scope === from
        ? { ...point, scope: to } : point)));
    },
    moveLines: async (file, moves) => {
      const { solutionPath, points } = get();
      if (!solutionPath || moves.length === 0) return;
      const byLine = new Map(moves.map((move) => [move.from, move.to]));
      const next = normalizeBreakpoints(points.map((point) => point.file === file && byLine.has(point.line)
        ? { ...point, line: byLine.get(point.line)! } : point));
      if (next.length === points.length && next.every((point, index) => point.line === points[index].line)) return;
      await commit(next);
    },
    movePath: async (oldPath, newPath) => {
      const { solutionPath, points } = get();
      if (!solutionPath) return;
      const next = normalizeBreakpoints(points.map((point) => point.file === oldPath || point.file.startsWith(oldPath + "/")
        ? { ...point, file: newPath + point.file.slice(oldPath.length) } : point));
      if (next.length === points.length && next.every((point, index) => point.file === points[index].file)) return;
      await commit(next);
    },
  };
});

export async function listenForBreakpointChanges(): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ solutionPath: string; breakpoints: Breakpoint[] }>("craidd:breakpoints-changed", (event) => {
    const current = useBreakpoints.getState().solutionPath;
    if (current === event.payload.solutionPath) {
      useBreakpoints.setState({ points: normalizeBreakpoints(event.payload.breakpoints) });
    }
  });
}
