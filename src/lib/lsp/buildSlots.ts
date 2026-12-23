/**
 * Stage 2 (S2-12): the frontend owns the selected configuration, so it passes each C/C++ project's CMake build slot
 * to `lsp_attach`. The backend only checks that the directory stays within the slot's working directory.
 * Pure: the caller supplies the spec resolver (`resolveSpec` in the build store).
 */

export interface BuildSlot { target: string; cwd: string; args: string[] }

interface ConfigLike { name: string; kind: string; target: string; method?: string; origin?: string; bestFit?: boolean }
interface ProjectLike { path: string; language?: string | null }
interface SolutionLike { projects: ProjectLike[]; configs?: ConfigLike[]; inferredConfigs?: ConfigLike[] }
interface SpecLike { program: string; args: string[]; cwd: string }

/** The project languages whose server reads a build tree. */
const BUILD_TREE_LANGUAGES = new Set(["cpp"]);

const isCmakeBuild = (spec: SpecLike | null): spec is SpecLike =>
  spec !== null && (spec.program.split("/").pop() === "cmake") && spec.args[0] === "--build" && typeof spec.args[1] === "string";

/**
 * One slot per C/C++ project: the selected Build configuration when it targets that project, otherwise the project's
 * own CMake Build configuration (a user one before an inferred one). A project with no CMake slot gets none, and the
 * adapter then falls back to clangd's own search.
 */
export function buildSlots<C extends ConfigLike>(solution: SolutionLike & { configs?: C[]; inferredConfigs?: C[] }, selectedBuild: string | null,
  resolve: (config: C) => SpecLike | null): BuildSlot[] {
  const all = [...(solution.inferredConfigs ?? []), ...(solution.configs ?? [])] as C[];
  const builds = all.filter((c) => c.kind === "build" && !c.bestFit);
  const slots: BuildSlot[] = [];
  for (const project of solution.projects) {
    if (!project.language || !BUILD_TREE_LANGUAGES.has(project.language)) continue;
    const mine = builds.filter((c) => c.target === project.path);
    const ordered = [
      ...mine.filter((c) => c.name === selectedBuild),
      ...mine.filter((c) => c.name !== selectedBuild && c.origin === "user"),
      ...mine.filter((c) => c.name !== selectedBuild && c.origin !== "user"),
    ];
    for (const config of ordered) {
      const spec = resolve(config);
      if (isCmakeBuild(spec)) { slots.push({ target: project.path, cwd: spec.cwd, args: [...spec.args] }); break; }
    }
  }
  return slots;
}
