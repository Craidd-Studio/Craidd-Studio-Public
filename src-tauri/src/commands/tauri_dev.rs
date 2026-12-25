//! Shared frontend, independent clients.
//!
//! A Tauri project has one frontend dev server (Vite) and may have many
//! app instances. We start the frontend once, from `build.beforeDevCommand`,
//! and keep it alive until the last Craidd-owned client exits.
//!
//! Each client is a plain `cargo run --no-default-features` in `src-tauri/`.
//! That's exactly what `tauri dev` runs under the hood, minus the
//! `beforeDevCommand` step (which we've already done once, in the shared
//! server). The binary reads `build.devUrl` from `tauri.conf.json` and
//! connects to the shared Vite.
//!
//! Result: one Vite, N app processes, no CLI-override gymnastics.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader, PipeReader, PipeWriter, Read};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

use super::runner::RunSpec;

const DEV_SERVER_WAIT: Duration = Duration::from_secs(30);

/// Runs `$1` with a watcher beside it in its process group. The watcher's input ends when Craidd
/// does, however that happens, and it then ends the group. The process supervisor does so too, but
/// `killall -KILL craidd-studio` stops both. A normal stop is a TERM, which ends the watcher as well.
const WATCHED: &str = "exec 3<&0 </dev/null
(sh -c 'read -r line <&3; trap \"\" TERM; kill 0; sleep 1; kill -KILL 0' >/dev/null 2>&1 &)
exec 3<&-
exec sh -c \"$1\"";

/// An input that ends with this process: only it holds the writing end, and nothing is written.
fn until_craidd_ends() -> std::io::Result<Stdio> {
    static PIPE: OnceLock<(PipeReader, PipeWriter)> = OnceLock::new();
    if PIPE.get().is_none() { let _ = PIPE.set(std::io::pipe()?); }
    Ok(PIPE.get().expect("just set").0.try_clone()?.into())
}

struct Server {
    pgid: i32,
    clients: usize,
    alive: Arc<AtomicBool>,
    env: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct TauriDevServers(Mutex<HashMap<String, Server>>);

impl Drop for TauriDevServers {
    fn drop(&mut self) {
        if let Ok(servers) = self.0.lock() {
            for server in servers.values() { terminate(server.pgid); }
        }
    }
}

pub struct DevLease {
    app: AppHandle,
    key: String,
    reused: bool,
    /// What a debugger needs to show the window's own source; None leaves the window alone.
    pub window: Option<WindowSource>,
}

/// Where Vite serves the window's code, and the folder it serves it from.
#[derive(Clone, serde::Serialize)]
pub struct WindowSource { root: String, url: String }

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugPrerequisite {
    config_path: String,
    command: String,
    cwd: String,
    url: String,
}

/// `cwd` is the Rust half of a Tauri project.
pub fn is_tauri_backend(cwd: &Path) -> bool {
    locate_tauri_config(cwd).is_some_and(|(config, _)| config.parent() == Some(cwd))
}

fn debug_prerequisite(cwd: &Path) -> Result<Option<DebugPrerequisite>, String> {
    let Some((config, root)) = locate_tauri_config(cwd) else { return Ok(None); };
    if config.parent() != Some(cwd) { return Ok(None); }
    let value: serde_json::Value = serde_json::from_slice(&fs::read(&config).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    let Some(url) = value.pointer("/build/devUrl").and_then(|value| value.as_str()) else { return Ok(None); };
    let command = value.pointer("/build/beforeDevCommand").and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty()).ok_or("Tauri Debug needs a string build.beforeDevCommand")?;
    Ok(Some(DebugPrerequisite { config_path: config.to_string_lossy().into_owned(),
        command: command.into(), cwd: root.to_string_lossy().into_owned(), url: url.into() }))
}

/// Read-only preview; never starts a frontend or writes project configuration.
#[tauri::command]
pub async fn describe_debug_prerequisites(cwd: String) -> Result<Option<DebugPrerequisite>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cwd = fs::canonicalize(cwd).map_err(|error| error.to_string())?;
        debug_prerequisite(&cwd)
    }).await.map_err(|error| error.to_string())?
}

impl Drop for DevLease {
    fn drop(&mut self) {
        let Some(manager) = self.app.try_state::<TauriDevServers>() else { return; };
        let pgid = {
            let Ok(mut servers) = manager.0.lock() else { return; };
            let Some(server) = servers.get_mut(&self.key) else { return; };
            server.clients = server.clients.saturating_sub(1);
            if server.clients == 0 { servers.remove(&self.key).map(|server| server.pgid) } else { None }
        };
        if let Some(pgid) = pgid { terminate(pgid); }
    }
}

