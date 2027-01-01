//! `adapter::typescript`: TypeScript and JavaScript through the user's own
//! TypeScript 7 native server, `tsc --lsp --stdio` (Stage 4).
//! See docs/feats/editor/intellisense/design-lsp-stage-4-typescript.md.
//!
//! Craidd reads and never writes here. It never installs TypeScript, never
//! runs a server that lives inside the open solution (that would run code the
//! project supplies), and turns off the server's own package downloads.
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde_json::{json, Value};

use crate::commands::toolchain::usable_typescript_version;
use super::adapter::{DiagnosticNote, LanguageAdapter, ProjectRef, Provisional, ResolveNote, ServerContext, ToolRef, WatchRules};

pub(crate) const EXTENSIONS: &[&str] = &["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
/// ◇ Largest `package.json` read.
const MANIFEST_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// The `didOpen` id. It matters: the server uses it before the file name to
/// decide whether JSX is allowed.
pub(crate) fn language_id_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("tsx") => "typescriptreact",
        Some("jsx") => "javascriptreact",
        Some("js" | "mjs" | "cjs") => "javascript",
        _ => "typescript",
    }
}

/// `tsconfig*.json`, `jsconfig.json`, `package.json` and workspace files:
/// they can move the root or change a note, so saving one re-checks the project.
pub(crate) fn is_project_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return false };
    matches!(name, "jsconfig.json" | "package.json" | "pnpm-workspace.yaml") || (name.starts_with("tsconfig") && name.ends_with(".json"))
}

fn read_json(path: &Path) -> Option<Value> {
    let file = std::fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > MANIFEST_MAX_BYTES { return None; }
    let mut text = String::new();
    file.take(MANIFEST_MAX_BYTES).read_to_string(&mut text).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// The project folder and its parents, never above the solution folder. A
/// project outside the solution folder has only itself.
fn upward<'a>(folder: &'a Path, solution: &Path) -> Vec<&'a Path> {
    if !folder.starts_with(solution) { return vec![folder]; }
    folder.ancestors().take_while(|dir| dir.starts_with(solution)).collect()
}

/// The server root, first match: the workspace folder, the nearest folder with
/// a project file, the project folder.
pub(crate) fn server_root(folder: &Path, solution: &Path) -> PathBuf {
    let dirs = upward(folder, solution);
    let workspace = |dir: &&&Path| dir.join("pnpm-workspace.yaml").is_file()
        || read_json(&dir.join("package.json")).is_some_and(|p| p.get("workspaces").is_some_and(|w| w.is_array() || w.is_object()));
    let project = |dir: &&&Path| ["tsconfig.json", "jsconfig.json", "package.json"].iter().any(|name| dir.join(name).is_file());
    dirs.iter().find(workspace).or_else(|| dirs.iter().find(project)).map_or_else(|| folder.to_path_buf(), |dir| dir.to_path_buf())
}

/// The native program beside npm's `tsc` script, so Node need not be on PATH.
/// `None` when the launcher is not npm's (a shim from another package manager,
/// or already the native program); it is then started as it is.
pub(crate) fn native_program(launcher: &Path) -> Option<PathBuf> {
    let arch = match std::env::consts::ARCH { "x86_64" => "x64", "aarch64" => "arm64", "arm" => "arm", other => other };
    let script = launcher.canonicalize().ok()?;
    let package = script.parent()?.parent()?;
    if read_json(&package.join("package.json"))?.get("name")?.as_str()? != "typescript" { return None; }
    let below = Path::new("@typescript").join(format!("typescript-linux-{arch}")).join("lib/tsc");
    std::iter::once(package.join("node_modules")).chain(package.ancestors().filter(|d| d.ends_with("node_modules")).map(Path::to_path_buf))
        .map(|modules| modules.join(&below)).find(|program| program.is_file())
}

/// Why a server program may not be run: it is inside this solution, or one open
/// in any window. Checked before anything runs it.
pub(crate) fn inside_solution(program: &Path, solution: &Path) -> Option<String> {
    use crate::open_solutions::{contains, explain, leads_inside};
    (leads_inside(program, solution) || contains(program)).then(|| explain(program, "typescript"))
}

/// The TypeScript the project itself builds with, read and never run.
fn project_version(folder: &Path, solution: &Path) -> Option<String> {
    upward(folder, solution).iter()
        .find_map(|dir| read_json(&dir.join("node_modules/typescript/package.json"))?.get("version")?.as_str().map(String::from))
}

