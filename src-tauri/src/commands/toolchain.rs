use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use crate::open_solutions;

static PREFS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolEntry {
    pub role: String,
    pub name: String,
    pub path: String,
    pub version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainSnapshot {
    pub language: String,
    pub scanned: bool,
    pub tools: Vec<ToolEntry>,
    pub defaults: BTreeMap<String, String>,
    pub preferences_path: String,
    pub download_debug_symbols: bool,
    /// True when `tools` includes a re-probe result that differs from the
    /// stored scan. It is shown, not saved; Rescan saves it.
    pub differs_from_stored: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectToolchainCheck {
    pub language: String,
    pub missing: Vec<String>,
    pub newly_found: bool,
    pub debugger_missing: bool,
}

/// `lldb-dap` here also stands for every `lldb-dap-N` that is installed: see `names`.
fn catalog(language: &str) -> Result<&'static [(&'static str, &'static str)], String> {
    match language {
        "rust" => Ok(&[("build", "cargo"), ("compiler", "rustc"), ("manager", "rustup"),
            ("debugger", "lldb-dap"), ("debugger", "lldb-vscode"),
            ("language_server", "rust-analyzer")]),
        "typescript" | "javascript" => Ok(&[("runtime", "node"), ("package_manager", "pnpm"), ("package_manager", "yarn"), ("package_manager", "npm"), ("package_manager", "bun"),
            // Stage 4: TypeScript 7 or later, found like every role and never installed.
            ("language_server", "tsc")]),
        "cpp" => Ok(&[("compiler", "g++"), ("compiler", "clang++"), ("build_system", "cmake"),
            ("build_system", "ninja"), ("build_system", "make"),
            ("debugger", "lldb-dap"), ("debugger", "lldb-vscode"),
            // Stage 2: detected on PATH like every role, never installed.
            ("language_server", "clangd")]),
        "csharp" => Ok(&[("sdk", "dotnet"), ("debugger", "netcoredbg"), ("unity_debugger", "monodbg.dll")]),
        "python" => Ok(&[("runtime", "python3"), ("package_manager", "uv"), ("package_manager", "poetry"), ("package_manager", "pdm"), ("package_manager", "pip3")]),
        "config" => Ok(&[]),
        _ => Err(format!("Unsupported language: {language}")),
    }
}

/// What people call a language, for messages.
pub(crate) fn language_name(id: &str) -> &str {
    match id {
        "rust" => "Rust", "typescript" => "TypeScript", "javascript" => "JavaScript",
        "cpp" => "C++", "csharp" => "C#", "python" => "Python",
        other => other,
    }
}

/// What people call a role of the catalog, for messages.
fn role_name(role: &str) -> &str {
    match role {
        "build" => "build tool", "build_system" => "build system", "manager" => "toolchain manager",
        "package_manager" => "package manager", "language_server" => "language server",
        "sdk" => "SDK", "unity_debugger" => "Unity debugger",
        other => other,
    }
}

fn no_tool(language: &str, role: &str) -> String {
    format!("No {} was found for {}. Install it, then rescan, or choose its path in File → Preferences → Toolchain.", role_name(role), language_name(language))
}

/// N of `lldb-dap-N`, as Debian, Ubuntu and LLVM's own packages name it.
fn lldb_number(name: &str) -> Option<u32> {
    name.strip_prefix("lldb-dap-").filter(|number| number.bytes().all(|byte| byte.is_ascii_digit()))?.parse().ok()
}

/// The order in which Automatic takes a native debugger: the plain name, the newest version, the
/// name from before LLVM 18.
fn lldb_order(name: &str) -> (u8, std::cmp::Reverse<u32>) {
    let number = lldb_number(name);
    (if name == "lldb-dap" { 0 } else if number.is_some() { 1 } else { 2 }, std::cmp::Reverse(number.unwrap_or(0)))
}

/// Every `lldb-dap-N` in these folders, newest first.
fn numbered_lldbs(dirs: &[PathBuf]) -> Vec<String> {
    let mut found: Vec<String> = dirs.iter().filter_map(|dir| fs::read_dir(dir).ok()).flatten().flatten()
        .filter(|entry| entry.file_name().to_str().is_some_and(|name| lldb_number(name).is_some()) && entry.path().is_file())
        .filter_map(|entry| entry.file_name().into_string().ok()).collect();
    found.sort_by_key(|name| lldb_order(name));
    found.dedup();
    found
}

/// The catalog with the LLDB versions that are installed.
fn names(language: &str, numbered: &[String]) -> Result<Vec<(&'static str, String)>, String> {
    Ok(catalog(language)?.iter().flat_map(|(role, name)| {
        let numbered = if *name == "lldb-dap" { numbered } else { &[] };
        std::iter::once(name.to_string()).chain(numbered.iter().cloned()).map(|name| (*role, name))
    }).collect())
}

/// The debugger that is found with nothing chosen or scanned. The only place that knows the names,
/// so that finding one and offering one in Preferences agree.
pub(crate) fn find_debugger(language: &str) -> Option<PathBuf> {
    match language {
        "rust" | "cpp" => find_executable("lldb-dap")
            .or_else(|| find_executable(numbered_lldbs(&search_dirs(&|key| std::env::var_os(key))).first()?))
            .or_else(|| find_executable("lldb-vscode")),
        "csharp" => find_executable("netcoredbg"),
        _ => None,
    }
}

/// `7.1.2` from `Version 7.1.2`, if IntelliSense can use it.
pub(crate) fn usable_typescript_version(output: &str) -> Result<String, String> {
    let version = output.trim().strip_prefix("Version ").map(str::trim).ok_or_else(|| format!("this looks like a different tool ({})", output.trim()))?;
    match version.split('.').next().and_then(|major| major.parse::<u32>().ok()) {
        Some(major) if major >= 7 => Ok(version.into()),
        Some(_) => Err(format!("TypeScript {version} found; IntelliSense needs 7 or later")),
        None => Err(format!("this looks like a different tool ({})", output.trim())),
    }
}

/// How a usable-checked role's binary identifies itself: the `--version`
/// output must begin with this text. Declared here, beside the catalog, so
/// the runtime check carries no tool knowledge of its own (DA-8).
fn identity_prefix(language: &str, role: &str) -> Option<&'static str> {
    match (language, role) {
        ("rust", "language_server") => Some("rust-analyzer"),
        ("cpp", "language_server") => Some("clangd version"),
        ("typescript" | "javascript", "language_server") => Some("Version "),
        _ => None,
    }
}

/// The identity check. Distribution builds of clangd prefix a vendor name
/// (`Ubuntu clangd version 18…`), so for clangd the text may follow one
/// leading word; rust-analyzer must begin with its name.
fn identity_matches(language: &str, role: &str, version: &str, prefix: &str) -> bool {
    if version.starts_with(prefix) { return true; }
    (language, role) == ("cpp", "language_server")
        && version.split_once(' ').is_some_and(|(vendor, rest)| !vendor.is_empty() && rest.starts_with(prefix))
}

fn prefs_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    Ok(PathBuf::from(home).join(".craidd-studio").join("user_preferences.toml"))
}

/// Absolute path to the preferences file, for display in the UI.
#[tauri::command]
pub fn preferences_file_path() -> Result<String, String> {
    Ok(prefs_path()?.to_string_lossy().into_owned())
}

fn read_prefs(path: &Path) -> Result<toml::Value, String> {
    if !path.exists() { return Ok(toml::Value::Table(toml::map::Map::new())); }
    fs::read_to_string(path).map_err(|e| e.to_string())?
        .parse::<toml::Value>().map_err(|e| format!("Invalid preferences TOML: {e}"))
}

fn save_prefs(path: &Path, prefs: &toml::Value) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid preferences path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&temp, toml::to_string_pretty(prefs).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    fs::rename(&temp, path).map_err(|e| e.to_string())
}