fn terminate(pgid: i32) {
    if pgid > 0 { unsafe { libc::killpg(pgid, libc::SIGTERM); } }
}

fn is_tauri_dev(spec: &RunSpec) -> bool {
    let program = Path::new(&spec.program).file_name().and_then(|name| name.to_str()).unwrap_or("");
    let result = if program == "tauri" { spec.args.first().is_some_and(|arg| arg == "dev") }
        else if !matches!(program, "npm" | "pnpm" | "yarn" | "bun") { false }
        else { spec.args.windows(2).any(|pair| pair[0] == "tauri" && pair[1] == "dev") };
    eprintln!("[craidd-debug] is_tauri_dev: program={:?} args={:?} cwd={:?} result={}", 
        spec.program, spec.args, spec.cwd, result);
    result
}

fn server_address(dev_url: &str) -> Result<(String, u16), String> {
    let rest = dev_url.strip_prefix("http://").ok_or("Shared Tauri dev requires an HTTP devUrl")?;
    let authority = rest.split('/').next().unwrap_or("");
    let (host, port) = authority.rsplit_once(':').ok_or("Tauri devUrl needs an explicit port")?;
    let port = port.parse::<u16>().map_err(|_| "Invalid Tauri devUrl port")?;
    if host.is_empty() || port == 0 { return Err("Invalid Tauri devUrl address".into()); }
    Ok((host.to_string(), port))
}

fn drain<R: Read + Send + 'static>(reader: R, tail: Arc<Mutex<VecDeque<String>>>) {
    thread::spawn(move || {
        for line in BufReader::new(reader).lines() {
            let Ok(line) = line else { break; };
            if let Ok(mut lines) = tail.lock() {
                lines.push_back(line);
                if lines.len() > 12 { lines.pop_front(); }
            }
        }
    });
}

fn start_server(cwd: &Path, command: &str, host: &str, port: u16, env: &BTreeMap<String, String>, cancelled: Option<&AtomicBool>, dev_url: &str) -> Result<Server, String> {
    if cancelled.is_some_and(|token| token.load(Ordering::Acquire)) { return Err("Debug build cancelled".into()); }
    if super::linked_windows::http_ready(dev_url).unwrap_or(false) {
        return Ok(Server { pgid: 0, clients: 1, alive: Arc::new(AtomicBool::new(true)), env: env.clone() });
    }
    let mut process = Command::new("sh");
    process.args(["-c", WATCHED, "sh", command]).current_dir(cwd).envs(env)
        .stdin(until_craidd_ends().map_err(|error| format!("Could not start Tauri frontend: {error}"))?).stdout(Stdio::piped()).stderr(Stdio::piped());
    unsafe { process.pre_exec(|| {
        if libc::setsid() == -1 { return Err(std::io::Error::last_os_error()); }
        Ok(())
    }); }
    let mut child = crate::process_supervisor::spawn(&mut process).map_err(|error| format!("Could not start Tauri frontend: {error}"))?;
    let pgid = child.id() as i32;
    let tail = Arc::new(Mutex::new(VecDeque::new()));
    if let Some(stdout) = child.stdout.take() { drain(stdout, tail.clone()); }
    if let Some(stderr) = child.stderr.take() { drain(stderr, tail.clone()); }
    let started = Instant::now();
    loop {
        if cancelled.is_some_and(|token| token.load(Ordering::Acquire)) {
            terminate(pgid);
            // Do not leave a frontend command that ignores SIGTERM alive.
            thread::sleep(Duration::from_millis(100));
            unsafe { libc::killpg(pgid, libc::SIGKILL); }
            let _ = child.wait();
            return Err("Debug build cancelled".into());
        }
        if super::linked_windows::http_ready(dev_url).unwrap_or(false) { break; }
        if let Ok(Some(status)) = child.try_wait() {
            let lines = tail.lock().ok().map(|lines| lines.iter().cloned().collect::<Vec<_>>().join("\n")).unwrap_or_default();
            terminate(pgid);
            return Err(format!("Tauri frontend exited with {status}: {lines}"));
        }
        if started.elapsed() >= DEV_SERVER_WAIT {
            terminate(pgid);
            let _ = child.wait();
            return Err(format!("Tauri frontend did not open {host}:{port} within 30 seconds"));
        }
        thread::sleep(Duration::from_millis(100));
    }
    let alive = Arc::new(AtomicBool::new(true));
    let alive_for_wait = alive.clone();
    thread::spawn(move || {
        let _ = child.wait();
        alive_for_wait.store(false, Ordering::SeqCst);
    });
    Ok(Server { pgid, clients: 1, alive, env: env.clone() })
}

