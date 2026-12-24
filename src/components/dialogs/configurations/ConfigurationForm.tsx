import type { ConfigEntry, ConfigKind, CraiddProject, Profile } from "../../../types/project";
import { useEffect, useState } from "react";
import { choicesForConfig, resolveSpec } from "../../../store/buildStore";
import type { CraiddSolution } from "../../../types/project";
import BuildOrderEditor from "./BuildOrderEditor";

interface Props {
  config: ConfigEntry;
  projects: CraiddProject[];
  allConfigs: ConfigEntry[];
  solution: CraiddSolution;
  editable: boolean;
  onChange: (next: ConfigEntry) => void;
}

const inputClass = "w-full min-w-0 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[12px] text-zinc-100 outline-none focus:border-blue-500 disabled:border-zinc-800 disabled:text-zinc-500";
const kinds: ConfigKind[] = ["run", "build", "debug", "test"];
const methods = ["cargo", "npm", "node", "shell", "dotnet", "cmake", "python", "plan"];

interface DebugPrerequisite { configPath: string; command: string; cwd: string; url: string }

export default function ConfigurationForm({ config, projects, allConfigs, solution, editable, onChange }: Props) {
  const isComposition = !!config.slots || config.bestFit === true;
  const inferredSlots = config.bestFit ? choicesForConfig(solution, config) : null;
  const slots = config.slots ?? inferredSlots;
  const set = (patch: Partial<ConfigEntry>) => onChange({ ...config, ...patch });
  const profiles = config.profiles ?? [];
  const linked = config.linked ?? { priority: 50, timeoutMs: 30_000 };
  const debugConfig = isComposition ? allConfigs.find((item) => item.name === slots?.debug) : config;
  const debugCwd = debugConfig?.kind === "debug" && debugConfig.method === "cargo"
    ? resolveSpec(debugConfig, solution.root, solution, null)?.cwd : undefined;
  const [monoHelper,setMonoHelper]=useState<{available:boolean;reason?:string}|null>(null);
  useEffect(()=>{let alive=true;if(config.kind!=="run"||isComposition)return;import("@tauri-apps/api/core").then(({invoke})=>invoke<{available:boolean;reason?:string}>("perf_action",{request:{action:"monoHelperCapability"}})).then(v=>{if(alive)setMonoHelper(v);}).catch(e=>{if(alive)setMonoHelper({available:false,reason:String(e)});});return()=>{alive=false;};},[config.kind,isComposition]);
  const [prerequisite, setPrerequisite] = useState<{ cwd: string; value?: DebugPrerequisite | null; error?: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (debugCwd) {
      import("@tauri-apps/api/core").then(({ invoke }) => invoke<DebugPrerequisite | null>("describe_debug_prerequisites", { cwd: debugCwd }))
        .then((value) => { if (!cancelled) setPrerequisite({ cwd: debugCwd, value }); })
        .catch((error) => { if (!cancelled) setPrerequisite({ cwd: debugCwd, error: String(error) }); });
    }
    return () => { cancelled = true; };
  }, [debugCwd]);
  const preview = prerequisite?.cwd === debugCwd ? prerequisite : null;
  const updateProfile = (index: number, patch: Partial<Profile>) => {
    const next = profiles.map((profile, i) => i === index ? { ...profile, ...patch } : profile);
    set({ profiles: next });
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto scroll-thin">
      <div className="px-5 py-3 border-b border-zinc-800 flex items-center gap-2">
        <h2 className="text-sm text-zinc-100 font-medium truncate">{config.name || "New configuration"}</h2>
        <span className="text-[10px] uppercase text-zinc-500 border border-zinc-700 rounded px-1.5">{isComposition ? "power" : config.kind}</span>
        {config.origin === "inferred" && <span className="text-[10px] text-zinc-500 ml-auto">Inferred · customize to edit</span>}
      </div>
      <div className="px-5 py-4 space-y-3 max-w-[680px]">
        <Field label="Name"><input className={inputClass} value={config.name} disabled={!editable} onChange={(e) => set({ name: e.target.value })} /></Field>
        {isComposition ? (
          <>
            <p className="text-[11px] text-zinc-500">Choose the configuration each toolbar action uses. Empty slots disable that action.</p>
            {(["run", "build", "debug"] as const).map((kind) => {
              const current = slots?.[kind] ?? "";
              const candidates = allConfigs.filter((candidate) => !candidate.slots && candidate.kind === kind);
              return <Field key={kind} label={kind[0].toUpperCase() + kind.slice(1)}>
                <select className={inputClass} value={current} disabled={!editable} onChange={(e) => set({ slots: { ...config.slots, [kind]: e.target.value || undefined } })}>
                  <option value="">No {kind} action</option>
                  {candidates.map((candidate) => <option key={candidate.name} value={candidate.name}>{candidate.name} · {projects.find((p) => p.path === candidate.target)?.name ?? "workspace"}</option>)}
                </select>
              </Field>;
            })}
          </>
        ) : (
          <>
            <Field label="Kind"><select className={inputClass} value={config.kind} disabled={!editable} onChange={(e) => set({ kind: e.target.value as ConfigKind,embeddedMonoJitMap:e.target.value==="run"?config.embeddedMonoJitMap:false })}>{kinds.map((kind) => <option key={kind} value={kind}>{kind}</option>)}</select></Field>
            <Field label="Project"><select className={inputClass} value={config.target} disabled={!editable} onChange={(e) => set({ target: e.target.value })}><option value=".">Whole solution</option>{projects.map((project) => <option key={project.path} value={project.path}>{project.name}</option>)}</select></Field>
            <Field label="Method"><select className={inputClass} value={config.method ?? ""} disabled={!editable} onChange={(e) => set(e.target.value === "plan" ? { method: "plan", kind: "build", target: ".", order: { steps: [] }, command: undefined } : { method: e.target.value || undefined })}><option value="">Automatic</option>{methods.map((method) => <option key={method} value={method}>{method === "plan" ? "Build order" : method}</option>)}</select></Field>
            {config.method === "plan" ? <BuildOrderEditor config={config} configs={allConfigs} editable={editable} onChange={onChange} /> : <>
            <Field label="Command"><input className={inputClass + " font-mono"} value={config.command ?? ""} disabled={!editable} placeholder={config.method === "node" ? "node src/main.ts" : "Derived from method when empty"} onChange={(e) => set({ command: e.target.value || undefined })} /></Field>
            <Field label="Working directory"><input className={inputClass + " font-mono"} value={config.cwd ?? ""} disabled={!editable} placeholder="Project folder when empty" onChange={(e) => set({ cwd: e.target.value || undefined })} /></Field>
            <Field label="Before this action"><select className={inputClass} disabled={!editable} value={config.order?.before ?? ""}
              onChange={(event) => set({ order: event.target.value ? { before: event.target.value, steps: [] } : undefined })}>
              <option value="">No declared preparation</option>{allConfigs.filter((item) => item.origin === "user" && item.kind === "build" && !item.slots && item.name !== config.name)
                .map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select></Field>
            {config.order?.before && <p className="text-[11px] text-blue-300">Wait for {config.order.before} to succeed before this action. Applies to individual and linked launches.</p>}
            {config.kind==="run"&&<div className="pt-3 border-t border-zinc-800 space-y-2"><div className="text-[11px] uppercase tracking-wide text-zinc-500">Experimental profiling · launch only</div><label className="flex gap-2 text-[12px] text-zinc-300"><input aria-label="Write a JIT map for an embedded Mono runtime" type="checkbox" disabled={!editable||(!monoHelper?.available&&!config.embeddedMonoJitMap)} checked={!!config.embeddedMonoJitMap} onChange={e=>set({embeddedMonoJitMap:e.target.checked})}/>Write a JIT map for an embedded Mono runtime</label><p className="text-[11px] text-zinc-500">Off by default. Uses a bundled native helper for Linux x86_64 GNU hosts that dynamically resolve mono_jit_init_version. Startup methods may remain unnamed; missing callers are not recovered. Generated maps are retained. Attach does not inject a helper.</p>{monoHelper&&!monoHelper.available&&<p role="status" className="text-[11px] text-amber-400">Unavailable: {monoHelper.reason}</p>}</div>}
            <div className="pt-3 border-t border-zinc-800 space-y-2">
              <div className="text-[11px] uppercase tracking-wide text-zinc-500">Linked startup order</div>
              <p className="text-[11px] text-zinc-500">Start after these linked projects finish starting and pass their readiness checks. Projects must have a participating linked session.</p>
              {projects.filter((project) => project.path !== config.target && project.kind !== "library").map((project) => <label key={project.path} className="flex gap-2 text-[12px] text-zinc-300">
                <input type="checkbox" disabled={!editable} checked={linked.after?.includes(project.path) ?? false} onChange={(event) => set({ linked: { ...linked,
                  after: event.target.checked ? [...(linked.after ?? []), project.path] : linked.after?.filter((path) => path !== project.path) } })} />{project.name}
              </label>)}
              {linked.priority !== 50 && <details className="text-[11px] text-zinc-500"><summary>Legacy priority settings</summary><Field label="Priority"><input type="number" min={1} max={100} className={inputClass} value={linked.priority} disabled={!editable} onChange={(e) => set({ linked: { ...linked, priority: Number(e.target.value) } })} /></Field></details>}
              <Field label="Ready URL"><input className={inputClass + " font-mono"} value={linked.readyUrl ?? ""} disabled={!editable} placeholder="Optional, e.g. http://127.0.0.1:5087/api/health" onChange={(e) => set({ linked: { ...linked, readyUrl: e.target.value || undefined } })} /></Field>
              <Field label="Timeout (ms)"><input type="number" min={100} max={300000} className={inputClass} value={linked.timeoutMs} disabled={!editable} onChange={(e) => set({ linked: { ...linked, timeoutMs: Number(e.target.value) } })} /></Field>
            </div>
            </>}
            <div className="pt-3 border-t border-zinc-800">
              <div className="flex items-center gap-2 mb-3"><span className="text-[11px] uppercase tracking-wide text-zinc-500">Profiles</span><button type="button" disabled={!editable} className="ml-auto text-[11px] text-blue-400 disabled:text-zinc-700" onClick={() => set({ profiles: [...profiles, { name: `Profile ${profiles.length + 1}`, args: [], env: {} }] })}>+ Add profile</button></div>
              {profiles.length === 0 && <p className="text-[11px] text-zinc-600">No profiles. The command runs with its default arguments.</p>}
              {profiles.map((profile, index) => <div key={index} className="border border-zinc-800 rounded p-3 mb-2 space-y-2">
                <div className="flex gap-2"><input aria-label="Profile name" className={inputClass} value={profile.name} disabled={!editable} onChange={(e) => { const name = e.target.value; set({ profiles: profiles.map((item, i) => i === index ? { ...item, name } : item), defaultProfile: config.defaultProfile === profile.name ? name : config.defaultProfile }); }} /><button type="button" disabled={!editable} className="text-[11px] text-red-400 disabled:text-zinc-700" onClick={() => set({ profiles: profiles.filter((_, i) => i !== index), defaultProfile: config.defaultProfile === profile.name ? undefined : config.defaultProfile })}>Remove</button></div>
                <label className="flex items-center gap-2 text-[11px] text-zinc-400"><input type="radio" name="default-profile" checked={config.defaultProfile === profile.name} disabled={!editable} onChange={() => set({ defaultProfile: profile.name })} /> Default profile</label>
                <div className="space-y-1"><div className="text-[11px] text-zinc-500">Arguments</div>{profile.args.map((arg, argIndex) => <div key={argIndex} className="flex gap-1"><input aria-label={`Argument ${argIndex + 1}`} className={inputClass + " font-mono"} value={arg} disabled={!editable} onChange={(e) => updateProfile(index, { args: profile.args.map((item, i) => i === argIndex ? e.target.value : item) })} /><button type="button" disabled={!editable} className="text-zinc-500 disabled:text-zinc-700" onClick={() => updateProfile(index, { args: profile.args.filter((_, i) => i !== argIndex) })}>×</button></div>)}<button type="button" disabled={!editable} className="text-[11px] text-blue-400 disabled:text-zinc-700" onClick={() => updateProfile(index, { args: [...profile.args, ""] })}>+ Argument</button></div>
                <div className="space-y-1"><div className="text-[11px] text-zinc-500">Environment</div>{Object.entries(profile.env).map(([key, value], envIndex) => <div key={envIndex} className="flex gap-1"><input aria-label={`Variable name ${envIndex + 1}`} className={inputClass + " font-mono"} value={key} disabled={!editable} placeholder="KEY" onChange={(e) => { const pairs = Object.entries(profile.env); if (pairs.some(([name], i) => i !== envIndex && name === e.target.value)) return; pairs[envIndex] = [e.target.value, value]; updateProfile(index, { env: Object.fromEntries(pairs) }); }} /><input aria-label={`Variable value ${envIndex + 1}`} className={inputClass + " font-mono"} value={value} disabled={!editable} placeholder="Value" onChange={(e) => updateProfile(index, { env: { ...profile.env, [key]: e.target.value } })} /><button type="button" disabled={!editable} className="text-zinc-500 disabled:text-zinc-700" onClick={() => { const pairs = Object.entries(profile.env).filter((_, i) => i !== envIndex); updateProfile(index, { env: Object.fromEntries(pairs) }); }}>×</button></div>)}<button type="button" disabled={!editable || Object.prototype.hasOwnProperty.call(profile.env, "")} className="text-[11px] text-blue-400 disabled:text-zinc-700" onClick={() => updateProfile(index, { env: { ...profile.env, "": "" } })}>+ Variable</button></div>
              </div>)}
            </div>
          </>
        )}
        {debugCwd && <section className="rounded border border-blue-900 bg-blue-950/20 p-3 text-[11px] space-y-2" aria-label="Effective debug startup">
          <h3 className="text-blue-300 font-medium">Effective Debug startup · {debugConfig?.name}</h3>
          {debugConfig?.order?.before && <p>Preparation: wait for {debugConfig.order.before} to succeed.</p>}
          <p>Build a debuggable Rust executable, then launch it under LLDB. Debugger connection does not mean the application GUI is ready.</p>
          {!preview ? <p className="text-zinc-500">Checking declared framework prerequisites…</p>
            : preview.error ? <p className="text-amber-300">Could not read prerequisites: {preview.error}</p>
            : preview.value ? <>
              <p className="text-zinc-400 break-all">Automatic prerequisite from {preview.value.configPath}:</p>
              <p className="font-mono break-all">{preview.value.command} · in {preview.value.cwd}</p>
              <p>Start or reuse the shared frontend and wait for HTTP success at {preview.value.url} before launching LLDB.</p>
              <p className="text-zinc-500">No declared preparation does not disable this framework prerequisite. The frontend is shared until the last client stops.</p>
            </> : <p className="text-zinc-500">No automatic Tauri frontend prerequisite declared for this working directory.</p>}
        </section>}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid grid-cols-[116px_minmax(0,1fr)] max-[500px]:grid-cols-1 gap-2 items-center text-[12px]"><span className="text-zinc-400">{label}</span><div className="min-w-0">{children}</div></label>;
}
