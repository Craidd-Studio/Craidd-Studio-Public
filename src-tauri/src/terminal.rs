//! One shell per private helper. stdout carries only PTY bytes. Pulling one
//! chunk after xterm's write callback bounds both IPC and the renderer queue.
use crate::process_supervisor as supervisor;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::{
    collections::HashMap,
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    process::{ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
};
use tauri::{ipc::Response, State, Window};
const MODE: &str = "--craidd-terminal-host";
const LIMIT: usize = 8;
static NEXT: AtomicU64 = AtomicU64::new(1);
type Result<T> = std::result::Result<T, String>;

#[derive(serde::Serialize, serde::Deserialize)]
pub enum Control {
    Input(String),
    /// Input that is not text, such as an old-style mouse report: written as it is.
    Bytes(Vec<u8>),
    Resize(u16, u16),
}
fn size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(2, 200),
        cols: cols.clamp(2, 400),
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub fn entry() -> bool {
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).is_none_or(|s| s != MODE) {
        return false;
    }
    let code = match host(&args) {
        Ok(code) => code,
        Err(e) => {
            println!("Terminal: {e}\r");
            125
        }
    };
    std::process::exit(code)
}

fn host(args: &[std::ffi::OsString]) -> std::result::Result<i32, Box<dyn std::error::Error>> {
    if args.len() != 5 {
        return Err("missing shell or dimensions".into());
    }
    // Adopt grandchildren even if the interactive shell exits with jobs running.
    if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } < 0 {
        return Err(io::Error::last_os_error().into());
    }
    let pair = native_pty_system().openpty(size(
        args[3].to_string_lossy().parse()?,
        args[4].to_string_lossy().parse()?,
    ))?;
    let mut cmd = CommandBuilder::new(&args[2]);
    // Seed only the interactive Bash default. Normal startup files still
    // decide the final prompt. Readline must not count SGR bytes as cells.
    if std::path::Path::new(&args[2])
        .file_name()
        .is_some_and(|n| n == "bash")
        && std::env::var_os("PS1").is_none()
        && std::env::var_os("NO_COLOR").is_none()
    {
        cmd.env(
            "PS1",
            r"\[\e[90m\][\[\e[32m\]\u@\h \[\e[36m\]\W\[\e[90m\]]\[\e[94m\]\$\[\e[0m\] ",
        );
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.cwd(std::env::current_dir()?);
    let mut reader = pair.master.try_clone_reader()?;
    let mut writer = pair.master.take_writer()?;
    let mut spawned = pair.slave.spawn_command(cmd)?;
    // portable-pty's generic status loses the Linux signal number.
    let child = (spawned.as_mut() as &mut dyn portable_pty::Child)
        .downcast_mut::<std::process::Child>()
        .ok_or("Expected native Linux child")?;
    drop(pair.slave);
    let output = thread::spawn(move || {
        let mut buf = [0; 16384];
        let mut out = io::stdout().lock();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || out.write_all(&buf[..n]).and_then(|_| out.flush()).is_err() {
                break;
            }
        }
    });
    let (stop, stopped) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            match serde_json::from_str(&line) {
                Ok(Control::Input(s)) => {
                    if writer.write_all(s.as_bytes()).is_err() {
                        break;
                    }
                }
                Ok(Control::Bytes(b)) => {
                    if writer.write_all(&b).is_err() {
                        break;
                    }
                }
                Ok(Control::Resize(r, c)) => {
                    if pair.master.resize(size(r, c)).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = stop.send(());
    });
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if stopped.recv_timeout(std::time::Duration::from_millis(50))
            != Err(mpsc::RecvTimeoutError::Timeout)
        {
            // Allow the shell to terminate cleanly before forced shutdown.
            unsafe {
                libc::kill(child.id() as i32, libc::SIGHUP);
            }
            thread::sleep(std::time::Duration::from_millis(100));
            let _ = child.kill();
            break child.wait()?;
        }
    };
    // Only this dedicated helper's direct, unreaped children can be signalled.
    // Reaping each generation adopts any descendants it left behind.
    for _ in 0..50 {
        let pid = std::process::id();
        let children = std::fs::read_to_string(format!("/proc/self/task/{pid}/children"))?;
        if children.trim().is_empty() {
            break;
        }
        for id in children
            .split_whitespace()
            .filter_map(|s| s.parse::<i32>().ok())
        {
            unsafe {
                libc::kill(id, libc::SIGKILL);
                libc::waitpid(id, std::ptr::null_mut(), libc::WNOHANG);
            }
        }
        thread::sleep(std::time::Duration::from_millis(10));
    }
    let _ = output.join();
    use std::os::unix::process::ExitStatusExt;
    Ok(status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(0)))
}

struct Session {
    input: Mutex<Option<ChildStdin>>,
    output: Mutex<ChildStdout>,
    exit: Mutex<mpsc::Receiver<i32>>,
    pid: u32,
    birth: u64,
}
impl Session {
    fn stop(&self) {
        // EOF requests orderly shell teardown. A blocked writer must never
        // block the GTK thread, so keep a separate escalation path.
        if let Ok(mut input) = self.input.try_lock() {
            input.take();
        }
        let (pid, birth) = (self.pid, self.birth);
        thread::spawn(move || {
            thread::sleep(std::time::Duration::from_millis(350));
            if let Some(cancel) = supervisor::capture_cancel_tree(pid as i32, birth) {
                cancel()
            }
        });
    }
}
#[derive(Default)]
pub struct Terminals(Mutex<HashMap<(String, u64), Arc<Session>>>);
impl Terminals {
    fn get(&self, owner: &str, id: u64) -> Result<Arc<Session>> {
        self.0
            .lock()
            .unwrap()
            .get(&(owner.into(), id))
            .cloned()
            .ok_or("Terminal closed".into())
    }
    pub fn active(&self, owner: &str) -> bool {
        self.0
            .lock()
            .unwrap()
            .keys()
            .any(|(label, _)| label == owner)
    }