fn locate_manifest(project_root: &Path) -> Result<PathBuf, String> {
    let direct = project_root.join("src-tauri/Cargo.toml");
    if direct.is_file() { return Ok(project_root.join("src-tauri")); }
    let here = project_root.join("Cargo.toml");
    if here.is_file() && project_root.file_name().and_then(|n| n.to_str()) == Some("src-tauri") {
        return Ok(project_root.to_path_buf());
    }
    Err(format!("Could not find src-tauri/Cargo.toml under {}", project_root.display()))
}

/// Search upward from `start` for a folder containing
/// `src-tauri/tauri.conf.json`. Returns (config_path, project_root) where
/// project_root is the folder that contains `src-tauri/`.
fn locate_tauri_config(start: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut dir = start.to_path_buf();
    for _ in 0..4 {
        let candidate = dir.join("src-tauri/tauri.conf.json");
        if candidate.is_file() {
            return Some((candidate, dir));
        }
        if !dir.pop() { break; }
    }
    None
}

fn acquire(app: AppHandle, spec: RunSpec) -> Result<(RunSpec, Option<DevLease>), String> {
    if !is_tauri_dev(&spec) { return Ok((spec, None)); }
    let cwd = Path::new(&spec.cwd);

    // The cwd is the frontend folder (where package.json lives). The
    // tauri.conf.json lives in `src-tauri/`, which is a sibling of the
    // frontend folder inside the project root. Search upward from the
    // cwd until we find it — max 4 levels to avoid walking to /.
    let (config_path, project_root) = match locate_tauri_config(cwd) {
        Some(pair) => pair,
        None => {
            eprintln!("[craidd-debug] acquire: no tauri.conf.json found upward from {:?}", cwd);
            return Ok((spec, None));
        }
    };
    let lease = acquire_frontend(app, &config_path, &project_root, &spec.env, None)?;

    let manifest_dir = locate_manifest(&project_root)?;
    let mut replacement = spec.clone();
    replacement.program = "cargo".into();
    replacement.args = vec!["run".into(), "--no-default-features".into(), "--color".into(), "always".into(), "--".into()];
    replacement.cwd = manifest_dir.to_string_lossy().into_owned();
    replacement.label = format!("{} (client)", replacement.label);
    Ok((replacement, Some(lease)))
}

fn acquire_frontend(app: AppHandle, config_path: &Path, project_root: &Path,
    env: &BTreeMap<String, String>, cancelled: Option<&AtomicBool>) -> Result<DevLease, String> {
    let config: serde_json::Value = serde_json::from_slice(&fs::read(config_path).map_err(|error| error.to_string())?)
        .map_err(|error| format!("Could not read Tauri configuration: {error}"))?;
    let before_dev = config.pointer("/build/beforeDevCommand").and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
        .ok_or("Shared Tauri dev needs a string build.beforeDevCommand")?;
    let dev_url = config.pointer("/build/devUrl").and_then(|value| value.as_str())
        .ok_or("Shared Tauri dev needs build.devUrl")?;
    let (host, port) = server_address(dev_url)?;
    let key = fs::canonicalize(project_root).map_err(|error| error.to_string())?.to_string_lossy().into_owned();
    let manager = app.state::<TauriDevServers>();
    let mut reused = false;
    {
        let mut servers = manager.0.lock().map_err(|error| error.to_string())?;
        if let Some(server) = servers.get_mut(&key) {
            if server.alive.load(Ordering::SeqCst) && super::linked_windows::http_ready(dev_url).unwrap_or(false) {
                if &server.env != env {
                    return Err("Tauri clients sharing one frontend port need the same profile environment".into());
                }
                server.clients += 1;
                reused = true;
            } else {
                servers.remove(&key);
                servers.insert(key.clone(), start_server(project_root, before_dev, &host, port, env, cancelled, dev_url)?);
            }
        } else {
            reused = super::linked_windows::http_ready(dev_url).unwrap_or(false);
            servers.insert(key.clone(), start_server(project_root, before_dev, &host, port, env, cancelled, dev_url)?);
        }
    }

    Ok(DevLease { app, key, reused, window: None })
}