fn language_table<'a>(prefs: &'a toml::Value, language: &str) -> Option<&'a toml::Value> {
    prefs.get("toolchains")?.get(language)
}

fn language_table_mut<'a>(prefs: &'a mut toml::Value, language: &str) -> &'a mut toml::map::Map<String, toml::Value> {
    let root = prefs.as_table_mut().expect("preferences root is a table");
    root.entry("toolchains").or_insert_with(|| toml::Value::Table(toml::map::Map::new()))
        .as_table_mut().expect("toolchains is a table")
        .entry(language).or_insert_with(|| toml::Value::Table(toml::map::Map::new()))
        .as_table_mut().expect("language is a table")
}

/// Every `tsc` that could be the user's own, in order: PATH, then npm's usual
/// per-user folder, which desktop launches often lack. A project's
/// `node_modules/.bin` is never searched: running it, even for its version,
/// would run code the project supplies (S4-4).
fn typescript_candidates(path: Option<std::ffi::OsString>, home: Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = path.map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = home { dirs.push(home.join(".npm-global/bin")); }
    let mut found: Vec<PathBuf> = vec![];
    for dir in dirs.into_iter().filter(|dir| dir.is_absolute() && !dir.ends_with("node_modules/.bin")) {
        let candidate = dir.join("tsc");
        if candidate.is_file() && !found.contains(&candidate) { found.push(candidate); }
    }
    found
}

fn own_typescripts() -> Vec<PathBuf> { typescript_candidates(std::env::var_os("PATH"), std::env::var_os("HOME").map(PathBuf::from)) }

/// The only place Craidd runs a tool to learn what it is. Nothing inside an
/// open solution is run, and neither is an interpreter from inside one.
fn run_version(program: &Path, language: &str) -> Result<std::process::Output, String> {
    if let Some(why) = open_solutions::refusal(program, language) { return Err(why); }
    let mut command = Command::new(program);
    if let Some(path) = open_solutions::safe_path(std::env::var_os("PATH")) { command.env("PATH", path); }
    command.arg("--version").output().map_err(|e| format!("{} could not run --version: {e}", program.display()))
}

/// The first line a `tsc` prints for `--version`.
pub(crate) fn version_line(program: &Path) -> Result<String, String> {
    let output = run_version(program, "typescript")?;
    if !output.status.success() { return Err(format!("{} reported a failure for --version; it is not usable", program.display())); }
    Ok(String::from_utf8_lossy(&output.stdout).lines().next().unwrap_or("").trim().to_string())
}

/// The `tsc` to start the TypeScript server from, for a `typescript` or
/// `javascript` project. A path chosen for TypeScript also serves JavaScript,
/// so both can share one server.
pub(crate) fn typescript_launcher(language: &str) -> Result<PathBuf, String> {
    for of in [language, "typescript"] {
        if let Some(path) = get_toolchain(of.into())?.defaults.get("language_server") {
            if let Some(why) = open_solutions::refusal(Path::new(path), language) { return Err(why); }
            if Path::new(path).is_file() { return Ok(PathBuf::from(path)); }
            return Err(format!("The selected TypeScript language server is missing: {path}. Rescan or change it in File → Preferences → Toolchain."));
        }
    }
    resolve_tool(language, "language_server").map_err(|_| typescript_missing(&own_typescripts(), &version_line))
}

/// Names what was found and how to fix it. Craidd shows the command and never runs it.
fn typescript_missing(found: &[PathBuf], version: &dyn Fn(&Path) -> Result<String, String>) -> String {
    let old = found.iter().find_map(|path| usable_typescript_version(&version(path).ok()?).err().map(|why| format!("{why} ({})", path.display())));
    if let (None, Some(refused)) = (&old, found.iter().find_map(|path| open_solutions::refusal(path, "typescript"))) { return refused; }
    let why = old.unwrap_or_else(|| "TypeScript 7 or later was not found".into());
    format!("{why}. Install it with \"npm install -g typescript\" and press Rescan in File → Preferences → Toolchain, or choose its tsc there.")
}

pub(crate) fn find_executable(name: &str) -> Option<PathBuf> { find_executables(name).into_iter().next() }

/// Every program of that name, in the order they would be found.
fn find_executables(name: &str) -> Vec<PathBuf> { executables_in(name, &|key| std::env::var_os(key)) }

fn search_dirs(var: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = var("PATH")
        .map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    // Desktop launches often do not inherit the interactive shell's PATH.
    if let Some(home) = var("HOME") { dirs.push(PathBuf::from(home).join(".cargo/bin")); }
    dirs
}