/// The TypeScript range the nearest `package.json` that names one asks for.
fn asked_version(folder: &Path, solution: &Path) -> Option<String> {
    upward(folder, solution).iter().find_map(|dir| {
        let package = read_json(&dir.join("package.json"))?;
        ["devDependencies", "dependencies"].iter().find_map(|key| package.get(key)?.get("typescript")?.as_str().map(String::from))
    })
}

/// The major of a version or a plain range (`5.8.3`, `~5.8.3`, `^5`, `5.x`).
/// A range that can mean several, or a tag, is not guessed.
fn major(version: &str) -> Option<u32> {
    let plain = version.trim().trim_start_matches(['~', '^', '=', 'v']);
    if plain.contains([' ', '|']) { return None; }
    plain.split(['.', '-']).next()?.parse().ok()
}

/// What to add to the server's errors about options only older versions have.
/// The build is spoken for only when the project says what it builds with.
fn removed_options(editor: &str, installed: Option<&str>, asked: Option<&str>) -> (Option<String>, Vec<DiagnosticNote>) {
    let known = installed.or(asked).filter(|v| major(v).is_some());
    if known.is_some_and(|v| major(v) == major(editor)) { return (None, vec![]); }
    let (note, build) = match (installed, known) {
        (Some(own), _) => (Some(format!("Editor: TypeScript {editor}. This project builds with {own}.")), "Your build is not affected.".to_string()),
        (None, Some(asked)) => (Some(format!("Editor: TypeScript {editor}. This project asks for {asked}, which is not installed.")),
            format!("package.json asks for TypeScript {asked}, so your build is not affected.")),
        (None, None) => (None, "If your build uses an older TypeScript, it can still support this.".into()),
    };
    (note, vec![
        DiagnosticNote { codes: &["5102", "5108"], contains: "", append: format!("TypeScript 7 no longer supports this option. {build}"), chip: None },
        // Without `paths`, every import that relies on `baseUrl` is falsely reported missing.
        DiagnosticNote { codes: &["5102"], contains: "'baseUrl'", append: String::new(),
            chip: Some(format!("TypeScript 7 ignores this project's baseUrl, so imports that rely on it can show as missing. {build}")) },
    ])
}

/// The install command for the package manager whose lock file is there.
fn install_command(dirs: &[&Path]) -> &'static str {
    for dir in dirs {
        for (lock, command) in [("pnpm-lock.yaml", "pnpm install"), ("yarn.lock", "yarn install"), ("bun.lock", "bun install"),
            ("bun.lockb", "bun install"), ("package-lock.json", "npm install")] {
            if dir.join(lock).is_file() { return command; }
        }
    }
    "npm install"
}

/// Dependencies are listed but not installed: every import is unresolved.
fn not_installed(folder: &Path, solution: &Path) -> Option<Provisional> {
    let dirs = upward(folder, solution);
    let lists = |dir: &&&Path| read_json(&dir.join("package.json")).is_some_and(|p| ["dependencies", "devDependencies"].iter()
        .any(|key| p.get(key).and_then(Value::as_object).is_some_and(|d| !d.is_empty())));
    dirs.iter().find(lists)?;
    if dirs.iter().any(|dir| dir.join("node_modules").is_dir() || dir.join(".pnp.cjs").is_file()) { return None; }
    Some(Provisional {
        missing: "node_modules".into(),
        consequence: "the project's packages are not installed, so their imports show as errors".into(),
        fix: format!("Run {}; the results then correct themselves", install_command(&dirs)),
    })
}

type Stamp = (Option<SystemTime>, u64);

pub(crate) struct TypeScriptAdapter {
    language: &'static str,
    /// The launcher for a project language, not yet checked or run.
    tool: Box<dyn Fn(&str) -> Result<PathBuf, String> + Send + Sync>,
    /// `--version` output of a program that passed the trust check.
    version: Box<dyn Fn(&Path) -> Result<String, String> + Send + Sync>,
    versions: Mutex<HashMap<PathBuf, (Stamp, Result<String, String>)>>,
}

impl TypeScriptAdapter {
    pub(crate) fn new(language: &'static str) -> Self {
        Self::with(language, crate::commands::toolchain::typescript_launcher, crate::commands::toolchain::version_line)
    }

