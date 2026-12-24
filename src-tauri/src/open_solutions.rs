//! Which solution folders are open, in any window, shown or hidden. Craidd
//! never runs a program from inside one just to find out what it is, and never
//! starts a language server from there: opening a folder must not run its code.
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

#[derive(Default)]
struct Open {
    /// From the linked-window registry, which also keeps hidden windows.
    registered: Option<PathBuf>,
    /// Named by the window itself, which can be before it is registered.
    noted: Option<PathBuf>,
}

static OPEN: Mutex<BTreeMap<String, Open>> = Mutex::new(BTreeMap::new());

fn open() -> MutexGuard<'static, BTreeMap<String, Open>> { OPEN.lock().unwrap_or_else(|p| p.into_inner()) }

pub(crate) fn note(label: &str, root: &Path) { open().entry(label.into()).or_default().noted = Some(root.into()); }

pub(crate) fn register(label: &str, root: Option<&Path>) {
    let mut open = open();
    let window = open.entry(label.into()).or_default();
    let had = window.registered.take().is_some();
    window.registered = root.map(Path::to_path_buf);
    // A window that has not registered yet keeps what it noted.
    if had || root.is_some() { window.noted = None; }
}

pub(crate) fn closed(label: &str) { open().remove(label); }

/// The solution folder this window has open.
pub(crate) fn root_of(label: &str) -> Option<PathBuf> { open().get(label).and_then(|w| w.noted.clone().or_else(|| w.registered.clone())) }

pub(crate) fn roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = open().values().flat_map(|w| [&w.registered, &w.noted]).flatten().cloned().collect();
    roots.sort();
    roots.dedup();
    roots
}

/// Whether `program` is inside `root`: by its own path, or by any symlink on
/// the way to the real file.
pub(crate) fn leads_inside(program: &Path, root: &Path) -> bool {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let real_root = real(root);
    let inside = |p: &Path| p.starts_with(root) || p.starts_with(&real_root);
    let mut at = std::path::absolute(program).unwrap_or_else(|_| program.to_path_buf());
    for _ in 0..40 {
        if inside(&at) { return true; }
        let (Some(folder), Some(name)) = (at.parent().map(real), at.file_name()) else { return inside(&real(&at)) };
        let here = folder.join(name);
        if inside(&here) { return true; }
        match std::fs::read_link(&here) { Ok(target) => at = folder.join(target), Err(_) => return inside(&real(&here)) }
    }
    true
}

pub(crate) fn explain(program: &Path, language: &str) -> String {
    let tool = match language { "rust" => "rust-analyzer", "cpp" => "clangd", _ => "TypeScript" };
    format!("{} is inside the open solution. Craidd never runs a language server that a project supplies. Choose a {tool} installed outside it in File → Preferences → Toolchain.",
        program.display())
}

/// The same for a build tool that opening a file would have run.
pub(crate) fn explain_tool(program: &Path, tool: &str) -> String {
    format!("{} is inside the open solution. Opening a file never runs a {tool} that a project supplies. Install {tool} outside it, or choose one in File → Preferences → Toolchain.",
        program.display())
}

/// rust-analyzer takes a tool in `CARGO_HOME/bin` before any it is given, so
/// it cannot be pointed at another one.
pub(crate) fn explain_cargo_home(program: &Path) -> String {
    format!("{} is inside the open solution. Opening a file never runs a tool that a project supplies, and rust-analyzer always prefers the ones in CARGO_HOME. Keep CARGO_HOME outside the folder you open.",
        program.display())
}

pub(crate) fn contains(program: &Path) -> bool { roots().iter().any(|root| leads_inside(program, root)) }

/// Why this language server may not be run, if it is inside any open solution.
pub(crate) fn refusal(program: &Path, language: &str) -> Option<String> { contains(program).then(|| explain(program, language)) }

/// `PATH` for a version check: a script such as npm's `tsc` finds its
/// interpreter there, and that must not come from an open solution either.
/// `None` when nothing has to be left out.
pub(crate) fn safe_path(path: Option<OsString>) -> Option<OsString> { safe_path_for(path, &[]) }

/// The same for a process that also runs `tools` by name. A relative entry
/// means the folder the process runs in, which is the project's.
pub(crate) fn safe_path_for(path: Option<OsString>, tools: &[&str]) -> Option<OsString> {
    let (path, roots) = (path?, roots());
    let dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    let safe: Vec<&PathBuf> = dirs.iter().filter(|dir| (dir.is_absolute() || roots.is_empty()) && !roots.iter().any(|root| leads_inside(dir, root)
        || ["node", "sh", "bash"].iter().chain(tools).any(|name| dir.join(name).is_file() && leads_inside(&dir.join(name), root)))).collect();
    if safe.len() == dirs.len() { return None; }
    std::env::join_paths(safe).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_counts_from_when_it_names_its_solution_until_it_closes_it() {
        let (first, second) = (Path::new("/open-solutions/one"), Path::new("/open-solutions/two"));
        let has = |root: &Path| roots().iter().any(|r| r == root);
        note("os-a", first);
        register("os-a", None);
        assert!(has(first), "an update from before the solution opened changes nothing");
        register("os-a", Some(first));
        register("os-a", None);
        assert!(!has(first), "closed");
        register("os-a", Some(first));
        register("os-b", Some(first));
        note("os-a", second);
        register("os-a", Some(second));
        assert!(has(first) && has(second), "the other window still has it open");
        closed("os-b");
        assert!(!has(first));
        closed("os-a");
        assert!(!has(second));
    }

    #[test]
    fn a_program_is_inside_by_its_path_its_folder_or_any_link_on_the_way() {
        use std::os::unix::fs::symlink;
        let base = std::env::temp_dir().join(format!("craidd-open-solutions-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        for dir in ["ws/bin", "out"] { std::fs::create_dir_all(base.join(dir)).unwrap(); }
        let base = base.canonicalize().unwrap();
        let (ws, out) = (base.join("ws"), base.join("out"));
        std::fs::write(ws.join("bin/tsc"), "").unwrap();
        std::fs::write(out.join("tsc"), "").unwrap();
        symlink(ws.join("bin/tsc"), out.join("file-link")).unwrap();
        symlink(ws.join("bin"), out.join("folder-link")).unwrap();
        symlink(out.join("tsc"), ws.join("leads-out")).unwrap();
        symlink("../ws/leads-out", out.join("through")).unwrap();
        symlink(&ws, base.join("ws-link")).unwrap();
        for inside in [ws.join("bin/tsc"), out.join("file-link"), out.join("folder-link/tsc"), ws.join("leads-out"), out.join("through"), base.join("ws-link/bin/tsc")] {
            assert!(leads_inside(&inside, &ws), "{}", inside.display());
            assert!(leads_inside(&inside, &base.join("ws-link")), "opened through a link: {}", inside.display());
        }
        assert!(!leads_inside(&out.join("tsc"), &ws));
        assert!(!leads_inside(&base.join("ws-other/tsc"), &ws));
        let _ = std::fs::remove_dir_all(&base);
    }
}