fn executables_in(name: &str, var: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> Vec<PathBuf> {
    search_dirs(var).into_iter().map(|dir| dir.join(name)).filter(|candidate| candidate.is_file()).collect()
}

/// What opening a Rust file may run: the cargo Craidd runs itself, and the
/// environment that keeps rust-analyzer to tools outside every open solution.
pub(crate) struct RustOpening { pub cargo: Result<PathBuf, String>, pub env: Vec<(String, String)> }

/// `Err` when cargo or rustc is only inside an open solution, or in a
/// `CARGO_HOME` there. A build the user
/// starts does not come through here and keeps its tools.
pub(crate) fn rust_for_opening() -> Result<RustOpening, String> {
    rust_opening(&|role| resolve_tool("rust", role), &|key| std::env::var_os(key))
}

fn rust_opening(chosen: &dyn Fn(&str) -> Result<PathBuf, String>, var: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> Result<RustOpening, String> {
    use open_solutions::contains;
    let cargo_home = var("CARGO_HOME").filter(|home| !home.is_empty()).map(PathBuf::from).or_else(|| Some(PathBuf::from(var("HOME")?).join(".cargo")));
    if let Some(tool) = cargo_home.iter().flat_map(|home| ["cargo", "rustc"].map(|name| home.join("bin").join(name))).find(|tool| tool.is_file() && contains(tool)) {
        return Err(open_solutions::explain_cargo_home(&tool));
    }
    let text = |value: std::ffi::OsString| value.to_string_lossy().into_owned();
    let path = open_solutions::safe_path_for(var("PATH"), &["cargo", "rustc", "rustup", "rustdoc", "rustfmt"]);
    let mut limited = path.is_some();
    let mut env: Vec<(String, String)> = path.map(|path| ("PATH".into(), text(path))).into_iter().collect();
    let mut use_tool = |name: &str, role: &str, variable: &str| -> Result<Result<PathBuf, String>, String> {
        let chosen = chosen(role);
        // rust-analyzer looks at the variable before PATH.
        let mut seen: Vec<PathBuf> = var(variable).map(PathBuf::from).into_iter().collect();
        seen.extend(executables_in(name, var));
        let inside = chosen.iter().chain(&seen).find(|tool| contains(tool)).cloned();
        let Some(inside) = inside else { return Ok(chosen) };
        limited = true;
        chosen.into_iter().chain(seen).find(|tool| tool.is_absolute() && tool.is_file() && !contains(tool)).map(Ok)
            .ok_or_else(|| open_solutions::explain_tool(&inside, name))
    };
    let cargo = use_tool("cargo", "build", "CARGO")?;
    let rustc = use_tool("rustc", "compiler", "RUSTC")?;
    if limited {
        // Named outright: a clean PATH alone does not stop an inherited variable.
        for (variable, tool) in [("CARGO", &cargo), ("RUSTC", &rustc)] {
            if let Ok(tool) = tool { env.push((variable.into(), tool.to_string_lossy().into_owned())); }
        }
    }
    for wrapper in ["RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER"] {
        // Cargo reads an empty wrapper as none.
        if var(wrapper).is_some_and(|tool| Path::new(&tool).components().count() > 1 && contains(Path::new(&tool))) { env.push((wrapper.into(), String::new())); }
    }
    Ok(RustOpening { cargo, env })
}

// DotRush's Mono debugger is a framework-dependent .dll, not a PATH executable.
// Discover only installed VS Code-family extensions; never download or bundle it.
pub(crate) fn dotrush_mono_debuggers(home: &Path) -> Vec<ToolEntry> {
    let mut found: Vec<(Vec<u64>, ToolEntry)> = Vec::new();
    for editor in [".vscode", ".vscode-oss", ".vscode-insiders"] {
        let Ok(entries) = fs::read_dir(home.join(editor).join("extensions")) else { continue };
        for entry in entries.filter_map(Result::ok) {
            let folder = entry.file_name().to_string_lossy().into_owned();
            let Some(version) = folder.strip_prefix("nromanov.dotrush-") else { continue };
            let path = entry.path().join("extension/bin/DebuggerMono/monodbg.dll");
            if path.is_file() {
                // Newest first for Automatic: compare 26.10 above 26.9 numerically.
                let key = version.split(['.', '-']).map(|part| part.parse().unwrap_or(0)).collect();
                found.push((key, ToolEntry { role: "unity_debugger".into(), name: "monodbg.dll".into(),
                    path: path.to_string_lossy().into_owned(), version: format!("DotRush {version} ({editor})") }));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().map(|(_, tool)| tool).collect()
}

/// What LLVM's tools print first, above the version.
const LLVM_HEADING: &str = "LLVM (http://llvm.org/):";

/// The line of `--version` that names the version: the first one, but LLDB's below LLVM's heading.
fn version_text(output: &str) -> String {
    let mut lines = output.lines().map(str::trim);
    let first = lines.clone().next().unwrap_or("Version unavailable");
    if !first.ends_with(LLVM_HEADING) { return first.into(); }
    lines.clone().find(|line| line.contains("lldb version ")).or_else(|| lines.find(|line| line.contains("LLVM version ")))
        .map_or(first, |line| line.trim_start_matches("liblldb: ")).into()
}

fn probe(role: &str, name: &str, path: &Path) -> ToolEntry {
    // Still listed: a build the user starts runs it as before.
    if open_solutions::contains(path) {
        return ToolEntry { role: role.into(), name: name.into(), path: path.to_string_lossy().into_owned(), version: "Version not checked: inside the open solution".into() };
    }
    let version = run_version(path, "")
        .map(|o| {
            let bytes = if o.stdout.is_empty() { &o.stderr } else { &o.stdout };
            version_text(&String::from_utf8_lossy(bytes))
        })
        .unwrap_or_else(|e| format!("Version unavailable: {e}"));
    ToolEntry { role: role.into(), name: name.into(), path: path.to_string_lossy().into_owned(), version }
}

/// Roles whose tool must be usable, not just present. A rustup proxy for a
/// component that is not installed exists on PATH but exits non-zero, so it
/// is not offered. Other roles keep their existing display (see the design,
/// "Discovery and configuration").
const USABLE_CHECK_ROLES: &[&str] = &["language_server"];

/// Why a binary was rejected, in words the UI can show.
fn probe_usable(language: &str, role: &str, name: &str, path: &Path) -> Result<ToolEntry, String> {
    let output = run_version(path, language)?;
    if !output.status.success() {
        return Err(format!("{} reported a failure for --version; it is not usable", path.display()));
    }
    let version = String::from_utf8_lossy(&output.stdout).lines().next().unwrap_or("Version unavailable").trim().to_string();
    if let Some(prefix) = identity_prefix(language, role) {
        if !identity_matches(language, role, &version, prefix) {
            return Err(format!("Not usable: this looks like a different tool ({version})"));
        }
        if matches!(language, "typescript" | "javascript") { usable_typescript_version(&version).map_err(|why| format!("Not usable: {why}"))?; }
    }
    Ok(ToolEntry { role: role.into(), name: name.into(), path: path.to_string_lossy().into_owned(), version })
}

fn discover(language: &str, role: &str, name: &str) -> Option<ToolEntry> {
    if matches!((language, role), ("typescript" | "javascript", "language_server")) {
        return own_typescripts().iter().find_map(|path| probe_usable(language, role, name, path).ok());
    }
    if USABLE_CHECK_ROLES.contains(&role) {
        let path = find_executables(name).into_iter().find(|path| !open_solutions::contains(path))?;
        return probe_usable(language, role, name, &path).ok();
    }
    Some(probe(role, name, &find_executable(name)?))
}

/// Re-probe on read (DA-8): every catalog tool the stored scan lacks, or
/// whose stored file is gone, is looked for again. The result is shown but
/// never written; only the user's Rescan or Save persists anything.
fn with_reprobed(language: &str, mut tools: Vec<ToolEntry>, numbered: &[String], find: impl Fn(&str, &str, &str) -> Option<ToolEntry>) -> (Vec<ToolEntry>, bool) {
    let Ok(definitions) = names(language, numbered) else { return (tools, false) };
    // A language server found before its folder was opened as a solution no longer counts.
    let known = tools.len();
    tools.retain(|t| !(USABLE_CHECK_ROLES.contains(&t.role.as_str()) && open_solutions::contains(Path::new(&t.path))));
    let mut changed = tools.len() != known;
    for (role, name) in &definitions {
        // A scan before 25 December 2026 kept LLVM's heading in place of the version.
        let present = tools.iter().any(|t| t.role == *role && t.name == *name && Path::new(&t.path).is_file() && !t.version.ends_with(LLVM_HEADING));
        if present { continue; }
        if let Some(found) = find(language, role, name) {
            tools.retain(|t| !(t.role == *role && t.name == *name));
            tools.push(found);
            changed = true;
        }
    }
    // The first one is what Automatic uses, whichever was found first.
    if matches!(language, "rust" | "cpp") { tools.sort_by_key(|t| (t.role == "debugger").then(|| lldb_order(&t.name))); }
    (tools, changed)
}

/// One re-probe result per (language, role, name) for the life of the app,
/// found or not, so a read never spawns a process twice. Rescan clears it, and
/// so does opening or closing a solution, which changes what may be run.
type Reprobes = BTreeMap<(String, String, String), Option<ToolEntry>>;
static REPROBE_CACHE: Mutex<(Vec<PathBuf>, Reprobes)> = Mutex::new((Vec::new(), BTreeMap::new()));

fn cached_discover(language: &str, role: &str, name: &str) -> Option<ToolEntry> {
    let key = (language.to_string(), role.to_string(), name.to_string());
    let roots = open_solutions::roots();
    if let Ok(mut cache) = REPROBE_CACHE.lock() {
        if cache.0 != roots { *cache = (roots.clone(), BTreeMap::new()); }
        if let Some(hit) = cache.1.get(&key) { return hit.clone(); }
    }
    let found = discover(language, role, name);
    if let Ok(mut cache) = REPROBE_CACHE.lock() { if cache.0 == roots { cache.1.insert(key, found.clone()); } }
    found
}

/// The numbered LLDBs, looked for once and again after a Rescan, like the results above.
static NUMBERED_LLDBS: Mutex<Option<Vec<String>>> = Mutex::new(None);

fn cached_numbered_lldbs() -> Vec<String> {
    let look = || numbered_lldbs(&search_dirs(&|key| std::env::var_os(key)));
    NUMBERED_LLDBS.lock().map_or_else(|_| look(), |mut known| known.get_or_insert_with(look).clone())
}

fn clear_reprobe_cache(language: &str) {
    if let Ok(mut known) = NUMBERED_LLDBS.lock() { *known = None; }
    if let Ok(mut cache) = REPROBE_CACHE.lock() { cache.1.retain(|(l, _, _), _| l != language); }
}

fn snapshot(language: &str, prefs: &toml::Value, path: &Path) -> ToolchainSnapshot {
    let table = language_table(prefs, language);
    let tools = table.and_then(|t| t.get("tools")).and_then(toml::Value::as_array)
        .map(|items| items.iter().filter_map(|item| {
            Some(ToolEntry {
                role: item.get("role")?.as_str()?.into(),
                name: item.get("name")?.as_str()?.into(),
                path: item.get("path")?.as_str()?.into(),
                version: item.get("version")?.as_str()?.into(),
            })
        }).collect()).unwrap_or_default();
    let defaults = table.and_then(|t| t.get("defaults")).and_then(toml::Value::as_table)
        .map(|t| t.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    ToolchainSnapshot {
        language: language.into(),
        scanned: table.and_then(|t| t.get("scanned")).and_then(toml::Value::as_bool).unwrap_or(false),
        tools, defaults, preferences_path: path.to_string_lossy().into_owned(),
        download_debug_symbols: table.and_then(|t| t.get("download_debug_symbols"))
            .and_then(toml::Value::as_bool).unwrap_or(false),
        differs_from_stored: false,
    }
}

#[tauri::command]
pub fn get_toolchain(language: String) -> Result<ToolchainSnapshot, String> {
    catalog(&language)?;
    let _guard = PREFS_LOCK.lock().map_err(|e| e.to_string())?;
    let path = prefs_path()?;
    let mut shown = snapshot(&language, &read_prefs(&path)?, &path);
    // A table never scanned stays empty: the first scan is the existing trigger.
    if shown.scanned {
        let (tools, changed) = with_reprobed(&language, shown.tools, &cached_numbered_lldbs(), cached_discover);
        shown.tools = tools;
        shown.differs_from_stored = changed;
    }
    Ok(shown)
}

/// Tells every window, so that what it says about missing tools stays true.
fn tools_changed(app: &tauri::AppHandle, language: &str) {
    let _ = tauri::Emitter::emit(app, "craidd:toolchain-changed", language);
}

#[tauri::command]
pub fn scan_toolchain(app: tauri::AppHandle, language: String) -> Result<ToolchainSnapshot, String> {
    let found = scan(&language)?;
    tools_changed(&app, &language);
    Ok(found)
}

fn scan(language: &str) -> Result<ToolchainSnapshot, String> {
    clear_reprobe_cache(language);
    let definitions = names(language, &cached_numbered_lldbs())?;
    let found: Vec<ToolEntry> = definitions.iter().flat_map(|(role, name)| {
        if *role == "unity_debugger" {
            return std::env::var_os("HOME").map(|home| dotrush_mono_debuggers(Path::new(&home))).unwrap_or_default();
        }
        discover(language, role, name).into_iter().collect()
    }).collect();
    let guard = PREFS_LOCK.lock().map_err(|e| e.to_string())?;
    let path = prefs_path()?;
    let mut prefs = read_prefs(&path)?;
    let table = language_table_mut(&mut prefs, language);
    table.insert("scanned".into(), toml::Value::Boolean(true));
    let values = found.iter().map(|tool| {
        let mut t = toml::map::Map::new();
        t.insert("role".into(), toml::Value::String(tool.role.clone()));
        t.insert("name".into(), toml::Value::String(tool.name.clone()));
        t.insert("path".into(), toml::Value::String(tool.path.clone()));
        t.insert("version".into(), toml::Value::String(tool.version.clone()));
        toml::Value::Table(t)
    }).collect();
    table.insert("tools".into(), toml::Value::Array(values));
    save_prefs(&path, &prefs)?;
    drop(guard);
    super::debug::forget_adapter_availability(language);
    Ok(snapshot(language, &prefs, &path))
}

/// Each invocation runs on a worker thread, so scanning installed tools
/// cannot delay opening a solution or interacting with the editor.
#[tauri::command]
pub async fn ensure_project_toolchain(window: tauri::WebviewWindow, language: String, root: Option<String>) -> Result<ProjectToolchainCheck, String> {
    // The first scan after a solution opens can come before the window is registered.
    if let Some(root) = root { open_solutions::note(window.label(), Path::new(&root)); }
    tauri::async_runtime::spawn_blocking(move || {
        catalog(&language)?;
        let cached = get_toolchain(language.clone())?;
        let newly_scanned = !cached.scanned;
        let snapshot = if newly_scanned { scan(&language)? } else { cached };
        let required: &[(&str, &str)] = match language.as_str() {
            "rust" => &[("build", "Cargo"), ("compiler", "rustc")],
            "typescript" | "javascript" => &[("runtime", "Node.js"), ("package_manager", "npm, pnpm, Yarn or Bun")],
            "cpp" => &[("compiler", "g++ or clang++")],
            "csharp" => &[("sdk", ".NET SDK")],
            "python" => &[("runtime", "Python")],
            _ => &[],
        };
        let missing: Vec<String> = required.iter().filter_map(|(role, name)| {
            let available = match snapshot.defaults.get(*role) {
                Some(path) => Path::new(path).is_file(),
                None => snapshot.tools.iter().any(|tool| tool.role == *role && Path::new(&tool.path).is_file()),
            };
            (!available).then(|| (*name).to_string())
        }).collect();
        let debugger_missing = matches!(language.as_str(), "rust" | "cpp" | "csharp")
            && !super::debug::adapter_available_for_language(&language);
        Ok(ProjectToolchainCheck {
            language,
            newly_found: newly_scanned && missing.is_empty() && !snapshot.tools.is_empty(),
            debugger_missing,
            missing,
        })
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn set_tool_default(app: tauri::AppHandle, language: String, role: String, path: Option<String>) -> Result<ToolchainSnapshot, String> {
    let chosen = choose_tool(language.clone(), role, path)?;
    tools_changed(&app, &language);
    Ok(chosen)
}

pub(crate) fn choose_tool(language: String, role: String, path: Option<String>) -> Result<ToolchainSnapshot, String> {
    if !catalog(&language)?.iter().any(|(r, _)| *r == role) { return Err(format!("Unsupported role: {role}")); }
    if let Some(ref chosen) = path {
        if !Path::new(chosen).is_file() { return Err(format!("Tool does not exist: {chosen}")); }
        if USABLE_CHECK_ROLES.contains(&role.as_str()) {
            probe_usable(&language, &role, "", Path::new(chosen))?;
        }
    }
    let guard = PREFS_LOCK.lock().map_err(|e| e.to_string())?;
    let prefs_path = prefs_path()?;
    let mut prefs = read_prefs(&prefs_path)?;
    let table = language_table_mut(&mut prefs, &language);
    let defaults = table.entry("defaults").or_insert_with(|| toml::Value::Table(toml::map::Map::new()))
        .as_table_mut().ok_or("Invalid tool defaults")?;
    if let Some(chosen) = path { defaults.insert(role, toml::Value::String(chosen)); }
    else { defaults.remove(&role); }
    save_prefs(&prefs_path, &prefs)?;
    drop(guard);
    super::debug::forget_adapter_availability(&language);
    Ok(snapshot(&language, &prefs, &prefs_path))
}

/// Adapter policy, not the environment of the debugged application.
#[tauri::command]
pub fn set_debug_symbol_downloads(language: String, enabled: bool) -> Result<ToolchainSnapshot, String> {
    if !matches!(language.as_str(), "rust" | "cpp") { return Err("Remote symbols require a native LLDB debugger".into()); }
    let _guard = PREFS_LOCK.lock().map_err(|e| e.to_string())?;
    let path = prefs_path()?;
    let mut prefs = read_prefs(&path)?;
    language_table_mut(&mut prefs, &language).insert("download_debug_symbols".into(), toml::Value::Boolean(enabled));
    save_prefs(&path, &prefs)?;
    Ok(snapshot(&language, &prefs, &path))
}

pub fn resolve_tool(language: &str, role: &str) -> Result<PathBuf, String> {
    let snapshot = get_toolchain(language.into())?;
    if let Some(path) = snapshot.defaults.get(role) {
        if Path::new(path).is_file() { return Ok(PathBuf::from(path)); }
        return Err(format!("The {} selected for {} is missing: {path}. Rescan or change it in File → Preferences → Toolchain.", role_name(role), language_name(language)));
    }
    if let Some(tool) = snapshot.tools.iter().find(|tool| tool.role == role && Path::new(&tool.path).is_file()) {
        return Ok(PathBuf::from(&tool.path));
    }
    if !snapshot.scanned {
        // Never scanned at all: first use is the discovery trigger.
        let fresh = scan(language)?;
        return fresh.tools.iter().find(|tool| tool.role == role).map(|tool| PathBuf::from(&tool.path))
            .ok_or_else(|| no_tool(language, role));
    }
    // get_toolchain already re-probed what the stored scan lacked, without writing it.
    snapshot.tools.iter().find(|tool| tool.role == role).map(|tool| PathBuf::from(&tool.path))
        .ok_or_else(|| no_tool(language, role))
}

/// `resolve_tool` plus the probed version, which is part of a language
/// server's identity. A chosen path that was never scanned is probed now.
pub fn resolve_tool_entry(language: &str, role: &str) -> Result<ToolEntry, String> {
    let path = resolve_tool(language, role)?;
    let known = get_toolchain(language.into())?.tools.into_iter()
        .find(|tool| tool.role == role && Path::new(&tool.path) == path);
    match known {
        Some(tool) => Ok(tool),
        None if USABLE_CHECK_ROLES.contains(&role) => probe_usable(language, role, "", &path),
        None => Ok(probe(role, "", &path)),
    }
}

/// The catalog entry a build command's program names. A user's own `tsc` build
/// step is not the language server: it must keep running the `tsc` it always
/// did, whatever its version (Stage 4).
fn known_program(program: &str) -> Option<(&'static str, &'static str)> {
    ["rust", "typescript", "cpp", "csharp", "python"].into_iter().find_map(|language| {
        catalog(language).ok()?.iter()
            .find(|(role, name)| *name == program && (language, *role) != ("typescript", "language_server"))
            .map(|(role, _)| (language, *role))
    })
}

/// Check a configured command against known toolchains before launching it.
/// Explicit commands keep their exact executable (for example, `npm` must
/// not silently become `pnpm`). Unknown commands remain available to users.
pub fn resolve_known_program(program: &str) -> Result<Option<PathBuf>, String> {
    if Path::new(program).components().count() != 1 { return Ok(None); }

    if program == "cargo" {
        return resolve_tool("rust", "build").map(Some);
    }

    let Some((language, role)) = known_program(program) else { return Ok(None); };

    let cached = get_toolchain(language.into())?;
    let already_scanned = cached.scanned;
    let current = if already_scanned { cached } else { scan(language)? };
    if let Some(path) = current.defaults.get(role) {
        let candidate = Path::new(path);
        if candidate.file_name().is_some_and(|name| name == program) && candidate.is_file() {
            return Ok(Some(candidate.to_path_buf()));
        }
    }
    if let Some(tool) = current.tools.iter().find(|tool| tool.name == program && Path::new(&tool.path).is_file()) {
        return Ok(Some(PathBuf::from(&tool.path)));
    }

    if !already_scanned {
        return Err(format!("{program} was not found. Install it or choose a tool path in File → Preferences → Toolchain."));
    }

    // Cached paths can become stale after an installation or removal.
    let fresh = scan(language)?;
    fresh.tools.iter().find(|tool| tool.name == program)
        .map(|tool| Some(PathBuf::from(&tool.path)))
        .ok_or_else(|| format!("{program} was not found. Install it or choose a tool path in File → Preferences → Toolchain."))
}


// ── PER-PROJECT TOOL OVERRIDES ────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectToolOverride {
    #[serde(default)]
    pub build: Option<String>,
    #[serde(default)]
    pub compiler: Option<String>,
    #[serde(default)]
    pub manager: Option<String>,
    #[serde(default)]
    pub debugger: Option<String>,
    #[serde(default)]
    pub runtime: Option<String>,
    #[serde(default)]
    pub package_manager: Option<String>,
    #[serde(default)]
    pub build_system: Option<String>,
    #[serde(default)]
    pub sdk: Option<String>,
}

/// Read the per-project tool overrides from a .cln's [[project]] entry.
/// `root` is the solution root folder, `project_path` is the relative
/// path stored in the .cln.
#[tauri::command]
pub fn read_project_tool_override(
    root: String,
    project_path: String,
) -> Result<ProjectToolOverride, String> {
    let root_path = Path::new(&root);
    if !root_path.is_dir() { return Err(format!("Root is not a directory: {root}")); }
    let cln = find_cln_file(root_path)?;
    let text = fs::read_to_string(&cln).map_err(|e| e.to_string())?;
    let parsed: toml::Value = text.parse().map_err(|e| format!("parse .cln: {e}"))?;
    let projects = parsed.get("solution").and_then(|s| s.get("projects"))
        .and_then(|v| v.as_array());
    // We store overrides in a parallel array of tables:
    //   [[project]]
    //   path = "..."
    //   build = "/usr/bin/cargo"
    // The .cln's [solution].projects is a list of strings; the [[project]]
    // tables are a separate, optional list. We search that list.
    let project_tables = parsed.get("project").and_then(|v| v.as_array());
    let _ = projects;
    let target = project_path.replace('\\', "/");
    if let Some(arr) = project_tables {
        for entry in arr {
            let Some(tbl) = entry.as_table() else { continue; };
            let Some(path) = tbl.get("path").and_then(|v| v.as_str()) else { continue; };
            if path.replace('\\', "/") != target { continue; }
            let mut out = ProjectToolOverride::default();
            for (k, field) in [
                ("build", &mut out.build),
                ("compiler", &mut out.compiler),
                ("manager", &mut out.manager),
                ("debugger", &mut out.debugger),
                ("runtime", &mut out.runtime),
                ("package_manager", &mut out.package_manager),
                ("build_system", &mut out.build_system),
                ("sdk", &mut out.sdk),
            ] {
                if let Some(v) = tbl.get(k).and_then(|v| v.as_str()) {
                    *field = Some(v.to_string());
                }
            }
            return Ok(out);
        }
    }
    Ok(ProjectToolOverride::default())
}

/// Write (or clear) per-project tool overrides to the .cln's [[project]] table.
/// A `None` value for a field removes the override (inherits again).
#[tauri::command]
pub fn write_project_tool_override(
    root: String,
    project_path: String,
    override_: ProjectToolOverride,
) -> Result<(), String> {
    let root_path = Path::new(&root);
    if !root_path.is_dir() { return Err(format!("Root is not a directory: {root}")); }
    let cln = find_cln_file(root_path)?;
    let text = fs::read_to_string(&cln).map_err(|e| e.to_string())?;
    let mut parsed: toml::Value = text.parse().map_err(|e| format!("parse .cln: {e}"))?;

    let target = project_path.replace('\\', "/");

    // Make sure the target is a declared project (in [solution].projects).
    let declared = parsed.get("solution").and_then(|s| s.get("projects"))
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect::<Vec<_>>())
        .unwrap_or_default();
    if !declared.iter().any(|p| p.replace('\\', "/") == target) {
        return Err(format!("Project is not declared in this solution: {project_path}"));
    }

    // Ensure a [[project]] array exists.
    let root_tbl = parsed.as_table_mut().ok_or("invalid .cln")?;
    if !root_tbl.contains_key("project") {
        root_tbl.insert("project".into(), toml::Value::Array(vec![]));
    }
    let arr = root_tbl.get_mut("project").and_then(|v| v.as_array_mut())
        .ok_or("[[project]] is not an array")?;

    // Find or create the entry for this path.
    let mut entry_idx: Option<usize> = None;
    for (i, entry) in arr.iter().enumerate() {
        if entry.get("path").and_then(|v| v.as_str())
            .map(|p| p.replace('\\', "/") == target).unwrap_or(false)
        {
            entry_idx = Some(i);
            break;
        }
    }
    let idx = match entry_idx {
        Some(i) => i,
        None => {
            let mut t = toml::map::Map::new();
            t.insert("path".into(), toml::Value::String(target.clone()));
            arr.push(toml::Value::Table(t));
            arr.len() - 1
        }
    };
    let tbl = arr[idx].as_table_mut().ok_or("[[project]] entry is not a table")?;

    // Insert / remove the override fields.
    for (k, field) in [
        ("build", &override_.build),
        ("compiler", &override_.compiler),
        ("manager", &override_.manager),
        ("debugger", &override_.debugger),
        ("runtime", &override_.runtime),
        ("package_manager", &override_.package_manager),
        ("build_system", &override_.build_system),
        ("sdk", &override_.sdk),
    ] {
        match field {
            Some(v) if !v.is_empty() => { tbl.insert(k.into(), toml::Value::String(v.clone())); }
            _ => { tbl.remove(k); }
        }
    }

    // If the entry has nothing but `path` left, drop it entirely to keep
    // the file tidy.
    if tbl.len() == 1 && tbl.contains_key("path") {
        arr.remove(idx);
    }
    if arr.is_empty() {
        root_tbl.remove("project");
    }

    let out = toml::to_string_pretty(&parsed).map_err(|e| e.to_string())?;
    fs::write(&cln, out).map_err(|e| e.to_string())?;
    Ok(())
}

fn find_cln_file(root: &Path) -> Result<PathBuf, String> {
    let entries = fs::read_dir(root).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("cln") {
            return Ok(p);
        }
    }
    Err(format!("No .cln found in {}", root.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(name: &str, body: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("craidd-probe-{}-{name}", std::process::id()));
        let path = dir.join("rust-analyzer");
        crate::test_exec::install_script(&path, &format!("#!/bin/sh\n{body}\n"));
        path
    }

    #[test]
    fn a_language_server_that_fails_its_version_probe_is_not_usable() {
        let working = script("ok", "echo 'rust-analyzer 1.99.1 (abc 2026-08-27)'");
        let tool = probe_usable("rust", "language_server", "rust-analyzer", &working).unwrap();
        assert_eq!(tool.version, "rust-analyzer 1.99.1 (abc 2026-08-27)");
        // Shape of a rustup proxy whose component is missing: present, but exits non-zero.
        let shim = script("shim", "echo \"error: Unknown binary 'rust-analyzer' in official toolchain\" >&2; exit 1");
        assert!(probe_usable("rust", "language_server", "rust-analyzer", &shim).is_err());
        // Existing roles keep their display, which ignores the exit status.
        assert!(probe("compiler", "rustc", &shim).version.contains("Unknown binary"));
        for path in [working, shim] { fs::remove_dir_all(path.parent().unwrap()).unwrap(); }
    }

    #[test]
    fn a_different_tool_that_exits_zero_is_not_the_language_server() {
        // lldb-dap answers --version successfully; finding 9.
        let other = script("lldb", "echo 'lldb-dap version 23.1.1'");
        let error = probe_usable("rust", "language_server", "rust-analyzer", &other).err().unwrap();
        assert!(error.contains("looks like a different tool") && error.contains("lldb-dap version 23.1.1"), "{error}");
        // The same binary is not checked for a role with no declared identity.
        assert!(identity_prefix("rust", "debugger").is_none());
        assert_eq!(identity_prefix("rust", "language_server"), Some("rust-analyzer"));
        fs::remove_dir_all(other.parent().unwrap()).unwrap();
    }

    fn entry(role: &str, name: &str, path: &str) -> ToolEntry {
        ToolEntry { role: role.into(), name: name.into(), path: path.into(), version: "v".into() }
    }

    #[test]
    fn every_numbered_lldb_is_found_and_the_newest_comes_first() {
        let base = std::env::temp_dir().join(format!("craidd-lldbs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        for (dir, name) in [("one", "lldb-dap-9"), ("one", "lldb-dap-20"), ("one", "lldb-dap-x"), ("one", "lldb-dap-21-old"), ("one", "lldb-dap-"), ("two", "lldb-dap-20"), ("two", "lldb-dap-103")] {
            fs::create_dir_all(base.join(dir)).unwrap(); fs::write(base.join(dir).join(name), "").unwrap();
        }
        fs::create_dir_all(base.join("two/lldb-dap-200")).unwrap(); // Not a program.
        let numbered = numbered_lldbs(&[base.join("one"), base.join("missing"), base.join("two")]);
        assert_eq!(numbered, ["lldb-dap-103", "lldb-dap-20", "lldb-dap-9"]);
        for language in ["rust", "cpp"] {
            let debuggers: Vec<_> = names(language, &numbered).unwrap().into_iter().filter(|(role, _)| *role == "debugger").map(|(_, name)| name).collect();
            assert_eq!(debuggers, ["lldb-dap", "lldb-dap-103", "lldb-dap-20", "lldb-dap-9", "lldb-vscode"], "{language}");
        }
        // One that a scan did not know takes its place in that order.
        let file = base.join("one/lldb-dap-9").display().to_string();
        let order = |numbered: &[String]| -> Vec<String> {
            let stored = vec![entry("debugger", "lldb-vscode", &file), entry("debugger", "lldb-dap-9", &file)];
            with_reprobed("cpp", stored, numbered, |_, role, name| (role == "debugger").then(|| entry(role, name, &file))).0.into_iter().map(|tool| tool.name).collect()
        };
        assert_eq!(order(&numbered), ["lldb-dap", "lldb-dap-103", "lldb-dap-20", "lldb-dap-9", "lldb-vscode"]);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn an_lldb_is_listed_with_its_version_and_not_with_llvms_heading() {
        // As LLDB 23.1.7 prints it.
        let lldb = "lldb-dap: LLVM (http://llvm.org/):\n  LLVM version 23.1.7\n  Optimized build.\nliblldb: lldb version 23.1.7\n";
        assert_eq!(version_text(lldb), "lldb version 23.1.7");
        assert_eq!(version_text("LLVM (http://llvm.org/):\n  LLVM version 18.1.3\n  Optimized build.\n"), "LLVM version 18.1.3");
        assert_eq!(version_text(LLVM_HEADING), LLVM_HEADING, "nothing better to show");
        assert_eq!(version_text("g++ (GCC) 16.2.1\nCopyright\n"), "g++ (GCC) 16.2.1");
        assert_eq!(version_text(""), "Version unavailable");
        // What an earlier scan stored is looked at again.
        let file = script("heading", "").display().to_string();
        let stored = ToolEntry { version: format!("lldb-dap: {LLVM_HEADING}"), ..entry("debugger", "lldb-dap", &file) };
        let (shown, changed) = with_reprobed("rust", vec![stored], &[], |_, role, name| (name == "lldb-dap").then(|| entry(role, name, &file)));
        assert!(changed && shown.len() == 1 && shown[0].version == "v");
        fs::remove_dir_all(Path::new(&file).parent().unwrap()).unwrap();
    }

    #[test]
    fn messages_call_every_tool_and_language_by_its_name_and_not_by_an_id() {
        for language in ["rust", "typescript", "javascript", "cpp", "csharp", "python"] {
            for (role, _) in catalog(language).unwrap() {
                let text = no_tool(language, role);
                assert!(!text.contains('_') && !text.contains("cpp") && !text.contains("csharp"), "{text}");
            }
        }
        assert!(no_tool("rust", "language_server").starts_with("No language server was found for Rust. Install it"));
        assert!(no_tool("cpp", "build_system").starts_with("No build system was found for C++."));
    }

    #[test]
    fn a_missing_role_binary_is_reprobed_on_read_without_touching_stored_entries() {
        let present = script("present", "echo x");
        let stored = vec![entry("build", "cargo", present.to_str().unwrap())];
        let finder = |_: &str, role: &str, name: &str| (name == "rust-analyzer").then(|| entry(role, name, "/found/rust-analyzer"));
        let (shown, changed) = with_reprobed("rust", stored, &[], finder);
        assert!(changed);
        assert!(shown.iter().any(|t| t.name == "rust-analyzer" && t.path == "/found/rust-analyzer"), "stale scan gains the new binary");
        assert!(shown.iter().any(|t| t.name == "cargo" && t.path == present.to_str().unwrap()), "existing entry kept");
        fs::remove_dir_all(present.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_stored_entry_whose_file_is_gone_is_replaced_or_left_alone() {
        let gone = vec![entry("language_server", "rust-analyzer", "/no/such/rust-analyzer")];
        let (replaced, _) = with_reprobed("rust", gone.clone(), &[], |_, role, name| (name == "rust-analyzer").then(|| entry(role, name, "/new/rust-analyzer")));
        assert_eq!(replaced.iter().filter(|t| t.name == "rust-analyzer").count(), 1);
        assert!(replaced.iter().any(|t| t.path == "/new/rust-analyzer"));
        let (unchanged, changed) = with_reprobed("rust", gone, &[], |_, _, _| None);
        assert!(!changed, "nothing found: the display does not differ from the stored scan");
        assert!(unchanged.iter().any(|t| t.path == "/no/such/rust-analyzer"), "nothing found: stored entry unchanged");
    }

    #[test]
    fn reprobing_is_a_pure_view_and_an_unknown_language_is_returned_as_is() {
        let tools = vec![entry("x", "y", "/z")];
        assert_eq!(with_reprobed("nonsense", tools, &[], |_, _, _| panic!("must not probe")).0.len(), 1);
    }

    #[test]
    fn only_version_7_or_later_is_usable() {
        assert_eq!(usable_typescript_version("Version 7.1.2\n"), Ok("7.1.2".into()));
        assert_eq!(usable_typescript_version("Version 7.2.0-dev.20261201"), Ok("7.2.0-dev.20261201".into()));
        assert_eq!(usable_typescript_version("Version 10.0.0"), Ok("10.0.0".into()));
        assert_eq!(usable_typescript_version("Version 6.0.2").unwrap_err(), "TypeScript 6.0.2 found; IntelliSense needs 7 or later");
        for other in ["7.1.2", "The TypeScript Compiler - Version 1", "Version next", ""] { assert!(usable_typescript_version(other).is_err(), "{other}"); }
    }

    #[test]
    fn a_users_tsc_build_step_is_not_taken_over_by_the_language_server_role() {
        assert_eq!(known_program("tsc"), None);
        assert_eq!(resolve_known_program("tsc"), Ok(None), "it runs from PATH as before");
        // Every other program resolves as before.
        for (program, entry) in [("node", ("typescript", "runtime")), ("npm", ("typescript", "package_manager")), ("cmake", ("cpp", "build_system")),
            ("clangd", ("cpp", "language_server")), ("rust-analyzer", ("rust", "language_server")), ("dotnet", ("csharp", "sdk"))] {
            assert_eq!(known_program(program), Some(entry), "{program}");
        }
    }

    #[test]
    fn typescript_is_looked_for_on_path_then_npms_folder_and_never_in_a_project() {
        let base = std::env::temp_dir().join(format!("craidd-tsc-search-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        for dir in ["one", "home/.npm-global/bin", "ws/node_modules/.bin"] { fs::create_dir_all(base.join(dir)).unwrap(); fs::write(base.join(dir).join("tsc"), "").unwrap(); }
        let path = std::env::join_paths([base.join("ws/node_modules/.bin"), "relative".into(), base.join("one"), base.join("empty"), base.join("one")]).unwrap();
        assert_eq!(typescript_candidates(Some(path), Some(base.join("home"))), [base.join("one/tsc"), base.join("home/.npm-global/bin/tsc")]);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_missing_or_old_typescript_says_what_was_found_and_what_to_do() {
        let old = typescript_missing(&["/a/tsc".into()], &|_| Ok("Version 6.0.2".into()));
        assert!(old.starts_with("TypeScript 6.0.2 found; IntelliSense needs 7 or later (/a/tsc). Install it with \"npm install -g typescript\""), "{old}");
        assert!(typescript_missing(&[], &|_| unreachable!()).starts_with("TypeScript 7 or later was not found. Install it with"));
        let tsc = |version: &str| script(&format!("tsc-{version}"), &format!("echo Version {version}"));
        assert!(probe_usable("typescript", "language_server", "tsc", &tsc("7.1.2")).is_ok());
        assert_eq!(probe_usable("javascript", "language_server", "tsc", &tsc("6.0.2")).err().unwrap(), "Not usable: TypeScript 6.0.2 found; IntelliSense needs 7 or later");
    }

    #[test]
    fn a_rustup_proxy_that_forwards_to_the_real_server_is_accepted() {
        // No rustup is installed on the development machine, so this is a
        // simulation of the proxy's behaviour, not a run of the real proxy:
        // with the component present it execs the real binary, whose own
        // version line (not the proxy's) is what --version prints.
        let proxy = script("proxy", "echo 'rust-analyzer 1.99.1 (abc 2026-08-27)'");
        let tool = probe_usable("rust", "language_server", "rust-analyzer", &proxy).unwrap();
        assert!(tool.version.starts_with("rust-analyzer "));
        fs::remove_dir_all(proxy.parent().unwrap()).unwrap();
    }

    #[test]
    fn the_installed_rust_analyzer_passes_the_identity_check_when_present() {
        let Some(path) = find_executable("rust-analyzer") else { return };
        // Only a usable one is judged: a proxy without the component is rejected by exit status.
        if let Ok(tool) = probe_usable("rust", "language_server", "rust-analyzer", &path) {
            assert!(tool.version.starts_with("rust-analyzer"), "{}", tool.version);
        }
    }

    #[test]
    fn nothing_inside_an_open_solution_is_run_to_learn_its_version() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let base = std::env::temp_dir().join(format!("craidd-tsc-inside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (ws, out) = (base.join("ws"), base.join("out"));
        for dir in [ws.join("tools/bin"), ws.join("node_modules/typescript/bin"), out.clone()] { fs::create_dir_all(dir).unwrap(); }
        let program = |path: &Path, version: &str| {
            fs::write(path, format!("#!/bin/sh\necho ran >> '{}'\necho '{version}'\n", base.join("ran").display())).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        };
        let (tool, module) = (ws.join("tools/bin/tsc"), ws.join("node_modules/typescript/bin/tsc"));
        for path in [&tool, &module] { program(path, "Version 7.1.2"); }
        symlink(&tool, out.join("linked")).unwrap();
        let ran = || fs::read_to_string(base.join("ran")).unwrap_or_default().lines().count();
        let inside = [tool.clone(), module, out.join("linked")];

        // Found and remembered before the solution is open.
        let found = probe_usable("typescript", "language_server", "tsc", &tool).unwrap();
        assert_eq!(ran(), 1);
        open_solutions::register("toolchain-test", Some(&ws));
        for path in &inside {
            for language in ["typescript", "javascript"] {
                let why = probe_usable(language, "language_server", "tsc", path).err().unwrap();
                assert!(why.contains("inside the open solution. Craidd never runs a language server that a project supplies"), "{why}");
            }
            assert!(version_line(path).is_err());
            assert!(probe("runtime", "node", path).version.contains("inside the open solution"), "still listed, not run");
        }
        let (tools, changed) = with_reprobed("typescript", vec![found], &[], |_, _, _| None);
        assert!(changed && tools.is_empty(), "a remembered one no longer counts");
        assert!(choose_tool("typescript".into(), "language_server".into(), Some(tool.display().to_string())).err().unwrap().contains("inside the open solution"));
        assert!(typescript_missing(&inside, &version_line).contains("inside the open solution"));
        assert_eq!(ran(), 1, "nothing inside ran again");

        // One outside is still found after refused ones, and its interpreter does not come from inside either.
        program(&out.join("tsc"), "Version 7.1.2");
        let mut candidates = inside.to_vec();
        candidates.push(out.join("tsc"));
        assert_eq!(candidates.iter().find_map(|path| probe_usable("typescript", "language_server", "tsc", path).ok()).unwrap().path, out.join("tsc").display().to_string());
        assert_eq!(ran(), 2);
        symlink(&tool, out.join("node")).unwrap();
        let path = std::env::join_paths([ws.join("tools/bin"), out.clone(), "/usr/bin".into()]).unwrap();
        assert_eq!(open_solutions::safe_path(Some(path)), Some("/usr/bin".into()));
        open_solutions::closed("toolchain-test");
        assert!(probe_usable("typescript", "language_server", "tsc", &tool).is_ok(), "allowed again once closed");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_reprobe_result_is_cached_for_the_app_session_until_rescan() {
        // A miss is remembered too, and Rescan's clear forgets it.
        clear_reprobe_cache("zz-test");
        REPROBE_CACHE.lock().unwrap().1.insert(("zz-test".into(), "r".into(), "n".into()), None);
        assert!(cached_discover("zz-test", "r", "n").is_none(), "answered from the cache without a probe");
        clear_reprobe_cache("zz-test");
        assert!(!REPROBE_CACHE.lock().unwrap().1.keys().any(|(l, _, _)| l == "zz-test"));
    }

    #[test]
    fn rust_catalog_offers_a_language_server_role() {
        assert!(catalog("rust").unwrap().contains(&("language_server", "rust-analyzer")));
    }

    #[test]
    fn cpp_catalog_offers_clangd_as_its_language_server() {
        assert!(catalog("cpp").unwrap().contains(&("language_server", "clangd")), "Stage 2 adds clangd");
        assert_eq!(identity_prefix("cpp", "language_server"), Some("clangd version"));
        let ok = script("clangd-ok", "echo 'clangd version 23.1.5'; echo 'Features: linux'");
        assert_eq!(probe_usable("cpp", "language_server", "clangd", &ok).unwrap().version, "clangd version 23.1.5");
        let vendor = script("clangd-vendor", "echo 'Ubuntu clangd version 18.1.3 (1ubuntu1)'");
        assert!(probe_usable("cpp", "language_server", "clangd", &vendor).is_ok(), "a distribution prefix is accepted");
        let other = script("clangd-other", "echo 'clang version 23.1.5'");
        assert!(probe_usable("cpp", "language_server", "clangd", &other).is_err(), "clang itself is not clangd");
        let two = script("clangd-two", "echo 'my fork clangd version 1'");
        assert!(probe_usable("cpp", "language_server", "clangd", &two).is_err(), "only one leading word");
        assert!(!identity_matches("rust", "language_server", "x rust-analyzer 1", "rust-analyzer"), "Rust keeps the strict prefix");
    }

    #[test]
    fn discovers_installed_dotrush_mono_debuggers_only() {
        let home = std::env::temp_dir().join(format!("craidd-dotrush-{}", std::process::id()));
        let installed = home.join(".vscode/extensions/nromanov.dotrush-26.10.277/extension/bin/DebuggerMono");
        fs::create_dir_all(&installed).unwrap();
        fs::write(installed.join("monodbg.dll"), b"fixture").unwrap();
        // An extension folder without the adapter, and an unrelated publisher, are ignored.
        fs::create_dir_all(home.join(".vscode-oss/extensions/nromanov.dotrush-26.8.1/extension")).unwrap();
        let older = home.join(".vscode-oss/extensions/nromanov.dotrush-26.9.256/extension/bin/DebuggerMono");
        fs::create_dir_all(&older).unwrap();
        fs::write(older.join("monodbg.dll"), b"fixture").unwrap();
        let other = home.join(".vscode/extensions/someone.dotrush-1.0.0/extension/bin/DebuggerMono");
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("monodbg.dll"), b"fixture").unwrap();
        let found = dotrush_mono_debuggers(&home);
        assert_eq!(found.len(), 2);
        assert_eq!(found[1].version, "DotRush 26.9.256 (.vscode-oss)");
        assert_eq!(found[0].role, "unity_debugger");
        assert_eq!(found[0].version, "DotRush 26.10.277 (.vscode)");
        assert!(found[0].path.ends_with("nromanov.dotrush-26.10.277/extension/bin/DebuggerMono/monodbg.dll"));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn opening_a_rust_file_uses_only_tools_outside_every_open_solution() {
        use std::os::unix::fs::symlink;
        let base = std::env::temp_dir().join(format!("craidd-rust-opening-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (ws, own, good, links) = (base.join("ws"), base.join("ws/tools/bin"), base.join("good"), base.join("links"));
        for dir in [&own, &good, &links] { fs::create_dir_all(dir).unwrap(); }
        for tool in ["cargo", "rustc", "wrap"] { fs::write(own.join(tool), "").unwrap(); fs::write(good.join(tool), "").unwrap(); }
        symlink(own.join("rustc"), links.join("rustc")).unwrap();
        let path = |dirs: &[&Path]| std::env::join_paths(dirs).unwrap().into_string().unwrap();
        let open = |chosen: &Path, vars: &[(&str, String)]| rust_opening(
            &|role| Ok(chosen.join(if role == "build" { "cargo" } else { "rustc" })),
            &|key| vars.iter().find(|(name, _)| *name == key).map(|(_, value)| value.into()));
        let limited = |mut env: Vec<(String, String)>| { env.retain(|(name, _)| name != "PATH"); env };
        let outside = vec![("CARGO".to_string(), good.join("cargo").display().to_string()), ("RUSTC".to_string(), good.join("rustc").display().to_string())];

        // Nothing is open: whatever is first on PATH is an ordinary tool.
        assert!(open(&own, &[("PATH", path(&[&own, &good]))]).unwrap().env.is_empty());
        open_solutions::register("rust-opening-test", Some(&ws));
        let clean = open(&good, &[("PATH", path(&[&good]))]).unwrap();
        assert!(clean.env.is_empty(), "an ordinary setup is started as before");

        let first = open(&own, &[("PATH", path(&[&own, &links, Path::new("tools/bin"), &good]))]).unwrap();
        assert_eq!(first.cargo.unwrap(), good.join("cargo"));
        assert_eq!(first.env[0], ("PATH".into(), path(&[&good])), "inside, linked to inside, and relative to the project are left out");
        assert_eq!(limited(first.env), outside);
        for (name, value) in [("CARGO", own.join("cargo")), ("RUSTC", own.join("rustc"))] {
            assert_eq!(open(&good, &[("PATH", path(&[&good])), (name, value.display().to_string())]).unwrap().env, outside, "{name}");
        }
        // Nothing overrides this one, so the server is not started.
        for vars in [[("CARGO_HOME", ws.join("tools"))], [("HOME", ws.join("home"))]] {
            fs::create_dir_all(ws.join("home/.cargo/bin")).unwrap();
            fs::write(ws.join("home/.cargo/bin/cargo"), "").unwrap();
            let vars = vars.map(|(name, value)| (name, value.display().to_string()));
            assert!(open(&good, &[&[("PATH", path(&[&good]))], &vars[..]].concat()).err().unwrap().contains("Keep CARGO_HOME outside"));
        }
        let wrapped = open(&good, &[("PATH", path(&[&good])), ("RUSTC_WRAPPER", own.join("wrap").display().to_string())]).unwrap();
        assert_eq!(wrapped.env, vec![("RUSTC_WRAPPER".to_string(), String::new())]);
        assert!(open(&good, &[("PATH", path(&[&good])), ("RUSTC_WRAPPER", "sccache".into())]).unwrap().env.is_empty());

        let why = open(&own, &[("PATH", path(&[&own]))]).err().unwrap();
        assert!(why.starts_with(&format!("{} is inside the open solution", own.join("cargo").display())), "{why}");
        fs::remove_file(good.join("rustc")).unwrap();
        assert!(open(&good, &[("PATH", path(&[&own, &good]))]).err().unwrap().contains("never runs a rustc"), "one of the two is not enough");
        open_solutions::closed("rust-opening-test");
        assert!(open(&own, &[("PATH", path(&[&own]))]).is_ok(), "allowed again once closed");
        let _ = fs::remove_dir_all(&base);
    }
}