    pub(crate) fn with(language: &'static str, tool: impl Fn(&str) -> Result<PathBuf, String> + Send + Sync + 'static,
        version: impl Fn(&Path) -> Result<String, String> + Send + Sync + 'static) -> Self {
        Self { language, tool: Box::new(tool), version: Box::new(version), versions: Mutex::default() }
    }

    /// Asked again only when the file changes, so an upgrade in place is seen.
    fn version_of(&self, program: &Path) -> Result<String, String> {
        let meta = std::fs::metadata(program).map_err(|e| format!("{} could not be read: {e}", program.display()))?;
        let stamp = (meta.modified().ok(), meta.len());
        let mut cache = self.versions.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((old, found)) = cache.get(program) { if *old == stamp { return found.clone(); } }
        let found = (self.version)(program).and_then(|line| usable_typescript_version(&line));
        cache.insert(program.to_path_buf(), (stamp, found.clone()));
        found
    }
}

/// Answers to `workspace/configuration`. Every section the server asks for is
/// answered: with null it would run `npm install` to fetch type packages (S4-8).
pub(crate) fn settings() -> Value {
    json!({
        "js/ts": { "tsserver": { "automaticTypeAcquisition": { "enabled": false } } },
        "typescript": { "disableAutomaticTypeAcquisition": true },
        "javascript": {},
        "editor": {},
    })
}

impl LanguageAdapter for TypeScriptAdapter {
    fn language(&self) -> &'static str { self.language }
    /// TypeScript and JavaScript projects with one root share one server.
    fn family(&self) -> &'static str { "typescript" }
    fn document_extensions(&self) -> &'static [&'static str] { EXTENSIONS }
    fn configuration_section(&self) -> &'static str { "typescript" }
    fn language_id(&self, path: &Path) -> Option<&'static str> { Some(language_id_for(path)) }
    fn target_language_id(&self, path: &Path) -> Option<&'static str> { Some(language_id_for(path)) }
    fn is_manifest(&self, path: &Path) -> bool { is_project_file(path) }
    fn manifests_recheck(&self) -> bool { true }
    fn forget(&self, _folder: &Path) { self.versions.lock().unwrap_or_else(|p| p.into_inner()).clear(); }

    fn resolve(&self, project: &ProjectRef) -> Result<ServerContext, ResolveNote> {
        let solution = &project.solution_root;
        let launcher = (self.tool)(self.language).map_err(ResolveNote)?;
        if let Some(why) = inside_solution(&launcher, solution) { return Err(ResolveNote(why)); }
        let program = native_program(&launcher).unwrap_or_else(|| launcher.clone());
        if let Some(why) = inside_solution(&program, solution) { return Err(ResolveNote(why)); }
        let version = self.version_of(&program).map_err(|why| ResolveNote(format!("{} ({})", why, launcher.display())))?;

        let (note, diagnostic_notes) = removed_options(&version, project_version(&project.folder, solution).as_deref(),
            asked_version(&project.folder, solution).as_deref());
        let notes = note.into_iter().collect();
        Ok(ServerContext {
            implementation: ToolRef { path: program, version },
            args: vec!["--lsp".into(), "--stdio".into()],
            root: server_root(&project.folder, solution),
            projects: vec![project.clone()],
            init_options: json!({}), settings: Some(settings()), env: vec![], runs_nothing_else: false,
            lsp_language_id: "typescript", section: "typescript",
            experimental: Value::Null, reload_method: None, manifests: None,
            notes, launch_lines: vec![],
            provisional: not_installed(&project.folder, solution),
            // Every completion item carries `data`; only these can still gain edits.
            owned_accept_key: Some("autoImport"),
            edits_code: true,
            diagnostic_notes,
            watch: Some(WATCH),
        })
    }
}