    pub fn close(&self, owner: &str, id: Option<u64>) {
        self.0.lock().unwrap().retain(|(label, key), s| {
            if label == owner && id.is_none_or(|i| i == *key) {
                s.stop();
                false
            } else {
                true
            }
        });
    }
}
fn shell() -> Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    [
        std::env::var_os("SHELL").map(PathBuf::from),
        Some("/bin/bash".into()),
        Some("/bin/sh".into()),
    ]
    .into_iter()
    .flatten()
    .find(|p| {
        p.is_absolute()
            && p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
    .ok_or("No executable shell found".into())
}
#[tauri::command]
pub async fn terminal_open(
    window: Window,
    state: State<'_, Terminals>,
    cwd: Option<PathBuf>,
    rows: u16,
    cols: u16,
) -> Result<(u64, String)> {
    let owner = window.label();
    if owner != "main" && !owner.starts_with("workspace-") {
        return Err("Open a workspace window first".into());
    }
    let dir = cwd
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .ok_or("No working directory")?;
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(format!("Invalid directory: {}", dir.display()));
    }
    let shell = shell()?;
    let mut runs = state.0.lock().unwrap();
    // Parking can reuse a label, never a session ID. Reject queued
    // opens once the native window has gone away.
    use tauri::Manager;
    if window.get_webview_window(owner).is_none() {
        return Err("Workspace window closed".into());
    }
    if runs.keys().filter(|(label, _)| label == owner).count() >= LIMIT || runs.len() >= 32 {
        return Err("Terminal session limit reached".into());
    }
    let mut command = Command::new(std::env::current_exe().map_err(err)?);
    command
        .arg(MODE)
        .arg(&shell)
        .arg(rows.to_string())
        .arg(cols.to_string())
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let mut child = supervisor::spawn(&mut command).map_err(err)?;
    let pid = child.id();
    let Some(birth) = supervisor::process_birth(pid as i32) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Terminal helper exited".into());
    };
    let (tx, rx) = mpsc::channel();
    let s = Session {
        input: Mutex::new(child.stdin.take()),
        output: Mutex::new(child.stdout.take().unwrap()),
        exit: Mutex::new(rx),
        pid,
        birth,
    };
    thread::spawn(move || {
        let _ = tx.send(child.wait().ok().and_then(|s| s.code()).unwrap_or(255));
    });
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    runs.insert((owner.into(), id), Arc::new(s));
    Ok((
        id,
        shell.file_name().unwrap().to_string_lossy().into_owned(),
    ))
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[tauri::command]
pub async fn terminal_read(
    window: Window,
    state: State<'_, Terminals>,
    id: u64,
) -> Result<Response> {
    let s = state.get(window.label(), id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = s.output.try_lock().map_err(|_| "Read already pending")?;
        let mut buf = vec![0; 16384];
        let n = out.read(&mut buf).map_err(err)?;
        buf.truncate(n);
        Ok(Response::new(buf))
    })
    .await
    .map_err(err)?
}
/// Clipboard text, or the PRIMARY selection, for a paste the user asked for. WebKitGTK refuses clipboard
/// reads from the page, so GTK reads it here. None means there was no text or
/// the owner did not hand it over; GTK does not say which. It is also None for
/// PRIMARY when the desktop has middle-click paste turned off.
#[tauri::command]
pub async fn terminal_clipboard(window: Window, primary: bool) -> Result<Option<String>> {
    let (tx, rx) = mpsc::channel();
    // Asynchronous on the GTK thread: a slow clipboard owner must not freeze the IDE.
    window
        .run_on_main_thread(move || {
            use gtk::{gdk, prelude::GtkSettingsExt};
            if primary && !gtk::Settings::default().is_none_or(|s| s.is_gtk_enable_primary_paste())
            {
                let _ = tx.send(None);
                return;
            }
            let source = if primary {
                gdk::SELECTION_PRIMARY
            } else {
                gdk::SELECTION_CLIPBOARD
            };
            gtk::Clipboard::get(&source).request_text(move |_, text| {
                let _ = tx.send(text.map(str::to_owned));
            });
        })
        .map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "The program that owns the copied text did not answer".into())
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn terminal_control(
    window: Window,
    state: State<'_, Terminals>,
    id: u64,
    control: Control,
) -> Result<()> {
    let s = state.get(window.label(), id)?;
    let length = match &control {
        Control::Input(text) => text.len(),
        Control::Bytes(bytes) => bytes.len(),
        Control::Resize(..) => 0,
    };
    if length > 65536 {
        return Err("Input too large".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut input = s.input.try_lock().map_err(|_| "Input busy")?;
        let mut frame = serde_json::to_vec(&control).map_err(err)?;
        frame.push(b'\n');
        input
            .as_mut()
            .ok_or("Terminal closed")?
            .write_all(&frame)
            .map_err(err)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn terminal_exit(window: Window, state: State<'_, Terminals>, id: u64) -> Result<i32> {
    let s = state.get(window.label(), id)?;
    let code = tauri::async_runtime::spawn_blocking(move || {
        s.exit
            .try_lock()
            .map_err(|_| "Exit already pending")?
            .recv_timeout(std::time::Duration::from_secs(3))
            .map_err(err)
    })
    .await
    .map_err(err)??;
    state.0.lock().unwrap().remove(&(window.label().into(), id));
    Ok(code)
}
#[tauri::command]
pub fn terminal_close(window: Window, state: State<'_, Terminals>, id: u64) {
    state.close(window.label(), Some(id))
}
