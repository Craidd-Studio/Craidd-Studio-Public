//! Craidd's real session engine with a real lldb-dap, in a windowless Tauri
//! app. No WebDriver, UI harness or IDE window. HOME is a scratch folder, so
//! the user's preferences are never read or written.
use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Child;
use tauri::Listener;

const LABEL: &str = "engine-test";
const BUILD_ID: &str = "c4a1dd00000000000000000000000000000000ff";

// PR_SET_PTRACER_ANY lets lldb-dap attach when Yama's ptrace_scope is 1.
const NEVER_STOPS: &str = r#"
#include <chrono>
#include <cstdio>
#include <sys/prctl.h>
#include <thread>
int main(int, char** argv) {
    prctl(PR_SET_PTRACER, PR_SET_PTRACER_ANY, 0, 0, 0);
    std::thread worker([] { for (;;) std::this_thread::sleep_for(std::chrono::milliseconds(50)); });
    for (unsigned count = 0;; ++count) {
        if (FILE* file = std::fopen(argv[1], "w")) { std::fprintf(file, "%u", count); std::fclose(file); }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
}
"#;

// Craidd caps each lookup at 5 s. Raising only that cap keeps one library load
// held past the watchdog's 30 s; the rest of the traffic is lldb-dap's own.
const SLOW_LOOKUP_ADAPTER: &str = r#"#!/usr/bin/env python3
import re, subprocess, sys
adapter = subprocess.Popen(["REAL_ADAPTER"], stdin=subprocess.PIPE)
source = sys.stdin.buffer
while True:
    length = None
    while (line := source.readline()).strip():
        if line.lower().startswith(b"content-length:"): length = int(line.split(b":")[1])
    if length is None: break
    body = source.read(length).replace(b"debuginfod.timeout 5\"", b"debuginfod.timeout 120\"")
    adapter.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
    adapter.stdin.flush()
adapter.stdin.close()
adapter.wait()
"#;

/// In place of the minutes after which Craidd gives up.
pub(super) static GIVE_UP_AFTER: Mutex<Option<Duration>> = Mutex::new(None);

struct Target(Child);
impl Drop for Target {
    fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); }
}

/// Also ends this test's own session if an assertion fails.
struct Scratch(PathBuf, Option<AppHandle>);
impl Drop for Scratch {
    fn drop(&mut self) {
        if let Some(app) = &self.1 {
            let session = app.state::<DebugManager>().0.lock().ok().and_then(|active| active.get(LABEL).cloned());
            if let Some(session) = session {
                if let Some(cancel) = crate::process_supervisor::capture_cancel_tree(session.pgid, session.birth)
                    .filter(|_| session.attached.is_none()) { cancel(); }
            }
        }
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Default)]
struct Events(Arc<Mutex<Vec<(Instant, Value)>>>);
impl Events {
    fn find(&self, matches: impl Fn(&Value) -> bool) -> Option<Instant> {
        self.0.lock().unwrap().iter().find(|(_, event)| matches(event)).map(|(at, _)| *at)
    }
    fn status(&self, status: &str) -> Option<Instant> { self.find(|event| event["status"] == status) }
    fn wait(&self, what: &str, limit: Duration, matches: impl Fn(&Value) -> bool) -> Instant {
        let deadline = Instant::now() + limit;
        loop {
            if let Some(at) = self.find(&matches) { return at; }
            assert!(Instant::now() < deadline, "no {what} within {limit:?}: {:#?}", self.0.lock().unwrap());
            thread::sleep(Duration::from_millis(50));
        }
    }
    fn no_refusals(&self) {
        assert!(self.find(|event| event["text"].as_str().is_some_and(|text| text.contains("notStopped"))).is_none(),
            "expected threads refusals stay out of Output");
    }
    fn restart(&self, phase: &str) -> Instant {
        self.0.lock().unwrap().clear();
        eprintln!("== {phase}");
        Instant::now()
    }
    fn print(&self, since: Instant) {
        for (at, event) in self.0.lock().unwrap().iter() {
            let status = event["status"].as_str().unwrap_or("");
            if matches!(status, "starting" | "running" | "paused" | "terminated" | "error") {
                eprintln!("  {:6.2}s {status}: {}", at.duration_since(since).as_secs_f32(),
                    event["text"].as_str().or(event["reason"].as_str()).unwrap_or(""));
            }
        }
    }
}