/// What the server must be told about, measured in the Stage 4 qualification.
/// `npm install` is reported as `node_modules` created: that alone refreshes
/// packages updated in place, and reporting the lock file does not.
pub(crate) const WATCH: WatchRules = WatchRules {
    extensions: &["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json"],
    skip: &[".git", "target", "dist", "build", ".cache"],
    packages: "node_modules",
    package_markers: &[".package-lock.json", ".modules.yaml", ".yarn-state.yml"],
    project_file: is_project_file,
};

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Drop for Dir { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    fn dir(name: &str) -> Dir {
        let path = std::env::temp_dir().join(format!("craidd-ts-{name}-{}-{}", std::process::id(),
            SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&path).unwrap();
        Dir(path.canonicalize().unwrap())
    }
    fn write(path: PathBuf, text: &str) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, text).unwrap(); }
    fn project(folder: &Path, solution: &Path) -> ProjectRef {
        ProjectRef { id: folder.display().to_string(), name: "p".into(), language: "typescript".into(), folder: folder.into(),
            solution_root: solution.into(), build_dir: None, build_root: None, build_refused: None }
    }
    /// npm's global layout with the platform package nested, as `npm install -g typescript` makes it.
    fn install(prefix: &Path) -> PathBuf {
        let package = prefix.join("lib/node_modules/typescript");
        write(package.join("package.json"), r#"{"name":"typescript","version":"7.1.2"}"#);
        write(package.join("bin/tsc"), "#!/usr/bin/env node\n");
        for arch in ["x64", "arm64"] { write(package.join(format!("node_modules/@typescript/typescript-linux-{arch}/lib/tsc")), "native"); }
        std::fs::create_dir_all(prefix.join("bin")).unwrap();
        std::os::unix::fs::symlink("../lib/node_modules/typescript/bin/tsc", prefix.join("bin/tsc")).unwrap();
        prefix.join("bin/tsc")
    }
    fn adapter(language: &'static str, launcher: &Path, version: &'static str) -> TypeScriptAdapter {
        let launcher = launcher.to_path_buf();
        TypeScriptAdapter::with(language, move |_| Ok(launcher.clone()), move |_| Ok(version.into()))
    }

    #[test]
    fn npms_launcher_resolves_to_the_native_program_beside_it() {
        let home = dir("native");
        let launcher = install(&home.0);
        let native = native_program(&launcher).unwrap();
        assert!(native.starts_with(home.0.join("lib/node_modules/typescript/node_modules/@typescript")) && native.ends_with("lib/tsc"), "{}", native.display());
        // A hoisted platform package, as in a plain folder install.
        let flat = dir("flat");
        write(flat.0.join("node_modules/typescript/package.json"), r#"{"name":"typescript"}"#);
        write(flat.0.join("node_modules/typescript/bin/tsc"), "");
        for arch in ["x64", "arm64"] { write(flat.0.join(format!("node_modules/@typescript/typescript-linux-{arch}/lib/tsc")), ""); }
        assert!(native_program(&flat.0.join("node_modules/typescript/bin/tsc")).unwrap().starts_with(flat.0.join("node_modules/@typescript")));
        // A shim, the native program itself, or a missing platform package: started as it is.
        write(home.0.join("shim/tsc"), "#!/bin/sh\n");
        assert_eq!(native_program(&home.0.join("shim/tsc")), None);
        assert_eq!(native_program(&native), None);
        std::fs::remove_dir_all(home.0.join("lib/node_modules/typescript/node_modules")).unwrap();
        assert_eq!(native_program(&launcher), None);
    }

    #[test]
    fn a_server_inside_the_solution_is_refused_before_it_is_run() {
        let ws = dir("trust");
        let outside = dir("trust-tools");
        let never = |launcher: PathBuf| TypeScriptAdapter::with("typescript", move |_| Ok(launcher.clone()), |p| panic!("ran {}", p.display()));
        let own = install(&ws.0.join("tools"));
        // Its own path.
        assert!(never(own.clone()).resolve(&project(&ws.0, &ws.0)).unwrap_err().0.contains("inside the open solution"));
        // A symlink outside that leads in, and one inside that leads out.
        std::os::unix::fs::symlink(&own, outside.0.join("tsc")).unwrap();
        assert!(never(outside.0.join("tsc")).resolve(&project(&ws.0, &ws.0)).unwrap_err().0.contains("inside the open solution"));
        let good = install(&outside.0.join("good"));
        std::os::unix::fs::symlink(&good, ws.0.join("tsc")).unwrap();
        assert!(never(ws.0.join("tsc")).resolve(&project(&ws.0, &ws.0)).unwrap_err().0.contains("inside the open solution"));
        // The solution itself opened through a symlink.
        std::os::unix::fs::symlink(&ws.0, outside.0.join("ws")).unwrap();
        assert!(never(own).resolve(&project(&outside.0.join("ws"), &outside.0.join("ws"))).unwrap_err().0.contains("inside the open solution"));
        assert!(adapter("typescript", &good, "Version 7.1.2").resolve(&project(&ws.0, &ws.0)).is_ok());
    }

    #[test]
    fn the_context_starts_the_native_server_with_downloads_off() {
        let ws = dir("context");
        let tools = dir("context-tools");
        let launcher = install(&tools.0);
        let context = adapter("typescript", &launcher, "Version 7.1.2").resolve(&project(&ws.0, &ws.0)).unwrap();
        assert!(context.implementation.path.ends_with("lib/tsc"));
        assert_eq!((context.implementation.version.as_str(), context.args.join(" ").as_str()), ("7.1.2", "--lsp --stdio"));
        assert!(super::super::caps::client_capabilities(true, context.own_launch_spec().edits_code, &json!({}))["textDocument"].get("rename").is_some(), "only this server is");
        let spec = context.own_launch_spec();
        assert_eq!(spec.configuration["js/ts"]["tsserver"]["automaticTypeAcquisition"]["enabled"], json!(false));
        assert_eq!(spec.configuration["typescript"]["disableAutomaticTypeAcquisition"], json!(true));
        for section in ["js/ts", "typescript", "javascript", "editor"] { assert!(spec.configuration[section].is_object(), "{section} is never answered with null"); }
        assert!(!format!("{:?}", spec).contains("runExternalCode"));
        let old = adapter("typescript", &launcher, "Version 6.0.2").resolve(&project(&ws.0, &ws.0)).unwrap_err().0;
        assert!(old.starts_with("TypeScript 6.0.2 found; IntelliSense needs 7 or later"), "{old}");
    }

    #[test]
    fn an_upgrade_in_place_is_seen_and_an_unchanged_program_is_asked_once() {
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::sync::Arc;
        let ws = dir("upgrade");
        let tools = dir("upgrade-tools");
        let program = tools.0.join("tsc");
        write(program.clone(), "one");
        let asked = Arc::new(AtomicU32::new(0));
        let (path, count) = (program.clone(), asked.clone());
        let adapter = TypeScriptAdapter::with("typescript", move |_| Ok(path.clone()),
            move |_| Ok(format!("Version 7.{}.0", count.fetch_add(1, Ordering::Relaxed))));
        let version = || adapter.resolve(&project(&ws.0, &ws.0)).unwrap().implementation.version;
        assert_eq!((version(), version()), ("7.0.0".to_string(), "7.0.0".to_string()));
        write(program, "two, longer");
        assert_eq!(version(), "7.1.0");
        assert_eq!(asked.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn the_root_is_the_workspace_then_the_nearest_project_file_and_never_above_the_solution() {
        let base = dir("roots");
        write(base.0.join("package.json"), r#"{"workspaces":["*"]}"#); // above the solution: never used
        let ws = base.0.join("ws");
        let app = ws.join("packages/app");
        std::fs::create_dir_all(app.join("src")).unwrap();
        assert_eq!(server_root(&app, &ws), app, "nothing found: the project folder");
        write(ws.join("package.json"), "{}");
        assert_eq!(server_root(&app, &ws), ws, "the nearest project file, here at the solution root");
        write(app.join("tsconfig.json"), "{}");
        assert_eq!(server_root(&app.join("src"), &ws), app, "a frontend project declared at src");
        write(ws.join("package.json"), r#"{"workspaces":{"packages":["packages/*"]}}"#);
        assert_eq!(server_root(&app, &ws), ws, "a workspace wins over a nearer tsconfig");
        write(ws.join("package.json"), "{ not json");
        assert_eq!(server_root(&app, &ws), app, "an unreadable manifest names no workspace");
        write(ws.join("packages/pnpm-workspace.yaml"), "packages: ['*']\n");
        assert_eq!(server_root(&app, &ws), ws.join("packages"));
        assert_eq!(server_root(&base.0.join("elsewhere"), &ws), base.0.join("elsewhere"), "outside the solution: only itself");
    }

    #[test]
    fn typescript_and_javascript_projects_with_one_root_share_a_server_and_other_roots_do_not() {
        let ws = dir("share");
        let tools = dir("share-tools");
        let launcher = install(&tools.0);
        write(ws.0.join("package.json"), r#"{"workspaces":["*"]}"#);
        for name in ["a", "b"] { write(ws.0.join(name).join("package.json"), "{}"); }
        let (ts, js) = (adapter("typescript", &launcher, "Version 7.1.2"), adapter("javascript", &launcher, "Version 7.1.2"));
        let identity = |adapter: &TypeScriptAdapter, name: &str| adapter.resolve(&project(&ws.0.join(name), &ws.0)).unwrap().identity();
        assert_eq!(identity(&ts, "a"), identity(&js, "b"));
        assert_eq!(ts.family(), js.family());
        write(ws.0.join("package.json"), "{}");
        assert_ne!(identity(&ts, "a"), identity(&js, "b"), "unrelated roots");
    }

    #[test]
    fn language_ids_follow_the_extension() {
        for (name, id) in [("a.ts", "typescript"), ("a.mts", "typescript"), ("a.cts", "typescript"), ("a.d.ts", "typescript"), ("a.tsx", "typescriptreact"),
            ("a.js", "javascript"), ("a.mjs", "javascript"), ("a.cjs", "javascript"), ("a.jsx", "javascriptreact"), ("A.TSX", "typescriptreact")] {
            assert_eq!(language_id_for(Path::new(name)), id, "{name}");
        }
        for (name, is) in [("tsconfig.json", true), ("tsconfig.app.json", true), ("jsconfig.json", true), ("package.json", true), ("pnpm-workspace.yaml", true),
            ("package-lock.json", false), ("Cargo.toml", false), ("tsconfig.ts", false)] {
            assert_eq!(is_project_file(&Path::new("/p").join(name)), is, "{name}");
        }
    }

    #[test]
    fn a_different_project_version_is_said_openly_and_the_same_major_is_not() {
        let ws = dir("mismatch");
        let tools = dir("mismatch-tools");
        let adapter = adapter("typescript", &install(&tools.0), "Version 7.1.2");
        let resolve = || adapter.resolve(&project(&ws.0.join("app"), &ws.0)).unwrap();
        // Nothing says what the build uses: the option is explained, the build is not spoken for.
        let context = resolve();
        assert!(context.notes.is_empty());
        for text in [Some(&context.diagnostic_notes[0].append), context.diagnostic_notes[1].chip.as_ref()] {
            assert!(text.unwrap().ends_with("If your build uses an older TypeScript, it can still support this."), "{text:?}");
        }
        for (range, known) in [("~5.8.3", true), ("^5", true), ("5.x", true), ("latest", false), (">=4 <8", false), ("^5 || ^7", false), ("workspace:*", false)] {
            write(ws.0.join("package.json"), &json!({ "devDependencies": { "typescript": range } }).to_string());
            let context = resolve();
            assert_eq!(context.diagnostic_notes[1].chip.as_ref().unwrap().ends_with(&format!("package.json asks for TypeScript {range}, so your build is not affected.")), known, "{range}");
            assert_eq!(context.notes, if known { vec![format!("Editor: TypeScript 7.1.2. This project asks for {range}, which is not installed.")] } else { vec![] });
        }
        write(ws.0.join("package.json"), r#"{"dependencies":{"typescript":"^7.0.0"}}"#);
        assert!(resolve().diagnostic_notes.is_empty(), "the build rejects the option too");
        write(ws.0.join("node_modules/typescript/package.json"), r#"{"name":"typescript","version":"5.8.3"}"#);
        let context = resolve();
        assert_eq!(context.notes, ["Editor: TypeScript 7.1.2. This project builds with 5.8.3."]);
        assert_eq!(context.diagnostic_notes[0].append, "TypeScript 7 no longer supports this option. Your build is not affected.");
        assert!(context.diagnostic_notes[1].chip.as_ref().unwrap().contains("baseUrl"));
        write(ws.0.join("node_modules/typescript/package.json"), r#"{"name":"typescript","version":"7.0.0"}"#);
        assert!(resolve().notes.is_empty() && resolve().diagnostic_notes.is_empty());
    }

    #[test]
    fn dependencies_without_node_modules_are_provisional_until_installed() {
        let ws = dir("provisional");
        let app = ws.0.join("app");
        std::fs::create_dir_all(&app).unwrap();
        assert_eq!(not_installed(&app, &ws.0), None, "no package.json");
        write(app.join("package.json"), r#"{"dependencies":{}}"#);
        assert_eq!(not_installed(&app, &ws.0), None, "nothing to install");
        write(app.join("package.json"), r#"{"devDependencies":{"vite":"7"}}"#);
        assert!(not_installed(&app, &ws.0).unwrap().fix.starts_with("Run npm install"));
        write(ws.0.join("pnpm-lock.yaml"), "");
        assert!(not_installed(&app, &ws.0).unwrap().fix.starts_with("Run pnpm install"));
        std::fs::create_dir_all(ws.0.join("node_modules")).unwrap();
        assert_eq!(not_installed(&app, &ws.0), None, "installed at the workspace root");
    }
}