/// Native Tauri Debug needs the same frontend prerequisite as tauri dev.
/// Ordinary Cargo projects are unchanged. The lease survives for the
/// debugger's entire lifetime, including while its viewport is hidden.
pub async fn prepare_debug(app: AppHandle, cwd: PathBuf, env: BTreeMap<String, String>, cancelled: Arc<AtomicBool>, label: String) -> Result<Option<DevLease>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(prerequisite) = debug_prerequisite(&cwd)? else { return Ok(None); };
        super::debug::emit(&app, &label, serde_json::json!({"status":"output", "text":format!(
            "Automatic frontend prerequisite from {}: {} (in {}). Start/reuse and wait for HTTP success at {}.",
            prerequisite.config_path, prerequisite.command, prerequisite.cwd, prerequisite.url)}));
        let mut lease = acquire_frontend(app.clone(), Path::new(&prerequisite.config_path), Path::new(&prerequisite.cwd), &env, Some(&cancelled))?;
        super::debug::emit(&app, &label, serde_json::json!({"status":"output", "text":format!(
            "{} frontend; HTTP success at {}. The frontend is shared until the last client stops.",
            if lease.reused { "Reusing" } else { "Started" }, prerequisite.url)}));
        lease.window = Some(WindowSource { root: prerequisite.cwd, url: prerequisite.url });
        Ok(Some(lease))
    }).await.map_err(|error| error.to_string())?
}

pub async fn prepare_run(app: AppHandle, spec: RunSpec) -> Result<(RunSpec, Option<DevLease>), String> {
    eprintln!("[craidd-debug] prepare_run called: program={:?} args={:?} cwd={:?}", spec.program, spec.args, spec.cwd);
    let result = tauri::async_runtime::spawn_blocking(move || acquire(app, spec))
        .await.map_err(|error| error.to_string())?;
    match &result {
        Ok((new_spec, lease)) => eprintln!("[craidd-debug] prepare_run returned: program={:?} args={:?} cwd={:?} lease={}",
            new_spec.program, new_spec.args, new_spec.cwd, lease.is_some()),
        Err(e) => eprintln!("[craidd-debug] prepare_run error: {}", e),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_preview_reads_the_declared_frontend_without_starting_it() {
        let native = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("workspaces/build-order-lab/Client/src-tauri");
        let prerequisite = debug_prerequisite(&native).unwrap().unwrap();
        assert_eq!(prerequisite.command, "npm run dev");
        assert_eq!(prerequisite.url, "http://127.0.0.1:1545");
        assert_eq!(Path::new(&prerequisite.cwd), native.parent().unwrap());
        // The frontend folder is not the Cargo debug working directory.
        assert!(debug_prerequisite(native.parent().unwrap()).unwrap().is_none());
        let rust = native.parent().unwrap().parent().unwrap().parent().unwrap().join("ldi-rust-native-playground/Rust");
        assert!(debug_prerequisite(&rust).unwrap().is_none());
    }

    #[test]
    fn detects_tauri_dev_without_matching_other_commands() {
        let mut spec = RunSpec { embedded_mono_jit_map:false, label: String::new(), program: "npm".into(),
            args: vec!["run".into(), "tauri".into(), "dev".into()], env: Default::default(), cwd: String::new(), linked: None, order: None };
        assert!(is_tauri_dev(&spec));
        spec.args = vec!["run".into(), "dev".into()];
        assert!(!is_tauri_dev(&spec));
    }

    #[test]
    fn requires_a_specific_dev_port() {
        assert_eq!(server_address("http://localhost:1520").unwrap(), ("localhost".into(), 1520));
        assert!(server_address("http://localhost").is_err());
    }

    #[test]
    fn run_and_debug_find_the_same_tauri_frontend_root() {
        let client = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("workspaces/build-order-lab/Client");
        let native = client.join("src-tauri");
        assert_eq!(locate_tauri_config(&client), locate_tauri_config(&native));
        let (config, root) = locate_tauri_config(&native).unwrap();
        assert_eq!(root, client);
        assert_eq!(config.parent(), Some(native.as_path()));
    }

    #[test]
    fn cancelled_debug_does_not_start_a_frontend() {
        let cancelled = AtomicBool::new(true);
        let error = start_server(Path::new("."), "not-a-command", "127.0.0.1", 1, &BTreeMap::new(), Some(&cancelled), "http://127.0.0.1:1").err().unwrap();
        assert_eq!(error, "Debug build cancelled");
    }
}
