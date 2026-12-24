//! `adapter::clangd`: C and C++ through the user's own `clangd` (Stage 2).
//! See docs/feats/editor/intellisense/design-lsp-stage-2-clangd.md.
//!
//! Craidd reads and never writes: it never creates `compile_commands.json`,
//! `compile_flags.txt` or `.clangd`, and never links or copies anything into
//! the source tree. Everything here is a bounded file read; nothing runs a
//! subprocess. Background indexing (S2-4) and database reloads (S2-7) are
//! deferred, so no indexing flag is passed and a changed database needs ↻
//! Restart.
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde_json::{json, Value};

use super::adapter::{LanguageAdapter, ProjectRef, ResolveNote, ServerContext, ToolRef};

/// Every extension the `cpp` project language owns (`languages.ts`), S2-2.
pub(crate) const EXTENSIONS: &[&str] = &["cpp", "cc", "cxx", "c", "h", "hpp", "hxx"];
/// ◇ Largest `CMakeCache.txt` read for the source directory.
const CACHE_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// ◇ Largest `compile_commands.json` read for compiler paths. A bigger
/// database is still passed to clangd; only `--query-driver` is skipped.
const DATABASE_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// The banner the philosophy asks for when no database can be seen (S2-3).
pub(crate) const EXPORT_HINT: &str = "For CMake, configure with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON to produce compile_commands.json";

/// The `didOpen` id by extension: `c` for C sources, `cpp` for everything
/// else, headers included (clangd infers a header's command from the
/// database, not from this id).
pub(crate) fn language_id_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("c") => "c",
        _ => "cpp",
    }
}

/// The selected CMake slot's build directory, contained within the slot's
/// working directory as in the debug pairing code: no `..`, nothing outside
/// it, and no symlink that escapes. `args` are the slot's arguments
/// (`--build <dir> …`); anything else has no build directory. Returns the
/// directory and the canonical folder it is contained in.
pub(crate) fn contained_build_dir(cwd: &Path, args: &[String]) -> Result<(PathBuf, PathBuf), String> {
    if args.first().map(String::as_str) != Some("--build") { return Err("not a CMake --build slot".into()); }
    let directory = args.get(1).ok_or("the CMake slot names no build directory")?;
    let root = cwd.canonicalize().map_err(|e| format!("the slot's working directory is unavailable: {e}"))?;
    let build = root.join(directory);
    let escapes = !build.starts_with(&root) || Path::new(directory).components().any(|c| c == Component::ParentDir)
        || (build.exists() && !build.canonicalize().map_err(|e| e.to_string())?.starts_with(&root));
    if escapes { return Err(format!("the build directory {} must stay within its project ({})", build.display(), root.display())); }
    let build = if build.exists() { build.canonicalize().map_err(|e| e.to_string())? } else { build };
    Ok((build, root))
}

fn read_capped(path: &Path, cap: u64) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| match e.kind() {
        // IDE run N2: name the file, never a bare OS error.
        std::io::ErrorKind::NotFound => format!("{} does not exist", path.display()),
        _ => format!("{} could not be read ({e})", path.display()),
    })?;
    if file.metadata().map_err(|e| e.to_string())?.len() > cap { return Err(format!("{} is larger than {} bytes", path.display(), cap)); }
    let mut bytes = vec![];
    file.take(cap + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > cap { return Err(format!("{} is larger than {} bytes", path.display(), cap)); }
    Ok(bytes)
}

/// `CMAKE_HOME_DIRECTORY` from `<build>/CMakeCache.txt` (S2-11). An internal
/// CMake entry, so every failure is an `Err` the caller turns into a note.
pub(crate) fn cmake_home(build: &Path) -> Result<PathBuf, String> {
    let cache = build.join("CMakeCache.txt");
    let bytes = read_capped(&cache, CACHE_MAX_BYTES).map_err(|why| if cache.exists() { why }
        else { format!("{} does not exist; the build directory has not been configured yet", cache.display()) })?;
    let text = String::from_utf8_lossy(&bytes);
    let value = text.lines()
        .find_map(|line| line.strip_prefix("CMAKE_HOME_DIRECTORY:").and_then(|rest| rest.split_once('=')).map(|(_, v)| v.trim()))
        .ok_or("CMakeCache.txt has no CMAKE_HOME_DIRECTORY")?;
    let path = PathBuf::from(value);
    if !path.is_absolute() { return Err(format!("CMAKE_HOME_DIRECTORY is not absolute ({value})")); }
    path.canonicalize().map_err(|e| format!("CMAKE_HOME_DIRECTORY {value} is unavailable: {e}"))
}