fn compile(folder: &Path, args: &[&str]) {
    assert!(Command::new("g++").current_dir(folder).args(args).status().unwrap().success(), "g++ {args:?}");
}

fn count(file: &Path) -> u32 {
    std::fs::read_to_string(file).ok().and_then(|text| text.parse().ok()).unwrap_or(0)
}

fn advances(file: &Path) -> bool {
    let before = count(file);
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if count(file) > before { return true; }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

fn tracer(pid: i32) -> i32 {
    std::fs::read_to_string(format!("/proc/{pid}/status")).unwrap_or_default().lines()
        .find_map(|line| line.strip_prefix("TracerPid:")?.trim().parse().ok()).unwrap_or(-1)
}

fn until(what: &str, limit: Duration, condition: impl Fn() -> bool) {
    let deadline = Instant::now() + limit;
    while !condition() {
        assert!(Instant::now() < deadline, "{what} did not happen within {limit:?}");
        thread::sleep(Duration::from_millis(50));
    }
}

/// Answers 404, except for the held library: those requests never finish.
fn symbol_server(held: Arc<AtomicU64>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    thread::spawn(move || {
        let mut open = Vec::new();
        for mut stream in listener.incoming().flatten() {
            let mut request = [0u8; 2048];
            let length = stream.read(&mut request).unwrap_or(0);
            if String::from_utf8_lossy(&request[..length]).contains(BUILD_ID) {
                held.fetch_add(1, Ordering::AcqRel);
                open.push(stream);
            } else {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
        }
    });
    url
}

fn launch(app: &AppHandle, folder: &Path, program: &str, counter: &Path) {
    launch_prepared(app.clone(), LABEL.into(), "cpp", folder.into(), String::new(), folder.join(program),
        vec![counter.to_string_lossy().into_owned()], BTreeMap::new(), vec![], None, None, None).unwrap();
}

fn debuggee(app: &AppHandle) -> i32 {
    // Read the kernel's view: the traced descendant of this session's adapter.
    let pgid = app.state::<DebugManager>().0.lock().unwrap().get(LABEL).unwrap().pgid;
    std::fs::read_dir("/proc").unwrap().flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse::<i32>().ok())
        .find(|pid| {
            let mut tracer = tracer(*pid);
            while tracer > 1 {
                if tracer == pgid { return true; }
                tracer = std::fs::read_to_string(format!("/proc/{tracer}/status")).unwrap_or_default().lines()
                    .find_map(|line| line.strip_prefix("PPid:")?.trim().parse().ok()).unwrap_or(0);
            }
            false
        }).expect("a traced program")
}

fn ended(app: &AppHandle) {
    until("the session's adapter exiting", Duration::from_secs(15), || debug_processes_stopped(app, LABEL));
}

#[test]
#[ignore = "takes about 5 minutes; requires lldb-dap with debuginfod support, g++, python3 and a display: \
    xvfb-run -a cargo test --lib native_sessions_with_real_lldb -- --ignored --nocapture"]
fn native_sessions_with_real_lldb() {
    let folder = std::env::temp_dir().join(format!("craidd-engine-test-{}", std::process::id()));
    std::fs::create_dir_all(folder.join("home")).unwrap();
    let mut scratch = Scratch(folder.clone(), None);
    let lookups = Arc::new(AtomicU64::new(0));
    std::env::set_var("HOME", folder.join("home"));
    std::env::remove_var("XDG_RUNTIME_DIR");
    std::env::set_var("GDK_BACKEND", "x11");
    std::env::set_var("DEBUGINFOD_URLS", symbol_server(lookups.clone()));
    std::env::set_var("DEBUGINFOD_CACHE_PATH", folder.join("cache"));

    std::fs::write(folder.join("runs.cpp"), NEVER_STOPS).unwrap();
    std::fs::write(folder.join("held.cpp"), "int craidd_held() { return 0; }\n").unwrap();
    // LLDB reads linked libraries before launch. dlopen before main() holds the
    // program where the watchdog must catch it: after launch is accepted.
    std::fs::write(folder.join("uses_held.cpp"),
        format!("#include <dlfcn.h>\nvoid* held = dlopen(HELD, RTLD_NOW);\n{NEVER_STOPS}")).unwrap();
    compile(&folder, &["-g", "runs.cpp", "-o", "runs"]);
    compile(&folder, &["-shared", "-fPIC", "held.cpp", "-o", "libheld.so", &format!("-Wl,--build-id=0x{BUILD_ID}")]);
    compile(&folder, &["-g", "uses_held.cpp", "-o", "uses_held", "-ldl",
        &format!("-DHELD=\"{}\"", folder.join("libheld.so").display())]);

    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default().any_thread()
        .manage(DebugManager::default())
        .manage(DebugBuildManager::default())
        .manage(super::super::profiling::ProfileManager::default())
        .manage(super::super::ldi::LdiManager::default())
        .manage(super::super::native_debug::NativeDebugManager::default())
        .manage(super::super::build_order::OrderManager::default())
        .manage(super::super::linked_windows::LinkedWindowRegistry::default())
        .build(context).unwrap();
    let events = Events::default();
    let sink = events.clone();
    app.listen_any("craidd:debug-state", move |event| {
        sink.0.lock().unwrap().push((Instant::now(), serde_json::from_str(event.payload()).unwrap()));
    });
    let app = app.handle().clone();
    scratch.1 = Some(app.clone());
    // The readiness rule itself, not an adapter stop or continue event.
    let by_execution = |event: &Value| event["status"] == "running" && event["text"].as_str()
        .is_some_and(|text| text.starts_with("Native execution observed"));
    let long = Duration::from_secs(65);

    let began = events.restart("attach to a running program, wait 65 s, detach");
    let counter = folder.join("attached");
    let target = Target(Command::new(folder.join("runs")).arg(&counter).spawn().unwrap());
    let pid = target.0.id() as i32;
    until("the target starting", Duration::from_secs(5), || count(&counter) > 0);
    let info = super::super::processes::info(pid).unwrap();
    let executable = super::super::processes::executable(&info.identity).unwrap();
    start_prepared(app.clone(), LABEL.into(), "cpp", folder.clone(), String::new(), executable, vec![],
        BTreeMap::new(), vec![], None, None, None, Some(info.identity), None).unwrap();
    events.wait("running after attach", Duration::from_secs(15), by_execution);
    thread::sleep(long);
    events.print(began);
    assert!(events.status("error").is_none() && events.status("terminated").is_none(), "still attached");
    events.no_refusals();
    assert!(has_debug_session(&app, LABEL));
    assert!(tracer(pid) > 0, "still traced");
    assert!(advances(&counter), "the attached program is still running");
    control_debug_by_label(&app, LABEL, "stop").unwrap();
    events.wait("detach", Duration::from_secs(10), |event| event["status"] == "terminated");
    ended(&app);
    events.print(began);
    assert_eq!(tracer(pid), 0, "no longer traced");
    assert!(advances(&counter), "the detached program is still running");
    eprintln!("  detached: program {pid} is untraced and its counter still advances");
    drop(target);

    let began = events.restart("launch a program that never stops, wait 65 s, Stop");
    let counter = folder.join("launched");
    launch(&app, &folder, "runs", &counter);
    let ready = events.wait("running after launch", Duration::from_secs(15), by_execution);
    assert!(ready.duration_since(began) >= SUSTAINED_EXECUTION);
    let pid = debuggee(&app);
    thread::sleep(long);
    events.print(began);
    assert!(events.status("paused").is_none() && events.status("error").is_none() && events.status("terminated").is_none());
    events.no_refusals();
    assert!(advances(&counter), "the launched program is still running");
    control_debug_by_label(&app, LABEL, "stop").unwrap();
    ended(&app);
    until("the launched program ending", Duration::from_secs(5), || !native_process_executing(i64::from(pid)));

    let real = std::env::var_os("PATH").and_then(|paths| std::env::split_paths(&paths)
        .map(|path| path.join("lldb-dap")).find(|path| path.is_file())).expect("lldb-dap on PATH");
    slow_and_stuck_starts(&app, &folder, &events, &real);

    let began = events.restart("launch a program held in library loading: it must time out");
    let adapter = folder.join("slow-lookup-lldb-dap");
    std::fs::write(&adapter, SLOW_LOOKUP_ADAPTER.replace("REAL_ADAPTER", &real.to_string_lossy())).unwrap();
    std::fs::set_permissions(&adapter, std::fs::Permissions::from_mode(0o755)).unwrap();
    super::super::toolchain::set_tool_default("cpp".into(), "debugger".into(), Some(adapter.to_string_lossy().into_owned())).unwrap();
    super::super::toolchain::set_debug_symbol_downloads("cpp".into(), true).unwrap();
    let counter = folder.join("held-counter");
    *GIVE_UP_AFTER.lock().unwrap() = Some(Duration::from_secs(35));
    launch(&app, &folder, "uses_held", &counter);
    until("the symbol lookup being held", Duration::from_secs(15), || lookups.load(Ordering::Acquire) > 0);
    events.wait("launch accepted", Duration::from_secs(15), |event| event["text"].as_str()
        .is_some_and(|text| text.starts_with("Debugger connected; waiting")));
    let pid = debuggee(&app);
    assert!(!native_process_executing(i64::from(pid)), "the program is held");
    let timeout = events.wait("the watchdog", Duration::from_secs(40), |event| event["status"] == "error");
    events.print(began);
    assert!(events.find(|event| event["status"] == "error" && event["text"].as_str()
        .is_some_and(|text| text.contains("was not observed within 35 seconds. Check LLDB symbol downloads"))).is_some());
    assert!(timeout.duration_since(began) >= Duration::from_secs(35));
    assert!(events.find(|event| event["text"].as_str().is_some_and(|text| text.contains("is still loading the program after 30 seconds"))).is_some());
    assert!(events.status("running").is_none(), "a held program must never be reported as running");
    events.no_refusals();
    assert!(!counter.exists(), "main() never ran");
    ended(&app);
    until("the held program ending", Duration::from_secs(5), || !Path::new(&format!("/proc/{pid}")).exists());
    eprintln!("  timed out, never reported running, program {pid} cleaned up");
    drop(scratch);
}

/// Needs `runs` in the folder. Leaves a stand-in adapter chosen.
fn slow_and_stuck_starts(app: &AppHandle, folder: &Path, events: &Events, real: &Path) {
    let adapter = folder.join("stand-in-lldb-dap");
    let begin = |phase: &str, script: String| {
        std::fs::write(&adapter, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&adapter, std::fs::Permissions::from_mode(0o755)).unwrap();
        super::super::toolchain::set_tool_default("cpp".into(), "debugger".into(), Some(adapter.to_string_lossy().into_owned())).unwrap();
        let began = events.restart(phase);
        launch(app, folder, "runs", &folder.join("late"));
        let pgid = app.state::<DebugManager>().0.lock().unwrap().get(LABEL).unwrap().pgid;
        (began, pgid)
    };
    // The stand-in leads a process group, which holds everything it started.
    let nothing_left = |pgid: i32| {
        ended(app);
        until("everything ending", Duration::from_secs(5), || unsafe { libc::killpg(pgid, 0) } == -1);
    };
    let slow = |event: &Value| event["text"].as_str().is_some_and(|text| text.contains("is still starting after 15 seconds"));
    let never = || "sleep 600 & wait".to_string();

    let (began, pgid) = begin("an adapter that answers after 20 s: it is waited for", format!("sleep 20; exec '{}'", real.display()));
    let ready = events.wait("running", Duration::from_secs(40), |event| event["status"] == "running" || event["status"] == "error");
    events.print(began);
    assert!(events.status("error").is_none(), "it was given up");
    assert!(ready.duration_since(began) >= Duration::from_secs(20) && events.find(slow).is_some());
    assert!(advances(&folder.join("late")));
    control_debug_by_label(app, LABEL, "stop").unwrap();
    nothing_left(pgid);

    for seconds in [0, 2, 17] {
        let (began, pgid) = begin(&format!("an adapter that never answers: Stop after {seconds} s"), never());
        thread::sleep(Duration::from_secs(seconds));
        assert_eq!(events.find(slow).is_some(), seconds > 15);
        control_debug_by_label(app, LABEL, "stop").unwrap();
        nothing_left(pgid);
        events.print(began);
        assert!(events.status("error").is_none());
    }

    let (began, pgid) = begin("an adapter that ends: it is reported at once", "exit 1".into());
    let over = events.wait("the end", Duration::from_secs(5), |event| event["status"] == "terminated");
    events.print(began);
    assert!(over.duration_since(began) < Duration::from_secs(3));
    nothing_left(pgid);

    *GIVE_UP_AFTER.lock().unwrap() = Some(Duration::from_secs(18));
    let (began, pgid) = begin("an adapter that never answers: it is given up", never());
    events.wait("the report", Duration::from_secs(25), |event| event["status"] == "error"
        && event["text"].as_str().is_some_and(|text| text.contains("did not respond to initialization within 18 seconds")));
    events.print(began);
    assert!(events.find(slow).is_some());
    nothing_left(pgid);
    *GIVE_UP_AFTER.lock().unwrap() = None;
}
