import { useMemo, useState } from "react";
import { confirmAction } from "../../../lib/confirmAction";
import { useSolution } from "../../../store/solutionStore";
import { choicesForConfig, selectConfiguration } from "../../../store/buildStore";
import type { ConfigEntry } from "../../../types/project";
import ConfigurationForm from "./ConfigurationForm";
import SectionRail, { type SectionId } from "./SectionRail";
import ToolchainConfigurationDialog from "../ToolchainConfigurationDialog";
import { applyLinkedStartupSetup, cloneStartupConfig, detectLinkedStartupSuggestions, renameConfigurationReferences, type LinkedStartupSuggestion } from "../../../lib/linkedStartup";
import LinkedStartupWizard, { type StartupSetup } from "./LinkedStartupWizard";

interface Props { onClose: () => void; initialStartupSetup?: boolean; }
type Row = { key: string; entry?: ConfigEntry; label?: string };
const actionClass = "px-2 py-1 rounded text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white disabled:text-zinc-700 disabled:cursor-default";
const clone = cloneStartupConfig;

export default function ConfigurationsDialog({ onClose, initialStartupSetup = false }: Props) {
  const solution = useSolution((s) => s.solution);
  const saveConfigurations = useSolution((s) => s.saveConfigurations);
  const [section, setSection] = useState<SectionId>("build");
  const [toolchainProjectPath, setToolchainProjectPath] = useState<string | null>(null);
  const [toolchainDirty, setToolchainDirty] = useState(false);
  const [toolchainSaved, setToolchainSaved] = useState(false);
  const [drafts, setDrafts] = useState<ConfigEntry[]>(() => solution?.configs.map(clone) ?? []);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [defaultName, setDefaultName] = useState<string | undefined>(solution?.defaultConfig);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startupWizard, setStartupWizard] = useState<LinkedStartupSuggestion | null>(() => initialStartupSetup && solution
    ? detectLinkedStartupSuggestions(solution, [...solution.inferredConfigs, ...solution.configs])[0] ?? null : null);
  const projects = solution?.projects ?? [];
  const toolchainProject = projects.find((project) => project.path === toolchainProjectPath) ?? projects[0];
  const inferred = solution?.inferredConfigs ?? [];
  const allConfigs = [...inferred, ...drafts];
  const startupSuggestions = useMemo(() => solution ? detectLinkedStartupSuggestions(solution, allConfigs) : [], [solution, drafts]);
  const displayEntries = [
    ...inferred.filter((entry) => !entry.bestFit || entry.kind === "run").map((entry) => ({ key: `i:${entry.name}`, entry })),
    ...drafts.map((entry, index) => ({ key: `u:${index}`, entry })),
  ];
  const rows: Row[] = useMemo(() => {
    const result: Row[] = [];
    const addGroup = (label: string, entries: typeof displayEntries) => {
      if (!entries.length) return;
      result.push({ key: `header:${label}`, label });
      result.push(...entries);
    };
    addGroup("Power configurations", displayEntries.filter((row) => row.entry.bestFit || row.entry.slots));
    for (const project of projects) addGroup(project.name, displayEntries.filter((row) => !row.entry.bestFit && !row.entry.slots && row.entry.target === project.path));
    addGroup("Workspace commands", displayEntries.filter((row) => !row.entry.bestFit && !row.entry.slots && row.entry.target === "."));
    addGroup("Unmatched targets", displayEntries.filter((row) => !row.entry.bestFit && !row.entry.slots && row.entry.target !== "." && !projects.some((p) => p.path === row.entry.target)));
    return result;
  }, [solution, drafts]);
  const selectedRow = displayEntries.find((row) => row.key === selectedKey) ?? displayEntries[0];
  const selected = selectedRow?.entry;
  const userIndex = selectedRow?.key.startsWith("u:") ? Number(selectedRow.key.slice(2)) : -1;
  const editable = userIndex >= 0;
  const uniqueName = (base: string) => {
    const names = new Set(allConfigs.map((entry) => entry.name.toLowerCase()));
    let name = base; let count = 2;
    while (names.has(name.toLowerCase())) name = `${base} ${count++}`;
    return name;
  };
  const markDirty = () => { setDirty(true); setError(null); };
  const append = (entry: ConfigEntry) => {
    setDrafts((previous) => [...previous, entry]);
    setSelectedKey(`u:${drafts.length}`);
    markDirty();
  };
  const addProject = () => append({ name: uniqueName("New Configuration"), kind: "run", target: projects[0]?.path ?? ".", method: "shell", command: "", origin: "user", profiles: [] });
  const addOrder = () => append({ name: uniqueName("New Build Order"), kind: "build", target: ".", method: "plan", origin: "user", profiles: [], order: { steps: [] } });
  const addComposition = () => append({ name: uniqueName("New Power Configuration"), kind: "run", target: ".", origin: "user", slots: {}, profiles: [] });
  const duplicate = () => {
    if (!selected || !solution) return;
    if (selected.bestFit) {
      const slots = choicesForConfig(solution, selected);
      append({ name: uniqueName(`${selected.name} Custom`), kind: "run", target: ".", origin: "user", slots: { build: slots.build ?? undefined, run: slots.run ?? undefined, debug: slots.debug ?? undefined }, profiles: [] });
    } else {
      const copy = clone(selected);
      copy.name = uniqueName(`${selected.name} Copy`);
      copy.origin = "user";
      copy.bestFit = false;
      copy.relatedProjects = [];
      append(copy);
    }
  };
  const change = (next: ConfigEntry) => {
    if (userIndex < 0) return;
    const oldName = drafts[userIndex].name;
    setDrafts((previous) => previous.map((entry, index) => renameConfigurationReferences(index === userIndex ? next : entry, oldName, next.name)));
    if (defaultName === oldName) setDefaultName(next.name);
    markDirty();
  };
  const remove = () => {
    if (userIndex < 0 || !selected) return;
    setDrafts((previous) => previous.filter((_, index) => index !== userIndex));
    if (defaultName === selected.name) setDefaultName(undefined);
    setSelectedKey(null);
    markDirty();
  };
  const applyStartupSuggestion = (setup: StartupSetup) => {
    if (!startupWizard) return;
    const result = applyLinkedStartupSetup(drafts, inferred, setup.serverNames, setup.clientNames,
      setup.serverPolicy, setup.clientPriority, startupWizard.baseUrl);
    setDrafts(result.configs);
    const index = result.configs.findIndex((entry) => entry.name === result.firstServerName);
    if (index >= 0) setSelectedKey(`u:${index}`);
    setStartupWizard(null);
    markDirty();
  };
  const close = async () => {
    if (!saving && (!(dirty || toolchainDirty) || await confirmAction("Discard unsaved configuration changes?", "Discard"))) onClose();
  };
  const selectSection = async (next: SectionId) => {
    if (section === "toolchain" && next !== "toolchain" && toolchainDirty && !await confirmAction("Discard unsaved toolchain changes?", "Discard")) return;
    if (next !== "toolchain") setToolchainDirty(false);
    if (next === "toolchain" && section !== "toolchain") setToolchainSaved(false);
    setSection(next);
  };
  const selectToolchainProject = async (path: string) => {
    if (toolchainDirty && !await confirmAction("Discard unsaved toolchain changes?", "Discard")) return;
    setToolchainDirty(false);
    setToolchainSaved(false);
    setToolchainProjectPath(path);
  };
  const validate = (): string | null => {
    const names = new Set(inferred.map((entry) => entry.name.toLowerCase()));
    for (const entry of drafts) {
      const name = entry.name.trim();
      if (!name) return "Every configuration needs a name.";
      if (entry.name !== name) return `${name}: remove leading or trailing spaces from the name.`;
      if (names.has(name.toLowerCase())) return `Duplicate configuration name: ${name}`;
      names.add(name.toLowerCase());
      if (!entry.slots && entry.target !== "." && !projects.some((project) => project.path === entry.target)) return `${name}: choose an existing project.`;
      if (entry.slots) {
        if (!entry.slots.run && !entry.slots.build && !entry.slots.debug) return `${name}: choose at least one action slot.`;
        for (const kind of ["run", "build", "debug"] as const) {
          const ref = entry.slots[kind];
          if (ref && !allConfigs.some((candidate) => candidate.name === ref && candidate.kind === kind && !candidate.slots)) return `${name}: ${kind} references a missing configuration.`;
        }
      } else {
        const derived = entry.method === "cargo" || entry.method === "dotnet"
          || (entry.method === "cmake" && (entry.kind === "build" || entry.kind === "debug"));
        if (!entry.command?.trim() && !derived && entry.method !== "plan") return `${name}: add an executable command.`;
        if (entry.kind === "debug" && !["cargo", "dotnet", "cmake", "node"].includes(entry.method ?? "")) return `${name}: debugging requires a Cargo, .NET, CMake or Node configuration.`;
        if (entry.kind === "debug" && entry.method === "node" && !/^(\S*\/)?node\s/.test(entry.command?.trim() ?? "")) return `${name}: the command needs to start with node, such as node src/main.ts.`;
        if (entry.cwd && (entry.cwd.startsWith("/") || entry.cwd.split(/[\\/]/).includes(".."))) return `${name}: working directory must stay inside the solution.`;
      }
      if (entry.method === "plan" && (entry.kind !== "build" || !entry.order?.steps.length)) return `${name}: build orders need at least one step and kind Build.`;
      if (entry.order?.before && !allConfigs.some((candidate) => candidate.origin === "user" && candidate.kind === "build" && candidate.name === entry.order?.before)) return `${name}: choose a saved preparation build.`;
      for (const step of entry.order?.steps ?? []) {
        if (!allConfigs.some((candidate) => candidate.origin === "user" && candidate.kind === "build" && candidate.name === step.configuration)) return `${name}: step references a missing build.`;
        if (step.kind === "install" && !allConfigs.some((candidate) => candidate.origin === "user" && candidate.kind === "build" && candidate.name === step.destination)) return `${name}: choose an installation destination build.`;
      }
      const profileNames = new Set<string>();
      for (const profile of entry.profiles ?? []) {
        if (!profile.name.trim() || profile.name !== profile.name.trim() || profileNames.has(profile.name.toLowerCase())) return `${name}: profile names must be trimmed and unique.`;
        profileNames.add(profile.name.toLowerCase());
        if (profile.args.some((arg) => !arg.trim())) return `${name}: remove or fill empty arguments.`;
        if (Object.keys(profile.env).some((key) => !key.trim() || key.includes("="))) return `${name}: environment variable names must be filled in.`;
      }
      if (entry.defaultProfile && !profileNames.has(entry.defaultProfile.toLowerCase())) return `${name}: default profile is missing.`;
      if (entry.linked) {
        if (!Number.isInteger(entry.linked.priority) || entry.linked.priority < 1 || entry.linked.priority > 100) return `${name}: linked priority must be between 1 and 100.`;
        if (!Number.isInteger(entry.linked.timeoutMs) || entry.linked.timeoutMs < 100 || entry.linked.timeoutMs > 300_000) return `${name}: linked timeout must be between 100 and 300000 ms.`;
        if (entry.linked.readyUrl && !entry.linked.readyUrl.startsWith("http://")) return `${name}: readiness URL must start with http://.`;
      }
    }
    if (defaultName && !allConfigs.some((entry) => entry.name === defaultName)) return "The default configuration no longer exists.";
    return null;
  };
  const save = async () => {
    const message = validate();
    if (message) { setError(message); return; }
    setSaving(true); setError(null);
    try {
      await saveConfigurations(drafts.map(clone), defaultName);
      const nextSolution = useSolution.getState().solution;
      if (selected && nextSolution && allConfigs.some((entry) => entry.name === selected.name)) selectConfiguration(nextSolution, selected.name);
      setDirty(false); onClose();
    } catch (cause) { setError(String(cause)); }
    finally { setSaving(false); }
  };

  return <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/60" onClick={close}>
    <div role="dialog" aria-modal="true" aria-label="Configurations" onClick={(event) => event.stopPropagation()} className="w-[min(980px,calc(100vw-32px))] h-[min(680px,calc(100vh-32px))] bg-zinc-900 border border-zinc-700 rounded-lg shadow-2xl overflow-hidden flex flex-col">
      <div className="px-4 py-3 border-b border-zinc-800 flex items-center gap-3 shrink-0"><span className="text-sm text-zinc-100 font-medium">Configurations</span><span className="text-[11px] text-zinc-500 max-[700px]:hidden">Inferred starting points and your saved configurations</span><button type="button" aria-label="Close" className="ml-auto text-zinc-400 hover:text-white" onClick={close}>×</button></div>
      <div className="flex-1 min-h-0 flex max-[850px]:flex-col">
        <SectionRail active={section} onSelect={selectSection} buildDirty={dirty} />
        {section === "build" ? <div className="flex-1 min-w-0 min-h-0 flex max-[700px]:flex-col">
        <div className="w-[260px] shrink-0 border-r border-zinc-800 flex flex-col min-h-0 max-[700px]:w-full max-[700px]:h-[35%] max-[700px]:border-r-0 max-[700px]:border-b">
          <div className="px-2 py-2 border-b border-zinc-800 flex gap-1 flex-wrap"><button type="button" className={actionClass} onClick={addProject}>+ Configuration</button><button type="button" className={actionClass} onClick={addComposition} title="Choose Build, Run, and Debug configurations for one toolbar preset">+ Power</button><button type="button" className={actionClass} onClick={addOrder}>+ Build order</button></div>
          {startupSuggestions.map((suggestion) => <div key={`${suggestion.serverProjectPath}:${suggestion.baseUrl}`} className="mx-2 mt-2 rounded border border-amber-700/50 bg-amber-950/20 p-2 text-[11px] text-amber-100"><div className="font-medium">Suggested startup order</div><div className="mt-1 text-amber-200/70">{suggestion.serverProjectName} and {suggestion.clientProjectNames.join(", ")} reference {suggestion.baseUrl}.</div><button type="button" className="mt-2 text-amber-300 hover:text-amber-100" onClick={() => setStartupWizard(suggestion)}>Review setup →</button></div>)}
          <div className="flex-1 overflow-y-auto scroll-thin py-2">{rows.length === 0 && <p className="px-4 text-[12px] text-zinc-500">No configurations yet. Create one above.</p>}{rows.map((row) => row.label ? <div key={row.key} className="px-4 pt-3 pb-1 text-[10px] uppercase tracking-wider text-zinc-500">{row.label}</div> : <button key={row.key} type="button" onClick={() => setSelectedKey(row.key)} className={"w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12px] border-l-2 " + (selectedRow?.key === row.key ? "border-blue-500 bg-blue-950/40 text-zinc-100" : "border-transparent text-zinc-300 hover:bg-zinc-800")}><span className="truncate flex-1">{row.entry?.name}</span>{row.entry?.origin === "inferred" && <span className="text-[9px] text-zinc-500">auto</span>}{row.entry?.name === defaultName && <span title="Default" className="text-amber-400">★</span>}</button>)}</div>
          <div className="px-2 py-2 border-t border-zinc-800 flex gap-1 flex-wrap"><button type="button" disabled={!selected} className={actionClass} onClick={duplicate}>{editable ? "Duplicate" : "Customize"}</button><button type="button" disabled={!editable} className={actionClass} onClick={remove}>Delete</button><button type="button" disabled={!selected || selected.name === defaultName} className={actionClass} onClick={() => { setDefaultName(selected?.name); markDirty(); }}>Set default</button></div>
        </div>
        <div className="flex-1 min-w-0 flex flex-col">{selected && solution ? <ConfigurationForm config={selected} projects={projects} allConfigs={allConfigs} solution={solution} editable={editable} onChange={change} /> : <div className="flex-1 flex items-center justify-center text-[12px] text-zinc-500">Select or create a configuration.</div>}</div>
        </div> : section === "toolchain" ? <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center gap-3 text-[12px] text-zinc-400">
            <label htmlFor="configuration-toolchain-project">Project</label>
            <select id="configuration-toolchain-project" value={toolchainProject?.path ?? ""} onChange={(event) => selectToolchainProject(event.target.value)} className="min-w-0 max-w-[280px] rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-200">
              {projects.map((project) => <option key={project.path} value={project.path}>{project.name}</option>)}
            </select>
            {toolchainSaved && <span role="status" className="text-green-400">Saved</span>}
          </div>
          {toolchainProject ? <ToolchainConfigurationDialog key={toolchainProject.path} embedded project={toolchainProject} onDirtyChange={(value) => { setToolchainDirty(value); if (value) setToolchainSaved(false); }} onSaved={() => { setToolchainDirty(false); setToolchainSaved(true); }} onClose={async () => { if (toolchainDirty && !await confirmAction("Discard unsaved toolchain changes?", "Discard")) return; setToolchainDirty(false); setSection("build"); }} /> : <div className="flex-1 flex items-center justify-center text-[12px] text-zinc-500">Add a project to configure its toolchain.</div>}
        </div> : <div className="flex-1 min-w-0 flex items-center justify-center px-6 text-center text-[12px] text-zinc-500">This workspace section is planned; the Build Configuration editor remains available.</div>}
      </div>
      {section === "build" && <div className="px-4 py-2 border-t border-zinc-800 flex items-center gap-2 min-h-11"><span role="alert" className="text-[11px] text-red-400 truncate flex-1" title={error ?? undefined}>{error ?? (dirty ? "Unsaved changes" : "")}</span><button type="button" onClick={close} className={actionClass}>Cancel</button><button type="button" disabled={!dirty || saving} onClick={() => void save()} className="px-3 py-1.5 rounded bg-blue-700 text-white text-[12px] hover:bg-blue-600 disabled:bg-zinc-800 disabled:text-zinc-500">{saving ? "Saving…" : "Save"}</button></div>}
    </div>
    {startupWizard && <LinkedStartupWizard key={`${startupWizard.serverProjectPath}:${startupWizard.baseUrl}`} suggestion={startupWizard} configs={allConfigs} onCancel={() => setStartupWizard(null)} onApply={applyStartupSuggestion} />}
  </div>;
}