/// The first word of a shell command line, honouring simple quotes.
fn first_word(command: &str) -> Option<String> {
    let mut word = String::new();
    let mut quote = None;
    let mut chars = command.trim_start().chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (None, '\'' | '"') => quote = Some(c),
            (Some(q), c) if c == q => quote = None,
            (None, '\\') => { if let Some(next) = chars.next() { word.push(next); } }
            (None, c) if c.is_whitespace() => break,
            (_, c) => word.push(c),
        }
    }
    (!word.is_empty()).then_some(word)
}

/// The compilers a database's commands run, as given (S2-5). Only these, and
/// Craidd's own discovered compiler, are allowed for `--query-driver`.
pub(crate) fn database_compilers(database: &Path) -> Result<Vec<String>, String> {
    let bytes = read_capped(database, DATABASE_MAX_BYTES)?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|e| format!("compile_commands.json is not JSON: {e}"))?;
    let entries = value.as_array().ok_or("compile_commands.json is not a list")?;
    let mut found: Vec<String> = entries.iter().filter_map(|entry| {
        let from_arguments = entry.get("arguments").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).map(String::from);
        from_arguments.or_else(|| entry.get("command").and_then(Value::as_str).and_then(first_word))
    }).collect();
    found.sort();
    found.dedup();
    Ok(found)
}

/// Exact absolute paths only, never a pattern: `--query-driver` takes globs
/// separated by commas, so a path with a glob character or a comma would
/// authorise more than itself and is left out with a note.
pub(crate) fn query_drivers(compilers: &[String], discovered: Option<PathBuf>, find: &dyn Fn(&str) -> Option<PathBuf>) -> (Vec<String>, Vec<String>) {
    let mut paths = vec![];
    let mut skipped = vec![];
    let candidates = compilers.iter().map(|c| (c.clone(), true)).chain(discovered.map(|d| (d.to_string_lossy().into_owned(), false)));
    for (compiler, from_database) in candidates {
        let path = if Path::new(&compiler).is_absolute() { Some(PathBuf::from(&compiler)) }
            else if Path::new(&compiler).components().count() == 1 { find(&compiler) }
            else { None };
        let Some(path) = path else {
            if from_database { skipped.push(format!("{compiler} (not an absolute path or a program on PATH)")); }
            continue;
        };
        let text = path.to_string_lossy().into_owned();
        if text.contains(['*', '?', '[', ']', '{', '}', ',']) { skipped.push(format!("{text} (contains a pattern character)")); continue; }
        paths.push(text);
    }
    paths.sort();
    paths.dedup();
    (paths, skipped)
}

/// What clangd's own search would find from the project folder upward: a
/// database in a folder or its `build/`, or a `compile_flags.txt` (S2-3,
/// step 2). Read-only existence checks.
pub(crate) fn own_search(folder: &Path) -> Option<PathBuf> {
    folder.ancestors().find_map(|dir| {
        [dir.join("compile_commands.json"), dir.join("build").join("compile_commands.json"), dir.join("compile_flags.txt")]
            .into_iter().find(|candidate| candidate.is_file())
    })
}

/// IDE run N5: a candidate inside the project folder that a symlink takes
/// outside it. Craidd refuses such a build folder, so clangd must not reach
/// it by its own search either; returns where it really is.
pub(crate) fn escapes_project(candidate: &Path, folder: &Path) -> Option<PathBuf> {
    let folder = folder.canonicalize().ok()?;
    if !candidate.starts_with(&folder) { return None; }   // an ancestor's database: clangd's search by design (S2-3)
    let real = candidate.canonicalize().ok()?;
    (!real.starts_with(&folder)).then_some(real)
}

type Stamp = Option<(SystemTime, u64)>;
fn stamp(path: &Path) -> Stamp {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

pub(crate) struct ClangdAdapter {
    tool: Box<dyn Fn() -> Result<ToolRef, String> + Send + Sync>,
    compiler: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    find: Box<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>,
    /// Compilers per database, keyed by its stamp: a large database is not
    /// parsed again on every attach.
    compilers: Mutex<HashMap<PathBuf, (Stamp, Result<Vec<String>, String>)>>,
}

impl ClangdAdapter {
    pub(crate) fn new() -> Self {
        Self::with(
            || crate::commands::toolchain::resolve_tool_entry("cpp", "language_server")
                .map(|tool| ToolRef { path: PathBuf::from(tool.path), version: tool.version }),
            || crate::commands::toolchain::resolve_tool("cpp", "compiler").ok(),
            crate::commands::toolchain::find_executable)
    }

    pub(crate) fn with(tool: impl Fn() -> Result<ToolRef, String> + Send + Sync + 'static,
        compiler: impl Fn() -> Option<PathBuf> + Send + Sync + 'static,
        find: impl Fn(&str) -> Option<PathBuf> + Send + Sync + 'static) -> Self {
        Self { tool: Box::new(tool), compiler: Box::new(compiler), find: Box::new(find), compilers: Mutex::default() }
    }

    fn compilers_of(&self, database: &Path) -> Result<Vec<String>, String> {
        let now = stamp(database);
        let mut cache = self.compilers.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((old, found)) = cache.get(database) { if *old == now { return found.clone(); } }
        let found = database_compilers(database);
        cache.insert(database.to_path_buf(), (now, found.clone()));
        found
    }
}

impl LanguageAdapter for ClangdAdapter {
    fn language(&self) -> &'static str { "cpp" }
    fn document_extensions(&self) -> &'static [&'static str] { EXTENSIONS }
    fn configuration_section(&self) -> &'static str { "clangd" }
    fn language_id(&self, path: &Path) -> Option<&'static str> { Some(language_id_for(path)) }
    fn forget(&self, _folder: &Path) { self.compilers.lock().unwrap_or_else(|p| p.into_inner()).clear(); }

    fn resolve(&self, project: &ProjectRef) -> Result<ServerContext, ResolveNote> {
        let implementation = (self.tool)().map_err(ResolveNote)?;
        let mut notes = vec![];
        let mut launch_lines = vec![];
        let mut provisional = None;
        // S2-9: errors only; the bounded stderr ring is the fallback.
        let mut args = vec!["--log=error".to_string()];

        // Server root (S2-11): the CMake source directory, else the project folder.
        let root = match project.build_dir.as_deref().map(cmake_home) {
            // IDE run N6: the same containment as the build folder; a cache copied from another tree points elsewhere.
            Some(Ok(home)) => {
                let bound = project.build_root.clone().or_else(|| project.folder.canonicalize().ok()).unwrap_or_else(|| project.folder.clone());
                if home.starts_with(&bound) { home } else {
                    notes.push(format!("The clangd root is the project folder {}, because CMAKE_HOME_DIRECTORY in {} is {}, which is outside {}",
                        project.folder.display(), project.build_dir.as_ref().unwrap().join("CMakeCache.txt").display(), home.display(), bound.display()));
                    project.folder.clone()
                }
            }
            Some(Err(why)) => {
                notes.push(format!("The clangd root is the project folder {}, because the CMake source directory could not be read: {why}", project.folder.display()));
                project.folder.clone()
            }
            None => project.folder.clone(),
        };

        // The compilation database (S2-3): the selected build directory, then clangd's own search, then the banner.
        let database = project.build_dir.as_ref().map(|b| b.join("compile_commands.json")).filter(|d| d.is_file());
        match (&database, &project.build_dir) {
            (Some(database), Some(build)) => {
                args.push(format!("--compile-commands-dir={}", build.display()));
                launch_lines.push(format!("[clangd] compilation database: {}", database.display()));
                // S2-5: exact compiler paths from that database and Craidd's discovery; never a wildcard.
                match self.compilers_of(database) {
                    Ok(compilers) => {
                        let (drivers, skipped) = query_drivers(&compilers, (self.compiler)(), &*self.find);
                        if !drivers.is_empty() {
                            launch_lines.push(format!("[clangd] may run these compilers to learn their system include paths: {}", drivers.join(", ")));
                            args.push(format!("--query-driver={}", drivers.join(",")));
                        }
                        for skip in skipped { launch_lines.push(format!("[clangd] not allowed to query {skip}")); }
                    }
                    Err(why) => launch_lines.push(format!("[clangd] compiler paths not read ({why}); no --query-driver")),
                }
            }
            (None, build) => {
                let searched = own_search(&project.folder);
                // One wording for the place, so a refused slot never reads as "not selected" (IDE run N5).
                let place = match (build, &project.build_refused) {
                    (Some(b), _) => format!("in {}", b.display()),
                    (None, Some(why)) => format!("(the selected build folder was not used: {why})"),
                    (None, None) => "(no CMake build directory is selected)".into(),
                };
                let escaping = searched.as_ref().and_then(|found| escapes_project(found, &project.folder).map(|real| (found.clone(), real)));
                match (searched, escaping) {
                    (Some(_), Some((found, real))) => {
                        // IDE run N5: pin clangd's search to the project folder, so it cannot follow the link Craidd refused.
                        args.push(format!("--compile-commands-dir={}", project.folder.display()));
                        notes.push(format!("No compilation database {place}. {} resolves outside the project ({}), so clangd is kept from using it", found.display(), real.display()));
                        launch_lines.push(format!("[clangd] --compile-commands-dir pinned to the project folder: {} leads outside the project to {}", found.display(), real.display()));
                        provisional = Some(super::adapter::Provisional {
                            missing: format!("a compilation database inside the project ({} leads outside it, to {})", found.display(), real.display()),
                            consequence: "clangd is guessing the compiler flags, so its diagnostics are provisional, and clangd writes no index outside the project".into(),
                            fix: "Use a build folder inside the project rather than a symlink that leaves it, turn on CMAKE_EXPORT_COMPILE_COMMANDS, Build the selected configuration, then press ↻ Restart".into(),
                        });
                    }
                    (Some(found), None) => {
                        notes.push(format!("No compilation database {place}; clangd uses {} from its own search", found.display()));
                        launch_lines.push(format!("[clangd] no --compile-commands-dir; clangd's own search finds {}", found.display()));
                        // IDE run N10: a database found while another build folder is selected is that other configuration's.
                        if let (Some(b), true) = (build, found.file_name().is_some_and(|n| n == "compile_commands.json")) {
                            provisional = Some(super::adapter::Provisional {
                                missing: format!("compile_commands.json in {} (the selected configuration has not been configured)", b.display()),
                                consequence: format!("clangd found {} by its own search, which belongs to a different build configuration, so its flags may not match the selected one", found.display()),
                                fix: "Build the selected configuration with CMAKE_EXPORT_COMPILE_COMMANDS on, then press ↻ Restart".into(),
                            });
                        }
                    }
                    (None, _) => {
                        notes.push(format!("No compilation database found {place}; clangd uses a generic fallback command. {EXPORT_HINT}"));
                        launch_lines.push(format!("[clangd] no compilation database found; {EXPORT_HINT}"));
                        // IDE run N1: the diagnostics that follow are guesses; the frontend marks them so and says how to fix it.
                        provisional = Some(super::adapter::Provisional {
                            missing: match build {
                                Some(b) => format!("compile_commands.json in {}", b.display()),
                                None => format!("compile_commands.json {place}"),
                            },
                            consequence: "clangd is guessing the compiler flags, so its diagnostics (for example 'file not found' on project headers) are provisional".into(),
                            fix: match (build, &project.build_refused) {
                                (None, Some(_)) => "Use a build folder inside the project (no '..', no symlink that leaves it), turn on CMAKE_EXPORT_COMPILE_COMMANDS, Build it, then press ↻ Restart".into(),
                                (Some(_), _) => "Turn on the export in the project: set(CMAKE_EXPORT_COMPILE_COMMANDS ON) in CMakeLists.txt, or -DCMAKE_EXPORT_COMPILE_COMMANDS=ON in your preset or cache; then Build the selected configuration and press ↻ Restart".into(),
                                (None, None) => "Select a CMake Build configuration for this project in the toolbar, turn on CMAKE_EXPORT_COMPILE_COMMANDS in the project, Build it, then press ↻ Restart".into(),
                            },
                        });
                    }
                }
            }
            (Some(_), None) => unreachable!("a database is only looked for in a build directory"),
        }

        Ok(ServerContext {
            implementation, args, root, projects: vec![project.clone()],
            init_options: json!({}), settings: None, env: vec![], lsp_language_id: "cpp", section: "clangd",
            // clangd has no serverStatus or reload extension (V-C6): the hooks stay off.
            experimental: Value::Null, reload_method: None, manifests: None, notes, launch_lines, provisional,
            owned_accept_key: None, edits_code: false, diagnostic_notes: vec![], watch: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Drop for Dir { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    fn dir(name: &str) -> Dir {
        let path = std::env::temp_dir().join(format!("craidd-clangd-{name}-{}-{}", std::process::id(),
            SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&path).unwrap();
        Dir(path.canonicalize().unwrap())
    }
    fn write(path: PathBuf, text: &str) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, text).unwrap(); }
    fn adapter() -> ClangdAdapter {
        ClangdAdapter::with(|| Ok(ToolRef { path: "/usr/bin/clangd".into(), version: "clangd version 23.1.5".into() }),
            || Some(PathBuf::from("/usr/bin/g++")), |name| Some(PathBuf::from(format!("/usr/bin/{name}"))))
    }
    fn project(folder: &Path, build: Option<&Path>) -> ProjectRef {
        ProjectRef { id: folder.display().to_string(), name: "p".into(), language: "cpp".into(), folder: folder.into(), solution_root: folder.into(), build_dir: build.map(Path::to_path_buf),
            // As the attach does: the slot's working directory is the project folder here.
            build_root: build.map(|_| folder.canonicalize().unwrap()), build_refused: None }
    }
    fn database(build: &Path, source: &Path, compiler: &str) {
        write(build.join("compile_commands.json"), &serde_json::to_string(&json!([
            { "directory": build, "command": format!("{compiler} -o x.o -c {}/main.cpp", source.display()), "file": source.join("main.cpp") },
            { "directory": build, "arguments": ["/usr/bin/cc", "-c", "util.c"], "file": source.join("util.c") },
        ])).unwrap());
    }
    fn cache(build: &Path, home: &str) { write(build.join("CMakeCache.txt"), &format!("# header\nCMAKE_BUILD_TYPE:STRING=Debug\nCMAKE_HOME_DIRECTORY:INTERNAL={home}\n")); }
    /// Every file under `dir`, for the "Craidd never writes" assertion.
    fn tree(dir: &Path) -> Vec<PathBuf> {
        let mut out = vec![];
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() { out.extend(tree(&path)); } else { out.push(path); }
        }
        out.sort();
        out
    }

    #[test]
    fn language_ids_follow_the_extension_within_one_cpp_language() {
        assert_eq!(language_id_for(Path::new("/p/a.c")), "c");
        assert_eq!(language_id_for(Path::new("/p/A.C")), "c");
        for cpp in ["a.cpp", "a.cc", "a.cxx", "a.h", "a.hpp", "a.hxx"] { assert_eq!(language_id_for(Path::new(cpp)), "cpp", "{cpp}"); }
        assert_eq!(adapter().language_id(Path::new("/p/x.c")), Some("c"));
        assert_eq!(adapter().language(), "cpp");
        assert_eq!(adapter().document_extensions(), EXTENSIONS);
    }

    #[test]
    fn a_build_directory_with_a_database_passes_it_with_exact_query_drivers() {
        let ws = dir("db");
        let build = ws.0.join("build");
        database(&build, &ws.0, "/usr/bin/c++");
        cache(&build, &ws.0.display().to_string());
        let before = tree(&ws.0);
        let context = adapter().resolve(&project(&ws.0, Some(&build))).unwrap();
        assert_eq!(context.args, vec![
            "--log=error".to_string(),
            format!("--compile-commands-dir={}", build.display()),
            "--query-driver=/usr/bin/c++,/usr/bin/cc,/usr/bin/g++".to_string(),
        ]);
        assert!(!context.args.iter().any(|a| a.contains('*')), "never a wildcard");
        assert!(!context.args.iter().any(|a| a.contains("background-index")), "S2-4 deferred: nothing passed");
        assert!(context.notes.is_empty(), "{:?}", context.notes);
        assert!(context.launch_lines.iter().any(|l| l.contains("/usr/bin/c++, /usr/bin/cc, /usr/bin/g++")), "named in Output: {:?}", context.launch_lines);
        assert_eq!(context.root, ws.0, "root from CMAKE_HOME_DIRECTORY");
        assert_eq!((context.section, context.lsp_language_id, context.reload_method, context.experimental.clone()), ("clangd", "cpp", None, Value::Null));
        assert!(super::super::caps::client_capabilities(true, context.own_launch_spec().edits_code, &json!({}))["textDocument"].get("rename").is_none(), "clangd is never told of rename");
        assert_eq!(tree(&ws.0), before, "Craidd never writes into the tree");
    }

    #[test]
    fn without_a_database_nothing_is_passed_and_the_note_explains_the_export_flag() {
        let ws = dir("nodb");
        let build = ws.0.join("out");
        cache(&build, &ws.0.display().to_string());
        let before = tree(&ws.0);
        let context = adapter().resolve(&project(&ws.0, Some(&build))).unwrap();
        assert_eq!(context.args, vec!["--log=error".to_string()]);
        assert!(context.notes.iter().any(|n| n.contains("CMAKE_EXPORT_COMPILE_COMMANDS=ON")), "{:?}", context.notes);
        assert!(!ws.0.join("compile_flags.txt").exists() && !ws.0.join("out/compile_commands.json").exists(), "nothing is created");
        let provisional = context.provisional.clone().expect("no database anywhere: diagnostics are provisional");
        assert!(provisional.missing.contains("compile_commands.json") && provisional.missing.contains(&build.display().to_string()), "{provisional:?}");
        assert!(provisional.fix.contains("CMAKE_EXPORT_COMPILE_COMMANDS") && provisional.fix.contains("Restart"), "{provisional:?}");
        assert!(!context.notes.iter().any(|n| n.contains("os error")), "{:?}", context.notes);
        assert_eq!(tree(&ws.0), before);
        let none = adapter().resolve(&project(&ws.0, None)).unwrap();
        assert!(none.notes[0].contains("no CMake build directory is selected"), "{:?}", none.notes);
        assert!(none.provisional.as_ref().is_some_and(|p| p.fix.starts_with("Select a CMake Build configuration")), "{:?}", none.provisional);
    }

    #[test]
    fn clangds_own_search_is_named_and_compile_flags_is_left_alone() {
        let ws = dir("flags");
        write(ws.0.join("compile_flags.txt"), "-std=c++20\n");
        let before = std::fs::read(ws.0.join("compile_flags.txt")).unwrap();
        let context = adapter().resolve(&project(&ws.0, None)).unwrap();
        assert_eq!(context.args, vec!["--log=error".to_string()]);
        assert!(context.notes[0].contains("compile_flags.txt"), "{:?}", context.notes);
        assert_eq!(std::fs::read(ws.0.join("compile_flags.txt")).unwrap(), before, "untouched");
        let nested = dir("own");
        write(nested.0.join("build/compile_commands.json"), "[]");
        assert_eq!(own_search(&nested.0.join("src")), Some(nested.0.join("build/compile_commands.json")));
    }

    #[test]
    fn the_cmake_cache_root_falls_back_with_a_note_when_absent_malformed_or_oversized() {
        let ws = dir("root");
        let build = ws.0.join("build");
        std::fs::create_dir_all(&build).unwrap();
        let absent = cmake_home(&build).unwrap_err();
        assert!(absent.contains("CMakeCache.txt does not exist") && absent.contains("not been configured yet") && !absent.contains("os error"), "{absent}");
        let unconfigured = cmake_home(&ws.0.join("never-built")).unwrap_err();
        assert!(unconfigured.contains("never-built/CMakeCache.txt does not exist"), "names the file and path: {unconfigured}");
        write(build.join("CMakeCache.txt"), "CMAKE_BUILD_TYPE:STRING=Debug\n");
        assert!(cmake_home(&build).unwrap_err().contains("no CMAKE_HOME_DIRECTORY"));
        cache(&build, "relative/src");
        assert!(cmake_home(&build).unwrap_err().contains("not absolute"));
        cache(&build, "/no/such/source/dir");
        assert!(cmake_home(&build).is_err());
        write(build.join("CMakeCache.txt"), &"x".repeat(CACHE_MAX_BYTES as usize + 1));
        assert!(cmake_home(&build).unwrap_err().contains("larger than"));
        let context = adapter().resolve(&project(&ws.0, Some(&build))).unwrap();
        assert_eq!(context.root, ws.0);
        let note = context.notes.iter().find(|n| n.starts_with("The clangd root is the project folder")).unwrap_or_else(|| panic!("{:?}", context.notes));
        assert!(note.contains(&ws.0.display().to_string()) && note.contains("larger than"), "says what happens instead and why: {note}");
    }

    #[test]
    fn two_projects_sharing_a_build_directory_share_one_server_and_two_directories_do_not() {
        let ws = dir("super");
        let (a, b) = (ws.0.join("a"), ws.0.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let build = ws.0.join("build");
        database(&build, &ws.0, "g++");
        cache(&build, &ws.0.display().to_string());
        let adapter = adapter();
        // The superproject's slots run from the superproject folder, so that is their containment bound.
        let at_root = |folder: &Path, build: &Path| { let mut p = project(folder, Some(build)); p.build_root = Some(ws.0.clone()); p };
        let first = adapter.resolve(&at_root(&a, &build)).unwrap();
        let second = adapter.resolve(&at_root(&b, &build)).unwrap();
        assert_eq!(first.root, ws.0);
        assert_eq!(first.identity(), second.identity(), "one clangd for the superproject");
        let release = ws.0.join("release");
        database(&release, &ws.0, "g++");
        cache(&release, &ws.0.display().to_string());
        assert_ne!(first.identity(), adapter.resolve(&at_root(&a, &release)).unwrap().identity(), "a different database is a different server");
    }

    #[test]
    fn query_drivers_are_exact_paths_and_refuse_patterns() {
        let find = |name: &str| (name == "g++").then(|| PathBuf::from("/usr/bin/g++"));
        let (paths, skipped) = query_drivers(&["g++".into(), "/opt/x/bin/clang++".into(), "/usr/bin/c*".into(), "/a,b/cc".into(), "tools/cc".into(), "missing-cc".into()],
            Some(PathBuf::from("/usr/bin/clang++")), &find);
        assert_eq!(paths, vec!["/opt/x/bin/clang++", "/usr/bin/clang++", "/usr/bin/g++"]);
        assert_eq!(skipped.len(), 4, "{skipped:?}");
        assert_eq!(query_drivers(&[], None, &find), (vec![], vec![]));
        assert_eq!(first_word("  \"/opt/my cc/g++\" -c a.c"), Some("/opt/my cc/g++".into()));
        assert_eq!(first_word("/usr/bin/c++ -c a.cpp"), Some("/usr/bin/c++".into()));
    }

    #[test]
    fn build_directories_are_contained_in_their_slot() {
        let ws = dir("contain");
        let slot = |dir: &str| vec!["--build".to_string(), dir.to_string()];
        assert_eq!(contained_build_dir(&ws.0, &slot("build")).unwrap(), (ws.0.join("build"), ws.0.clone()), "may not exist yet");
        std::fs::create_dir_all(ws.0.join("out/debug")).unwrap();
        assert_eq!(contained_build_dir(&ws.0, &slot("out/debug")).unwrap(), (ws.0.join("out/debug"), ws.0.clone()));
        assert!(contained_build_dir(&ws.0, &slot("../elsewhere")).is_err(), "a .. path");
        assert!(contained_build_dir(&ws.0, &slot("/tmp")).is_err(), "outside the project");
        let outside = dir("outside");
        std::os::unix::fs::symlink(&outside.0, ws.0.join("link")).unwrap();
        assert!(contained_build_dir(&ws.0, &slot("link")).is_err(), "a symlink that escapes");
        assert!(contained_build_dir(&ws.0, &["build".to_string()]).is_err(), "not a --build slot");
        assert!(contained_build_dir(&ws.0, &["--build".to_string()]).is_err(), "no directory");
    }

    #[test]
    fn a_missing_clangd_is_a_note_and_the_database_is_parsed_once_per_change() {
        let missing = ClangdAdapter::with(|| Err("No language_server tool found for cpp.".into()), || None, |_| None);
        let ws = dir("missing");
        assert_eq!(missing.resolve(&project(&ws.0, None)).err(), Some(ResolveNote("No language_server tool found for cpp.".into())));
        let build = ws.0.join("build");
        database(&build, &ws.0, "/usr/bin/c++");
        let adapter = adapter();
        let db = build.join("compile_commands.json");
        assert_eq!(adapter.compilers_of(&db).unwrap(), vec!["/usr/bin/c++", "/usr/bin/cc"]);
        write(db.clone(), "not json, and longer than before");
        assert!(adapter.compilers_of(&db).is_err(), "a changed stamp is read again");
        let context = adapter.resolve(&project(&ws.0, Some(&build))).unwrap();
        assert!(context.args.iter().any(|a| a.starts_with("--compile-commands-dir=")), "a database clangd may still read is still passed");
        assert!(!context.args.iter().any(|a| a.starts_with("--query-driver")));
        assert!(context.launch_lines.iter().any(|l| l.contains("no --query-driver")));
    }

    #[test]
    fn n5_a_build_folder_symlinked_outside_the_project_is_refused_by_craidd_and_by_clangds_search_alike() {
        let ws = dir("n5");
        let outside = dir("n5-elsewhere");
        database(&outside.0, &ws.0, "/usr/bin/c++");
        std::os::unix::fs::symlink(&outside.0, ws.0.join("build")).unwrap();
        // The attach refuses the slot; the adapter is told why.
        let why = contained_build_dir(&ws.0, &["--build".into(), "build".into()]).unwrap_err();
        let mut refused = project(&ws.0, None);
        refused.build_refused = Some(why.clone());
        let context = adapter().resolve(&refused).unwrap();
        assert!(context.args.contains(&format!("--compile-commands-dir={}", ws.0.display())), "clangd's search is pinned to the project folder: {:?}", context.args);
        assert!(!context.args.iter().any(|a| a.contains(&outside.0.display().to_string())), "nothing points outside");
        assert!(!context.notes.iter().any(|n| n.contains("no CMake build directory is selected")), "a refused slot never reads as not selected: {:?}", context.notes);
        assert!(context.notes.iter().any(|n| n.contains("resolves outside the project") && n.contains("not used")), "{:?}", context.notes);
        let provisional = context.provisional.expect("guessing flags: provisional");
        assert!(provisional.missing.contains(&outside.0.display().to_string()), "{provisional:?}");
        assert_eq!(escapes_project(&ws.0.join("build/compile_commands.json"), &ws.0), Some(outside.0.join("compile_commands.json")));
        assert_eq!(escapes_project(&ws.0.join("compile_flags.txt"), &ws.0), None, "missing files are not escapes");
        let parent = ws.0.parent().unwrap().join("compile_commands.json");
        assert_eq!(escapes_project(&parent, &ws.0), None, "an ancestor's database is clangd's search by design (S2-3)");
    }

    #[test]
    fn n6_a_cmake_cache_pointing_outside_the_slot_falls_back_to_the_project_folder_with_a_note() {
        let ws = dir("n6");
        let other = dir("n6-other");
        let build = ws.0.join("build");
        database(&build, &ws.0, "/usr/bin/c++");
        cache(&build, &other.0.display().to_string());   // a build tree copied from elsewhere
        let context = adapter().resolve(&project(&ws.0, Some(&build))).unwrap();
        assert_eq!(context.root, ws.0, "the root never leaves the slot's folder");
        let note = context.notes.iter().find(|n| n.contains("CMAKE_HOME_DIRECTORY")).unwrap_or_else(|| panic!("{:?}", context.notes));
        assert!(note.contains(&other.0.display().to_string()) && note.contains("outside") && note.contains("CMakeCache.txt"), "{note}");
        // A superproject root above the project but within the slot's folder is still accepted (S2-11).
        let sub = ws.0.join("app");
        std::fs::create_dir_all(&sub).unwrap();
        cache(&build, &ws.0.display().to_string());
        let mut superproject = project(&sub, Some(&build));
        superproject.build_root = Some(ws.0.clone());
        assert_eq!(adapter().resolve(&superproject).unwrap().root, ws.0);
    }

    #[test]
    fn n10_another_configurations_database_found_by_clangds_search_is_provisional() {
        let ws = dir("n10");
        database(&ws.0.join("build"), &ws.0, "/usr/bin/c++");   // Debug, configured
        let release = ws.0.join("build-rel");                    // selected, never configured
        let context = adapter().resolve(&project(&ws.0, Some(&release))).unwrap();
        assert!(!context.args.iter().any(|a| a.starts_with("--compile-commands-dir")), "clangd's own search still runs");
        let provisional = context.provisional.expect("another configuration's flags are not the selected one's");
        assert!(provisional.missing.contains("build-rel") && provisional.consequence.contains(&ws.0.join("build/compile_commands.json").display().to_string()), "{provisional:?}");
        assert!(provisional.fix.contains("Restart"));
        // compile_flags.txt is the user's deliberate choice, and with no build folder selected the found database is simply theirs.
        let flags = dir("n10-flags");
        write(flags.0.join("compile_flags.txt"), "-std=c++20\n");
        assert!(adapter().resolve(&project(&flags.0, Some(&flags.0.join("build")))).unwrap().provisional.is_none());
        assert!(adapter().resolve(&project(&ws.0, None)).unwrap().provisional.is_none());
    }
}
