use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use super::breakpoints::Breakpoint;
use super::linked_windows::{note_debug_details, note_debug_output, note_debug_state};
use super::toolchain::{get_toolchain, resolve_known_program};
use crate::lsp::framing::{read_frame, FrameError, FrameLimits};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugRequest {
    pub cwd: String,
    pub solution_path: String,
    pub method: String,
    pub profile: String,
    #[serde(default)]
    pub command_args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub order: Option<super::build_order::OrderRequest>,
    #[serde(default)]
    pub breakpoints: Vec<Breakpoint>,
    /// The command's first word. Only `node` uses it: a path there is the Node to debug with.
    #[serde(default)]
    pub program: Option<String>,
    #[serde(skip)]
    pub ldi_token: Option<u64>,
}

struct Session {
    attached: Option<super::processes::ProcessIdentity>,
    disconnect_ack: AtomicBool,
    /// Any disconnect sent. An attached session must not await an ack it never requested.
    disconnect_requested: AtomicBool,
    /// DAP: configurationDone is sent only when the adapter advertises it.
    configuration_done_supported: AtomicBool,
    /// Verified Unity Editor managed-debugger port for the DotRush Mono route.
    unity_port: Option<u16>,
    profile_id: Mutex<Option<String>>,
    writer: super::debug_transport::DapWriter,
    next_seq: AtomicU64,
    thread_id: AtomicI64,
    ldi_token: Option<u64>,
    multi_thread: bool,
    native_single_step: AtomicBool,
    native_step_request: Mutex<Option<NativeStepRequest>>,
    exclusive_next_mode: AtomicU8,
    exclusive_step_in_flight: AtomicBool,
    threads: Mutex<ThreadBook>,
    inspection_requests: Mutex<HashMap<u64, SelectionRequest>>,
    /// Responses awaited by `debug_inspect` (variable expansion, Watch).
    client_requests: Mutex<HashMap<u64, std::sync::mpsc::Sender<Value>>>,
    transport_busy: AtomicBool,
    pgid: i32,
    birth: u64,
    stopping: AtomicBool,
    /// Set with `stopping`; a broken pipe after Stop or exit is expected, not reported.
    transport_quiet: Arc<AtomicBool>,
    breakpoint_files: Mutex<HashSet<String>>,
    breakpoints_ready: AtomicBool,
    solution_path: String,
    /// Stable linked instance identities whose scoped red breakpoints this
    /// debugger activates, besides `all`. The first is the window's own.
    instances: Vec<String>,
    blue: Mutex<Vec<super::ldi::ManagedBlueBreakpoint>>,
    private_breakpoints: Mutex<Vec<Breakpoint>>,
    alive: Arc<AtomicBool>,
    reaped: Arc<AtomicBool>,
}

#[derive(Clone, Copy)]
enum NativeStepPhase { Holding, Selecting, Stepping, AwaitingStop, CheckingPlan, SelectingForDiscard, Discarding, Releasing, ReleaseFailed }

struct NativeStepRequest {
    sequence: u64,
    thread_id: i64,
    phase: NativeStepPhase,
    plan_index: Option<u32>,
    held_ids: Vec<i64>,
    holds_known: bool,
    failure: Option<String>,
}

#[derive(Clone)]
struct ThreadRow {
    name: String,
    state: &'static str,
    reason: Option<String>,
    incarnation: u64,
    first_seen: Instant,
    running_since: Option<Instant>,
    ran_for: Duration,
    run_observed: bool,
}

impl ThreadRow {
    fn new(name: String, state: &'static str, incarnation: u64) -> Self {
        let now = Instant::now();
        Self { name, state, reason: None, incarnation, first_seen: now,
            running_since: (state == "running").then_some(now),
            ran_for: Duration::ZERO, run_observed: state == "running" }
    }

    fn ran_ms(&self) -> u128 {
        (self.ran_for + self.running_since.map_or(Duration::ZERO, |since| since.elapsed())).as_millis()
    }

    fn transition(&mut self, state: &'static str, reason: Option<String>) {
        let now = Instant::now();
        if let Some(since) = self.running_since.take() { self.ran_for += now.saturating_duration_since(since); }
        self.state = state;
        self.reason = reason;
        if state == "running" { self.running_since = Some(now); self.run_observed = true; }
    }
}

struct CompletedThreadRow {
    id: i64,
    name: String,
    observed_ms: u128,
    ran_ms: u128,
    run_observed: bool,
    incarnation: u64,
}

#[derive(Default)]
struct ThreadBook {
    rows: BTreeMap<i64, ThreadRow>,
    completed: VecDeque<CompletedThreadRow>,
    selected_id: Option<i64>,
    all_stopped: bool,
    stop_epoch: u64,
    selection_epoch: u64,
    min_response_seq: u64,
    last_response_seq: u64,
    stale: bool,
    next_incarnation: u64,
    waiting_for_stopped_membership: bool,
}

fn generic_thread_name(name: &str, id: i64) -> bool {
    let trimmed = name.trim();
    let unwrapped = trimmed.strip_prefix('<').and_then(|name| name.strip_suffix('>'))
        .unwrap_or(trimmed).trim();
    matches!(unwrapped.to_ascii_lowercase().as_str(),
        "no name" | "no named thread" | "unnamed" | "unnamed thread")
        || unwrapped.eq_ignore_ascii_case(&format!("Thread {id}"))
}

impl ThreadBook {
    fn snapshot(&self, session: &Session) -> Value {
        self.snapshot_for(format!("{}:{}", session.pgid, session.birth))
    }

    fn snapshot_for(&self, session_key: String) -> Value {
        json!({"status":"threads", "sessionKey":session_key,
            "stale":self.stale, "allThreadsStopped":self.all_stopped,
            "threads":self.rows.iter().map(|(id, row)| json!({"id":id, "name":row.name,
                "state":row.state, "reason":row.reason, "incarnation":row.incarnation,
                "observedMs":row.first_seen.elapsed().as_millis(),
                "ranMs":row.ran_ms(), "runObserved":row.run_observed})).collect::<Vec<_>>(),
            "completed":self.completed.iter().map(|row| json!({"id":row.id, "name":row.name,
                "observedMs":row.observed_ms, "ranMs":row.ran_ms,
                "runObserved":row.run_observed, "incarnation":row.incarnation})).collect::<Vec<_>>()})
    }

    fn started(&mut self, id: i64) {
        if id <= 0 { return; }
        if let Some(row) = self.rows.get_mut(&id) {
            if row.state == "unknown" && !self.all_stopped { row.transition("running", None); }
            return;
        }
        self.next_incarnation += 1;
        self.rows.insert(id, ThreadRow::new(format!("Thread {id}"),
            if self.all_stopped { "paused" } else { "running" }, self.next_incarnation));
    }

    fn finish(&mut self, id: i64) {
        let Some(row) = self.rows.remove(&id) else { return; };
        let ran_ms = row.ran_ms();
        self.completed.push_back(CompletedThreadRow { id, name: row.name,
            observed_ms: row.first_seen.elapsed().as_millis(), ran_ms,
            run_observed: row.run_observed, incarnation: row.incarnation });
        if self.completed.len() > 3 { self.completed.pop_front(); }
        if self.selected_id == Some(id) { self.selected_id = None; }
    }

    fn stopped(&mut self, id: i64, reason: &str, all: bool) {
        self.stop_epoch += 1;
        self.selection_epoch += 1;
        self.all_stopped = all;
        self.waiting_for_stopped_membership = false;
        if all {
            for row in self.rows.values_mut() { row.transition("paused", None); }
        }
        if id > 0 {
            self.selected_id = Some(id);
            if !self.rows.contains_key(&id) {
                self.started(id);
            }
            let row = self.rows.get_mut(&id).expect("stopped thread was inserted");
            if all && row.state == "paused" { row.reason = Some(reason.into()); }
            else { row.transition("paused", Some(reason.into())); }
        }
    }

    fn continued(&mut self, id: i64, all: bool) {
        self.stop_epoch += 1;
        self.selection_epoch += 1;
        self.waiting_for_stopped_membership = false;
        if all {
            self.selected_id = None;
            for row in self.rows.values_mut() { row.transition("running", None); }
            self.all_stopped = false;
        } else if let Some(row) = self.rows.get_mut(&id) {
            row.transition("running", None);
        } else if id <= 0 {
            for row in self.rows.values_mut().filter(|row| row.state == "paused") {
                row.transition("unknown", None);
            }
        }
        if !all && self.selected_id == Some(id) { self.selected_id = None; }
        if !all { self.all_stopped = false; }
    }

    /// Returns true when the adapter omitted the just-stopped thread and a
    /// single immediate refresh should be requested before removing it.
    fn replace_membership(&mut self, items: &[Value]) -> bool {
        let missing_stopped = self.selected_id.is_some_and(|id|
            self.rows.get(&id).is_some_and(|row| row.state == "paused")
                && !items.iter().any(|item| item["id"].as_i64() == Some(id)));
        if missing_stopped && !self.waiting_for_stopped_membership {
            self.waiting_for_stopped_membership = true;
            self.stale = true;
            return true;
        }
        self.waiting_for_stopped_membership = false;
        let mut next = BTreeMap::new();
        let mut previous = std::mem::take(&mut self.rows);
        for item in items {
            let Some(id) = item["id"].as_i64().filter(|id| *id > 0) else { continue };
            let name = item["name"].as_str().filter(|name| !name.is_empty())
                .map(str::to_owned).unwrap_or_else(|| format!("Thread {id}"));
            let mut row = if let Some(row) = previous.remove(&id) { row } else {
                self.next_incarnation += 1;
                ThreadRow::new(name.clone(), if self.all_stopped { "paused" } else { "unknown" }, self.next_incarnation)
            };
            // A running-thread refresh can lose a name that the adapter
            // reported while paused. Keep it for this incarnation only.
            if generic_thread_name(&row.name, id) || !generic_thread_name(&name, id) {
                row.name = name;
            }
            next.insert(id, row);
        }
        self.rows = next;
        for (id, row) in previous {
            let ran_ms = row.ran_ms();
            self.completed.push_back(CompletedThreadRow { id, name: row.name,
                observed_ms: row.first_seen.elapsed().as_millis(), ran_ms,
                run_observed: row.run_observed, incarnation: row.incarnation });
            if self.completed.len() > 3 { self.completed.pop_front(); }
        }
        if self.selected_id.is_some_and(|id| !self.rows.contains_key(&id)) { self.selected_id = None; }
        false
    }

    fn accepts(&self, selection: SelectionRequest) -> bool {
        self.stop_epoch == selection.stop_epoch
            && self.selection_epoch == selection.selection_epoch
            && self.rows.get(&selection.thread_id).is_some_and(|row| row.state == "paused"
                && row.incarnation == selection.incarnation)
    }
}

#[derive(Clone, Copy)]
struct SelectionRequest {
    stop_epoch: u64,
    selection_epoch: u64,
    thread_id: i64,
    incarnation: u64,
    stage: &'static str,
}

#[derive(Default)]
pub struct DebugManager(Mutex<HashMap<String, Arc<Session>>>, Mutex<HashMap<String, Vec<Arc<AtomicBool>>>>);

pub fn has_attached_target(app:&AppHandle,target:&super::processes::ProcessIdentity)->bool {
    app.state::<DebugManager>().0.lock().map(|sessions|sessions.values().any(|s|s.alive.load(Ordering::Acquire) && s.attached.as_ref()==Some(target))).unwrap_or(true)
}

struct BuildJob {
    pgid: i32,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct DebugBuildManager(Mutex<HashMap<String, BuildJob>>);

impl Drop for DebugBuildManager {
    fn drop(&mut self) {
        if let Ok(active) = self.0.lock() {
            for job in active.values() {
                job.cancelled.store(true, Ordering::Release);
                if job.pgid > 0 { unsafe { libc::killpg(job.pgid, libc::SIGTERM); } }
            }
        }
    }
}

impl Drop for DebugManager {
    fn drop(&mut self) {
        if let Ok(active) = self.0.lock() {
            for session in active.values().filter(|session| session.alive.load(Ordering::Acquire)) {
                if session.attached.is_some() { let _ = request(session, "disconnect", disconnect_arguments(session)); }
                else { unsafe { libc::killpg(session.pgid, libc::SIGTERM); } }
            }
        }
    }
}

pub(crate) fn emit(app: &AppHandle, label: &str, value: Value) {
    if let Some(status) = value["status"].as_str() {
        if matches!(status, "building" | "starting" | "running" | "paused" | "terminated" | "error") {
            let native_routed = value["nativeRouted"] == true;
            note_debug_state(app, label, status, if native_routed { None } else { value["file"].as_str() },
                if native_routed { None } else { value["line"].as_u64().and_then(|line| u32::try_from(line).ok()) },
                value["reason"].as_str().or_else(|| if status == "error" { value["text"].as_str() } else { None }));
        }
    }
    if value["status"] == "output" || value["status"] == "error" {
        if let Some(text) = value["text"].as_str() { note_debug_output(app, label, text); }
    }
    if value["frames"].is_array() || value["variables"].is_array() {
        note_debug_details(app, label, &value);
    }
    let _ = app.emit_to(label, "craidd:debug-state", value);
}

fn emit_current_session(app: &AppHandle, label: &str, session: &Session, value: Value) {
    let current = app.try_state::<DebugManager>().is_some_and(|manager| manager.0.lock()
        .is_ok_and(|active| active.get(label)
            .is_some_and(|active| active.pgid == session.pgid && active.birth == session.birth)));
    if current { emit(app, label, value); }
}

pub fn has_debug_session(app: &AppHandle, label: &str) -> bool {
    app.try_state::<DebugManager>().is_some_and(|manager| manager.0.lock().is_ok_and(|active| active.contains_key(label)))
        || app.try_state::<DebugBuildManager>().is_some_and(|manager| manager.0.lock().is_ok_and(|active| active.contains_key(label)))
}

/// Disconnect removes the control slot before the reader has reaped the
/// adapter and released its Tauri frontend lease. Restart waits for both.
pub fn debug_processes_stopped(app: &AppHandle, label: &str) -> bool {
    let Some(manager) = app.try_state::<DebugManager>() else { return true; };
    let Ok(mut drains) = manager.1.lock() else { return false; };
    let Some(active) = drains.get_mut(label) else { return true; };
    active.retain(|reaped| !reaped.load(Ordering::Acquire));
    active.is_empty()
}

pub fn update_solution_breakpoints(app: &AppHandle, solution_path: &str, points: &[Breakpoint]) {
    let Some(manager) = app.try_state::<DebugManager>() else { return; };
    let sessions: Vec<_> = manager.0.lock().ok().map(|active| active.iter()
        .filter(|(_, session)| session.solution_path == solution_path
            && session.breakpoints_ready.load(Ordering::Acquire))
        .map(|(label, session)| (label.clone(), session.clone())).collect()).unwrap_or_default();
    for (label, session) in sessions {
        if let Err(error) = send_breakpoints(&session, points) {
            emit(app, &label, json!({"status":"output", "text":format!("Could not update breakpoints: {error}")}));
        }
    }
}

fn request(session: &Session, command: &str, arguments: Value) -> Result<u64, String> {
    if command == "disconnect" { session.disconnect_requested.store(true, Ordering::Release); }
    let seq = session.next_seq.fetch_add(1, Ordering::Relaxed);
    let body = json!({ "seq": seq, "type": "request", "command": command, "arguments": arguments }).to_string();
    session.writer.send(&body)?;
    Ok(seq)
}

fn native_hold_expression(thread_id: i64) -> String {
    format!("script p=lldb.debugger.GetSelectedTarget().GetProcess(); \
        results=[(t.GetThreadID(),t.Suspend()) for t in p if t.GetThreadID()!={thread_id} and not t.IsSuspended()]; \
        print('CRAIDD_HOLDS:'+','.join(str(i) for i,ok in results if ok)+';FAILED:'+','.join(str(i) for i,ok in results if not ok))")
}

fn native_release_expression(ids: &[i64]) -> String {
    let ids = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    format!("script p=lldb.debugger.GetSelectedTarget().GetProcess(); \
        results=[(i, not p.GetThreadByID(i).IsValid() or not p.GetThreadByID(i).IsSuspended() or p.GetThreadByID(i).Resume()) for i in [{ids}]]; \
        print('CRAIDD_RELEASE:'+','.join(str(i) for i,ok in results if ok)+';FAILED:'+','.join(str(i) for i,ok in results if not ok))")
}

fn parse_native_ids(result: &str, prefix: &str) -> Result<(Vec<i64>, Vec<i64>), String> {
    let content = result.trim().strip_prefix(prefix).ok_or("LLDB did not confirm native thread state")?;
    let (complete, failed) = content.split_once(";FAILED:").ok_or("LLDB returned an incomplete native thread state")?;
    let parse = |text: &str| -> Result<Vec<i64>, String> {
        if text.is_empty() { return Ok(Vec::new()); }
        text.split(',').map(|id| id.parse::<i64>().ok().filter(|id| *id > 0)
            .ok_or_else(|| "LLDB returned an invalid native thread ID".into()))
            .collect()
    };
    Ok((parse(complete)?, parse(failed)?))
}

fn native_eval_error(message: &Value) -> Option<String> {
    if message["success"] != true {
        return Some(message["message"].as_str().unwrap_or("LLDB rejected the command").to_string());
    }
    let result = message["body"]["result"].as_str().unwrap_or("").trim_start();
    result.strip_prefix("error:").map(|text| text.trim().to_string())
}

fn secondary_native_stop(message: &Value, pending: Option<&NativeStepRequest>,
    recent: Option<&(i64, Vec<i64>)>) -> bool {
    if !matches!(message["body"]["reason"].as_str(), Some("step" | "breakpoint")) {
        return false;
    }
    let Some(reported) = message["body"]["threadId"].as_i64() else { return false; };
    if let Some(step) = pending {
        return step.holds_known
            && matches!(step.phase, NativeStepPhase::Stepping | NativeStepPhase::AwaitingStop
                | NativeStepPhase::CheckingPlan | NativeStepPhase::SelectingForDiscard
                | NativeStepPhase::Discarding | NativeStepPhase::Releasing)
            && reported != step.thread_id && step.held_ids.contains(&reported);
    }
    // This LLDB-DAP build can report the previously selected, held thread as
    // a second process-wide stop after the requested thread already stopped.
    recent.is_some_and(|(target, held)| reported != *target && held.contains(&reported)
        && message["body"]["allThreadsStopped"] == true)
}

fn native_receipt_output(body: &Value) -> bool {
    body["category"] == "console" && body["output"].as_str().is_some_and(|output|
        output.starts_with("CRAIDD_HOLDS:") || output.starts_with("CRAIDD_RELEASE:"))
}

fn request_native_eval(session: &Session, expression: String) -> Result<u64, String> {
    request(session, "evaluate", json!({"expression":expression, "context":"repl"}))
}

fn begin_native_release(session: &Session, step: &mut NativeStepRequest) -> Result<(), String> {
    let sequence = request_native_eval(session, native_release_expression(&step.held_ids))?;
    step.sequence = sequence;
    step.phase = NativeStepPhase::Releasing;
    session.transport_busy.store(true, Ordering::Release);
    Ok(())
}

fn begin_native_plan_check(session: &Session, step: &mut NativeStepRequest) -> Result<(), String> {
    // A Pause can report a completed DAP stop while LLDB's one-thread step
    // plan is still active. Releasing SBThread suspension alone then leaves
    // the debuggee in a tracing stop after Continue.
    let sequence = request_native_eval(session, format!("thread plan list -t {}", step.thread_id))?;
    step.sequence = sequence;
    step.phase = NativeStepPhase::CheckingPlan;
    session.transport_busy.store(true, Ordering::Release);
    Ok(())
}

fn active_native_plan_index(result: &str) -> Result<Option<u32>, String> {
    let mut in_active = false;
    let mut found_active = false;
    let mut highest = None;
    for line in result.lines() {
        let trimmed = line.trim();
        if trimmed == "Active plan stack:" {
            in_active = true;
            found_active = true;
            continue;
        }
        if trimmed.ends_with("plan stack:") { in_active = false; }
        if !in_active { continue; }
        if let Some(rest) = trimmed.strip_prefix("Element ") {
            if let Some((index, _)) = rest.split_once(':') {
                if let Ok(index) = index.parse::<u32>() {
                    if index > 0 { highest = Some(highest.map_or(index, |old: u32| old.max(index))); }
                }
            }
        }
    }
    if !found_active { return Err("LLDB did not report the active thread plan; Stop this debugger session".into()); }
    Ok(highest)
}

fn debug_frame_has_source(frame: &Value) -> bool {
    let Some(path) = frame["source"]["path"].as_str() else { return false; };
    let source = Path::new(path);
    frame["line"].as_u64().is_some_and(|line| line > 0)
        && source.is_file()
        && matches!(source.extension().and_then(|extension| extension.to_str()),
            Some("rs" | "c" | "C" | "h" | "H" | "hh" | "cc" | "cpp" | "cxx" | "c++"
                | "hpp" | "hxx" | "h++" | "inl" | "ipp" | "tpp" | "cs" | "S" | "s"
                | "asm" | "m" | "mm"
                | "ts" | "mts" | "cts" | "tsx" | "js" | "mjs" | "cjs" | "jsx"))
}

fn annotate_debug_frames(mut frames: Value) -> Value {
    if let Some(items) = frames.as_array_mut() {
        for frame in items {
            frame["craiddSourceAvailable"] = json!(debug_frame_has_source(frame));
        }
    }
    frames
}

fn fail_native_step(session: &Session, step: &mut NativeStepRequest, reason: String) -> Result<(), String> {
    step.failure = Some(reason);
    if step.holds_known {
        if let Err(error) = begin_native_release(session, step) {
            step.phase = NativeStepPhase::ReleaseFailed;
            return Err(error);
        }
        Ok(())
    } else {
        step.phase = NativeStepPhase::ReleaseFailed;
        Err("Native hold state is unverified; Stop this debugger session before continuing".into())
    }
}

fn request_selection(session: &Session, command: &str, arguments: Value,
    selection: SelectionRequest) -> Result<(), String> {
    // Hold the map lock until the request is sent and recorded; a fast adapter
    // response cannot reach the reader before its request identity exists.
    let mut pending = session.inspection_requests.lock().map_err(|error| error.to_string())?;
    let seq = request(session, command, arguments)?;
    pending.insert(seq, selection);
    Ok(())
}

fn disconnect_arguments(session: &Session) -> Value {
    json!({"terminateDebuggee":session.attached.is_none()})
}

fn request_session_stop(session: &Session) -> Result<(),String> {
    // Foreign targets NEVER enter supervisor tree cleanup, even on failure/timeout.
    let result=request(session,"disconnect",disconnect_arguments(session));
    if result.is_ok() { schedule_debug_stop(session); }
    result.map(|_|())
}

fn schedule_debug_stop(session: &Session) {
    session.transport_quiet.store(true, Ordering::Release);
    if session.attached.is_some() { session.stopping.store(true,Ordering::Release); return; }
    if session.stopping.swap(true, Ordering::AcqRel) { return; }
    if let Some(cancel) = crate::process_supervisor::capture_cancel_tree(session.pgid, session.birth) {
        thread::spawn(move || {
            // Graceful DAP disconnect first; then identity-scoped TERM/KILL.
            thread::sleep(Duration::from_millis(800));
            cancel();
        });
    }
}

/// DAP's standard reply to `threads` while the program runs, not an error.
/// If Craidd believes the program is fully stopped, the two disagree, so it
/// is reported. Every other refusal is reported too.
fn expected_threads_refusal(message: &Value, all_stopped: bool) -> bool {
    message["command"] == "threads" && message["message"] == "notStopped" && !all_stopped
}

const DAP_FRAME_LIMITS: FrameLimits = FrameLimits { max_body: 8_000_000, max_header_line: None };

/// DAP keeps its historical policy over the shared framing: EOF anywhere in
/// the headers is a clean end, and errors keep their original wording.
fn read_message(reader: &mut impl BufRead) -> Result<Option<Value>, String> {
    let bytes = match read_frame(reader, DAP_FRAME_LIMITS) {
        Ok(Some(bytes)) => bytes,
        Ok(None) | Err(FrameError::EofInHeaders) => return Ok(None),
        Err(FrameError::MissingLength) => return Err("DAP response omitted Content-Length".into()),
        Err(FrameError::TooLarge { .. }) => return Err("DAP response is too large".into()),
        Err(error) => return Err(error.to_string()),
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|e| e.to_string())
}

fn native_symbol_commands(download: bool) -> Vec<String> {
    // Core LLDB setting works without its optional Python/debuginfod plugins.
    // Executable/local debug files are still read. External symbol providers
    // (including remote repositories) are opt-in, session-local settings.
    let mut commands = vec![format!("settings set symbols.enable-external-lookup {download}")];
    if download { commands.push("settings set plugin.symbol-locator.debuginfod.timeout 5".into()); }
    commands
}

fn native_process_executing(pid: i64) -> bool {
    if pid <= 1 { return false; }
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| proc_stat_executing(&stat))
}

fn proc_stat_executing(stat: &str) -> bool {
    stat.rfind(')').and_then(|end| stat.as_bytes().get(end + 2))
        .is_some_and(|state| matches!(state, b'R' | b'S' | b'D' | b'I'))
}

/// A program runs briefly before and between library loads, where symbol
/// lookup can still hold it. Only an unbroken run counts as started.
const SUSTAINED_EXECUTION: Duration = Duration::from_millis(500);

#[derive(Default)]
struct SustainedExecution(Option<Instant>);

impl SustainedExecution {
    fn observe(&mut self, executing: bool, now: Instant) -> bool {
        if !executing { self.0 = None; return false; }
        now.duration_since(*self.0.get_or_insert(now)) >= SUSTAINED_EXECUTION
    }
}

/// How long a debugger may take to answer, or once it has, to get the program running: when to
/// say that it is slow, and when to give up. LLDB's files can come slowly from a busy disk.
fn start_limits(language: &str, connected: bool) -> (Option<Duration>, Duration) {
    let (slow, longest) = if connected { (30, 180) } else { (15, 120) };
    if !uses_lldb(language) { return (None, Duration::from_secs(slow)); }
    #[cfg(test)]
    if let Some(longest) = *engine_tests::GIVE_UP_AFTER.lock().unwrap() { return (Some(Duration::from_secs(slow)), longest); }
    (Some(Duration::from_secs(slow)), Duration::from_secs(longest))
}

/// Cargo options whose value can be the next argument.
const CARGO_VALUE_OPTIONS: &[&str] = &["--message-format", "--color", "--config", "-Z", "-p", "--package", "--bin", "--example",
    "-F", "--features", "-j", "--jobs", "--profile", "--target", "--target-dir", "-m", "--manifest-path"];

/// Splits as `cargo run` does: the program's arguments start after `--` or at the first bare one.
fn split_cargo_debug_args(mut command_args: Vec<String>) -> (Vec<String>, Vec<String>) {
    if command_args.first().is_some_and(|arg| matches!(arg.as_str(), "build" | "run" | "check")) {
        command_args.remove(0);
    }
    let mut end = 0;
    while let Some(arg) = command_args.get(end).filter(|arg| arg.starts_with('-') && *arg != "--") {
        let value = CARGO_VALUE_OPTIONS.contains(&arg.as_str())
            && command_args.get(end + 1).is_some_and(|next| !next.starts_with('-'));
        end += if value { 2 } else { 1 };
    }
    let mut program_args = command_args.split_off(end);
    if program_args.first().is_some_and(|arg| arg == "--") { program_args.remove(0); }
    let mut cargo_args = Vec::with_capacity(command_args.len());
    let mut skip_value = false;
    for arg in command_args {
        if skip_value {
            skip_value = false;
            continue;
        }
        if arg == "--message-format" {
            skip_value = true;
            continue;
        }
        if arg.starts_with("--message-format=") {
            continue;
        }
        cargo_args.push(arg);
    }
    (cargo_args, program_args)
}

/// The LLDB versions on which one-thread Step has been shown to work. Craidd builds it from LLDB's
/// scripting and `thread step-over`, for which LLDB promises nothing and announces nothing, so a
/// version is added here once every probe in experiments/lldb-native-thread-control passes on it,
/// and never because a neighbouring one works. On any other version the ordinary Step stays.
const ONE_THREAD_STEP_LLDBS: &[&str] = &["lldb version 23.1.1", "lldb version 23.1.7"];

fn single_thread_capabilities(language: &str, multi_thread: bool, ldi_token: Option<u64>, body: &Value) -> (bool, u8) {
    let native = matches!(language, "rust" | "cpp") && multi_thread
        && (ldi_token.is_none() || language == "cpp")
        && body["$__lldb_version"].as_str().is_some_and(|version| ONE_THREAD_STEP_LLDBS.contains(&version));
    let managed_origin = language == "csharp";
    // The managed origin may use one-thread Step before Blue; with_control
    // refuses this request while the original C# call is held by LDI.
    let exclusive = if multi_thread && (ldi_token.is_none() || managed_origin)
        && body["supportsSingleThreadExecutionRequests"] == true { 1 }
        else if managed_origin && multi_thread && body["craiddManagedExclusiveNext"] == true { 2 }
        else { 0 };
    (native, exclusive)
}

fn split_debug_args(method: &str, mut command_args: Vec<String>) -> (Vec<String>, Vec<String>) {
    // Nothing is built, and `--` means something to Node.
    if method == "node" { return (vec![], command_args); }
    if method == "cargo" { return split_cargo_debug_args(command_args); }
    let program_args = match command_args.iter().position(|arg| arg == "--") {
        Some(index) => {
            let values = command_args.split_off(index + 1);
            command_args.pop();
            values
        }
        None => vec![],
    };
    (command_args, program_args)
}

fn capture_build_lines<R: std::io::Read + Send + 'static>(
    reader: R,
    app: AppHandle,
    label: String,
    captured: Arc<Mutex<Vec<String>>>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        for line in BufReader::new(reader).lines().map_while(Result::ok) {
            if let Ok(mut lines) = captured.lock() { lines.push(line.clone()); }
            emit(&app, &label, json!({"status":"output", "text":line}));
        }
    })
}

pub(crate) fn run_build_command(
    app: &AppHandle,
    label: &str,
    cwd: &Path,
    program: &str,
    args: &[String],
    description: &str,
) -> Result<Vec<String>, String> {
    run_build_with_cancel(app, label, cwd, program, args, description, Arc::new(AtomicBool::new(false)))
}

pub(crate) fn run_build_with_cancel(
    app: &AppHandle, label: &str, cwd: &Path, program: &str, args: &[String],
    description: &str, cancelled: Arc<AtomicBool>,
) -> Result<Vec<String>, String> {
    if cancelled.load(Ordering::Acquire) { return Err("Debug build cancelled".into()); }
    let executable = resolve_known_program(program)?.unwrap_or_else(|| PathBuf::from(program));
    let mut command = Command::new(&executable);
    command.current_dir(cwd).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    unsafe { command.pre_exec(|| { if libc::setsid() == -1 { return Err(std::io::Error::last_os_error()); } Ok(()) }); }
    emit(app, label, json!({"status":"output", "text":format!("$ {} {}", executable.display(), args.join(" "))}));
    let mut child = crate::process_supervisor::spawn(&mut command).map_err(|e| format!("Could not {description}: {e}"))?;
    let pgid = child.id() as i32;
    app.state::<DebugBuildManager>().0.lock().map_err(|e| e.to_string())?
        .insert(label.into(), BuildJob { pgid, cancelled: cancelled.clone() });
    if cancelled.load(Ordering::Acquire) { unsafe { libc::killpg(pgid, libc::SIGTERM); } }

    let stdout = child.stdout.take().ok_or_else(|| format!("{description} output unavailable"))?;
    let stderr = child.stderr.take().ok_or_else(|| format!("{description} error output unavailable"))?;
    let captured = Arc::new(Mutex::new(Vec::<String>::new()));
    let out = capture_build_lines(stdout, app.clone(), label.into(), captured.clone());
    let err = capture_build_lines(stderr, app.clone(), label.into(), captured.clone());
    let status = child.wait().map_err(|e| format!("Could not wait for {description}: {e}"))?;
    let _ = out.join();
    let _ = err.join();
    if let Ok(mut builds) = app.state::<DebugBuildManager>().0.lock() {
        if builds.get(label).is_some_and(|job| job.pgid == pgid) { builds.remove(label); }
    }
    if cancelled.load(Ordering::Acquire) { return Err("Debug build cancelled".into()); }
    let lines = captured.lock().map_err(|e| e.to_string())?.clone();
    if !status.success() {
        let detail = lines.iter().rev().take(12).cloned().collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
        return Err(format!("{description} failed ({status}). {detail}"));
    }
    Ok(lines)
}

struct CargoExecutable {
    path: PathBuf,
    /// Built with debug assertions, by Cargo's own account: options, custom profiles and
    /// Cargo's configuration all have their say in that, so the command's text can't tell.
    for_debugging: bool,
}

fn cargo_executable(message: &Value) -> Option<CargoExecutable> {
    let is_bin = message["target"]["kind"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind == "bin"));
    if message["reason"] != "compiler-artifact" || !is_bin { return None; }
    Some(CargoExecutable { path: message["executable"].as_str()?.into(), for_debugging: message["profile"]["debug_assertions"] == true })
}

fn executable_from_cargo(app: &AppHandle, label: &str, cwd: &Path, release: bool, cargo_args: &[String]) -> Result<CargoExecutable, String> {
    let cargo = resolve_known_program("cargo")?.unwrap_or_else(|| PathBuf::from("cargo"));
    let mut command = Command::new(cargo);
    command.current_dir(cwd).args(["build", "--message-format=json"]).args(cargo_args)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if release && !cargo_args.iter().any(|arg| arg == "--release") { command.arg("--release"); }
    unsafe { command.pre_exec(|| { if libc::setsid() == -1 { return Err(std::io::Error::last_os_error()); } Ok(()) }); }
    let mut child = crate::process_supervisor::spawn(&mut command).map_err(|e| format!("Could not run cargo build: {e}"))?;
    let pgid = child.id() as i32;
    let cancelled = Arc::new(AtomicBool::new(false));
    app.state::<DebugBuildManager>().0.lock().map_err(|e| e.to_string())?
        .insert(label.into(), BuildJob { pgid, cancelled: cancelled.clone() });
    let stderr = child.stderr.take().ok_or("Cargo error output unavailable")?;
    let stdout = child.stdout.take().ok_or("Cargo build output unavailable")?;
    let app_errors = app.clone();
    let label_errors = label.to_string();
    let stderr_thread = thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            emit(&app_errors, &label_errors, json!({"status":"output", "text":line}));
        }
    });
    let mut executables = Vec::new();
    let mut last_error = String::new();
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else { continue; };
        if value["reason"] == "compiler-message" && value["message"]["level"] == "error" {
            if let Some(rendered) = value["message"]["rendered"].as_str() {
                last_error = rendered.chars().take(6_000).collect();
                emit(app, label, json!({"status":"output", "text":last_error}));
            }
        }
        executables.extend(cargo_executable(&value));
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = stderr_thread.join();
    if let Ok(mut builds) = app.state::<DebugBuildManager>().0.lock() { builds.remove(label); }
    if cancelled.load(Ordering::Acquire) { return Err("Debug build cancelled".into()); }
    if !status.success() {
        return Err(format!("Cargo debug build failed ({}). {}", status, last_error));
    }
    match executables.len() {
        1 => Ok(executables.remove(0)),
        0 => Err("Cargo build produced no executable. Select a runnable Rust project.".into()),
        _ => Err("Cargo build produced several executables. Select one bin target in the project configuration.".into()),
    }
}

fn single_project_file(cwd: &Path, extension: &str) -> Result<PathBuf, String> {
    let mut matches = std::fs::read_dir(cwd).map_err(|e| e.to_string())?.flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && path.extension().and_then(|value| value.to_str()) == Some(extension))
        .collect::<Vec<_>>();
    matches.sort();
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => Err(format!("No .{extension} project was found in {}", cwd.display())),
        _ => Err(format!("Several .{extension} projects were found in {}. Set the configuration working directory to one project.", cwd.display())),
    }
}

fn dotnet_target_path(lines: &[String], cwd: &Path) -> Option<PathBuf> {
    let joined = lines.join("\n");
    if let Ok(value) = serde_json::from_str::<Value>(&joined) {
        if let Some(path) = value.pointer("/Properties/TargetPath").and_then(Value::as_str) {
            let candidate = PathBuf::from(path);
            return Some(if candidate.is_absolute() { candidate } else { cwd.join(candidate) });
        }
    }
    lines.iter().rev().map(|line| line.trim()).filter_map(|line| {
        let path = line.rsplit_once(" -> ").map(|(_, path)| path.trim()).unwrap_or(line);
        (path.ends_with(".dll") || path.ends_with(".exe")).then_some(path)
    }).next().map(|path| {
        let candidate = PathBuf::from(path);
        if candidate.is_absolute() { candidate } else { cwd.join(candidate) }
    })
}

fn dotnet_debug_build_args(project: &Path, profile: &str, command_args: &[String]) -> Vec<String> {
    let profile = if profile.is_empty() { "Debug" } else { profile };
    let mut build_args = vec!["build".into(), project.to_string_lossy().into_owned(), "--configuration".into(), profile.into(), "--nologo".into()];
    let mut skip = false;
    for (index, arg) in command_args.iter().enumerate() {
        if index == 0 && matches!(arg.as_str(), "build" | "run") { continue; }
        if skip { skip = false; continue; }
        if matches!(arg.as_str(), "--configuration" | "-c" | "--project" | "--launch-profile") {
            skip = true;
            continue;
        }
        if arg.starts_with("--configuration=") || arg.starts_with("--project=")
            || arg.starts_with("--launch-profile=") || matches!(arg.as_str(), "--no-launch-profile" | "--no-build") {
            continue;
        }
        if Path::new(arg).extension().and_then(|value| value.to_str())
            .is_some_and(|extension| matches!(extension, "csproj" | "sln" | "slnx")) {
            continue;
        }
        build_args.push(arg.clone());
    }
    build_args
}

fn executable_from_dotnet(app: &AppHandle, label: &str, cwd: &Path, profile: &str, command_args: &[String]) -> Result<PathBuf, String> {
    let project = single_project_file(cwd, "csproj")?;
    let profile = if profile.is_empty() { "Debug" } else { profile };
    let build_args = dotnet_debug_build_args(&project, profile, command_args);
    let build_lines = run_build_command(app, label, cwd, "dotnet", &build_args, ".NET debug build")?;
    if let Some(target) = dotnet_target_path(&build_lines, cwd).filter(|path| path.is_file()) {
        return Ok(target);
    }
    let query_args = vec!["msbuild".into(), project.to_string_lossy().into_owned(),
        "-getProperty:TargetPath".into(), format!("-property:Configuration={profile}"), "-nologo".into()];
    let lines = run_build_command(app, label, cwd, "dotnet", &query_args, ".NET target discovery")?;
    let target = dotnet_target_path(&lines, cwd).ok_or("The .NET build did not report its TargetPath")?;
    if !target.is_file() { return Err(format!("The .NET debug target does not exist: {}", target.display())); }
    Ok(target)
}

fn cmake_value(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|arg| arg == flag).and_then(|index| args.get(index + 1)).cloned()
        .or_else(|| args.iter().find_map(|arg| arg.strip_prefix(&format!("{flag}=")).map(String::from)))
}

fn cmake_targets(cwd: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(cwd.join("CMakeLists.txt")) else { return vec![]; };
    let lower = text.to_ascii_lowercase();
    let mut targets = Vec::new();
    let mut cursor = 0;
    while let Some(relative) = lower[cursor..].find("add_executable") {
        let start = cursor + relative + "add_executable".len();
        let Some(open) = text[start..].find('(').map(|value| start + value + 1) else { break; };
        let Some(close) = text[open..].find(')').map(|value| open + value) else { break; };
        if let Some(target) = text[open..close].split_whitespace().next() {
            let target = target.trim_matches(['\'', '"']);
            if !target.is_empty() && !targets.iter().any(|value| value == target) { targets.push(target.into()); }
        }
        cursor = close + 1;
    }
    targets
}

fn find_native_executable(folder: &Path, target: &str, depth: usize) -> Option<PathBuf> {
    if depth > 5 { return None; }
    let entries = std::fs::read_dir(folder).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_native_executable(&path, target, depth + 1) { return Some(found); }
        } else if path.file_name().and_then(|name| name.to_str()) == Some(target)
            && path.metadata().ok().is_some_and(|metadata| metadata.permissions().mode() & 0o111 != 0) {
            return Some(path);
        }
    }
    None
}

fn executable_from_cmake(app: &AppHandle, label: &str, cwd: &Path, profile: &str, command_args: &[String]) -> Result<PathBuf, String> {
    if !cwd.join("CMakeLists.txt").is_file() { return Err(format!("No CMakeLists.txt was found in {}", cwd.display())); }
    let build_dir = cmake_value(command_args, "--build").unwrap_or_else(|| "build".into());
    let target = cmake_value(command_args, "--target").or_else(|| {
        let targets = cmake_targets(cwd);
        (targets.len() == 1).then(|| targets[0].clone())
    }).ok_or("CMake debugging needs exactly one add_executable target or an explicit --target")?;
    let build_type = super::build_order::cmake_build_type(cwd, profile, command_args);
    let profile = build_type.as_str();
    let configure_args = vec!["-S".into(), ".".into(), "-B".into(), build_dir.clone(), format!("-DCMAKE_BUILD_TYPE={profile}")];
    run_build_command(app, label, cwd, "cmake", &configure_args, "CMake configure")?;
    let mut build_args = if command_args.first().map(String::as_str) == Some("--build") {
        command_args.to_vec()
    } else {
        vec!["--build".into(), build_dir.clone()]
    };
    if cmake_value(&build_args, "--target").is_none() {
        build_args.extend(["--target".into(), target.clone()]);
    }
    if cmake_value(&build_args, "--config").is_none() {
        build_args.extend(["--config".into(), profile.into()]);
    }
    run_build_command(app, label, cwd, "cmake", &build_args, "CMake debug build")?;
    let folder = { let path = PathBuf::from(&build_dir); if path.is_absolute() { path } else { cwd.join(path) } };
    [folder.join(profile).join(&target), folder.join(&target)].into_iter()
        .find(|path| path.is_file() && path.metadata().ok().is_some_and(|metadata| metadata.permissions().mode() & 0o111 != 0))
        .or_else(|| find_native_executable(&folder, &target, 0))
        .ok_or_else(|| format!("CMake built target {target}, but its executable was not found under {}", folder.display()))
}

fn adapter_path(language: &str) -> Result<PathBuf, String> {
    // Linked-window snapshots call this check while the registry is locked.
    // A toolchain rescan would run version commands and stall the toolbar.
    let (role, noun) = if language == "typescript" { ("runtime", "Node.js") } else { ("debugger", "debugger") };
    if let Ok(tools) = get_toolchain(language.into()) {
        if let Some(path) = tools.defaults.get(role) {
            if Path::new(path).is_file() { return Ok(PathBuf::from(path)); }
            return Err(format!("Selected {noun} is missing: {path}. Rescan the {} tools in File → Preferences → Toolchain.", super::toolchain::language_name(language)));
        }
        if let Some(tool) = tools.tools.iter().find(|tool| tool.role == role && Path::new(&tool.path).is_file()) {
            return Ok(PathBuf::from(&tool.path));
        }
    }
    // Craidd's own adapter for TypeScript runs on the Node that runs the program.
    if language == "typescript" { return super::toolchain::find_executable("node").ok_or_else(|| MISSING_NODE.into()); }
    if let Some(path) = super::toolchain::find_debugger(language) { return Ok(path); }
    let expected = if language == "csharp" { "netcoredbg" } else { "lldb-dap" };
    Err(missing_adapter(expected))
}

const MISSING_NODE: &str = "Node.js was not found. Debugging TypeScript and JavaScript needs Node 22.2 or later. Install it, then rescan, or choose its path in File → Preferences → Toolchain.";

/// Craidd's debug adapter for Node programs, run by the user's own Node.
const NODE_ADAPTER: &str = include_str!("node_debug_adapter.mjs");
/// Passes the adapter without a file on disk or a page of code in process lists.
const NODE_ADAPTER_VARIABLE: &str = "CRAIDD_NODE_DEBUG_ADAPTER";
const SHARED_ADAPTER_VARIABLE: &str = "CRAIDD_NODE_DEBUG_SHARED";
const NODE_ADAPTER_START: &str = "const at = (name) => { const code = process.env[name]; delete process.env[name]; return code; }, url = (code) => 'data:text/javascript,' + encodeURIComponent(code); \
    const shared = url(at('CRAIDD_NODE_DEBUG_SHARED')); await import(url(at('CRAIDD_NODE_DEBUG_ADAPTER').replace('./debug_adapter_shared.mjs', () => shared)));";
/// Stands in front of lldb-dap for a Tauri app, and adds the app's windows to the Rust session.
const TAURI_ADAPTER: &str = include_str!("tauri_debug_adapter.mjs");
const SHARED_ADAPTER: &str = include_str!("debug_adapter_shared.mjs");
/// Set to 0 in Craidd's or the build profile's environment to debug Rust alone, with no inspector port.
const WINDOW_SWITCH: &str = "CRAIDD_DEBUG_WINDOW";
/// WebKit's garbage collector runs in a Tauri app's own process and sends its threads a signal to
/// hold them still. That is SIGUSR1 unless this names another, and LLDB stops on SIGUSR1.
const COLLECTOR_SIGNAL: &str = "JSC_SIGNAL_FOR_GC";

/// Give the collector a real-time signal, which LLDB passes on without stopping. SIGUSR1 is left to
/// the program, and still stops it. The last but one, since programs count from either end.
fn separate_collector_signal(language: &str, cwd: &Path, env: &mut BTreeMap<String, String>) {
    if language != "rust" || std::env::var_os(COLLECTOR_SIGNAL).is_some() || !super::tauri_dev::is_tauri_backend(cwd) { return; }
    env.entry(COLLECTOR_SIGNAL.into()).or_insert_with(|| (libc::SIGRTMAX() - 1).to_string());
}

/// WebKit obeys that setting, but another part of it takes every `JSC_` variable for an option and
/// prints an error. The line would look like a fault in the user's program.
fn without_collector_complaint(text: &str) -> Option<String> {
    let complaint = |line: &str| line.trim_end().strip_prefix("ERROR: invalid option: ")
        .and_then(|option| option.strip_prefix(COLLECTOR_SIGNAL)).is_some_and(|rest| rest.starts_with('='));
    if !text.contains(COLLECTOR_SIGNAL) { return Some(text.into()); }
    let kept: String = text.split_inclusive('\n').filter(|line| !complaint(line)).collect();
    (!kept.is_empty()).then_some(kept)
}

/// LLDB 18, as in Ubuntu 24.04 and Mint 22, silently ignores an object here. Newer ones take both forms.
fn lldb_environment(env: &BTreeMap<String, String>) -> Vec<String> {
    env.iter().map(|(name, value)| format!("{name}={value}")).collect()
}

fn window_switched_off(env: &BTreeMap<String, String>) -> bool {
    env.get(WINDOW_SWITCH).cloned().or_else(|| std::env::var(WINDOW_SWITCH).ok()).is_some_and(|value| value == "0")
}
/// The Tauri adapter numbers windows from here, above every Linux thread.
const WINDOW_THREADS: i64 = 1 << 50;

/// `--inspect-wait`, which holds a program until its breakpoints are set, came with Node 22.2.
fn usable_node(version: &str) -> Result<(), String> {
    let mut parts = version.trim().strip_prefix('v').unwrap_or("").split('.').map_while(|part| part.parse::<u32>().ok());
    match (parts.next(), parts.next()) {
        (Some(major), Some(minor)) if (major, minor) >= (22, 2) => Ok(()),
        (Some(_), Some(_)) => Err(format!("Node {} is too old to debug with. Debugging TypeScript and JavaScript needs Node 22.2 or later, and 22.18 or later to run .ts files directly. Install a newer Node, or choose one in File → Preferences → Toolchain.", version.trim().trim_start_matches('v'))),
        _ => Err(format!("The program chosen as Node.js does not look like Node ({}). Change it in File → Preferences → Toolchain.", version.trim())),
    }
}

fn node_command(node: &Path, adapter: &str) -> Command {
    let mut command = Command::new(node);
    // The user's NODE_OPTIONS are for the program, which gets them with its launch request.
    command.args(["--input-type=module", "-e", NODE_ADAPTER_START]).env(NODE_ADAPTER_VARIABLE, adapter)
        .env(SHARED_ADAPTER_VARIABLE, SHARED_ADAPTER).env_remove("NODE_OPTIONS");
    command
}

/// Debugged through LLDB, whose start and running state need watching from outside.
fn uses_lldb(language: &str) -> bool { matches!(language, "rust" | "cpp") }

/// Rescanning cannot find a debugger outside PATH, so this also names the
/// setting that can.
fn missing_adapter(expected: &str) -> String {
    format!("{expected} was not found. Install the debugger, then rescan, or choose its path in File → Preferences → Toolchain.")
}

fn breakpoint_lines(points: &[Breakpoint]) -> BTreeMap<String, Vec<u32>> {
    let mut by_file: BTreeMap<String, Vec<u32>> = BTreeMap::new();
    for point in points { by_file.entry(point.file.clone()).or_default().push(point.line); }
    for lines in by_file.values_mut() { lines.sort_unstable(); lines.dedup(); }
    by_file
}

fn dap_line_breakpoint(file: &str, line: u32, points: &[Breakpoint], blues: &[super::ldi::ManagedBlueBreakpoint]) -> Value {
    // One DAP location cannot represent independently conditioned red and blue
    // stops. Blue owns that location during Gold; red owns it in White Debug.
    let condition = if let Some(blue) = blues.iter().find(|blue| blue.file == file && blue.line == line) {
        blue.condition.as_deref()
    } else {
        points.iter().find(|point| point.file == file && point.line == line).and_then(|point| point.condition.as_deref())
    };
    if let Some(condition) = condition { json!({"line":line,"condition":condition}) }
    else { json!({"line":line}) }
}

/// The DAP `setBreakpoints` arguments one debugger needs: its private LDI
/// entries, the solution reds it activates, and its Blue sites. Files that
/// previously had markers are cleared explicitly. Pure, so the per-session
/// activation that isolates linked instances is testable against real adapters.
fn breakpoint_requests(private: &[Breakpoint], points: &[Breakpoint], instances: &[String],
    blues: &[super::ldi::ManagedBlueBreakpoint], previous: &HashSet<String>) -> Vec<(String, Value)> {
    // Private LDI entry stops survive edits to ordinary red breakpoints but
    // are never persisted. At the same line, the private unconditional entry
    // wins over a newly-added conditional red marker.
    // DAP carries one condition per line, taken from the first definition
    // there: private entries, then this session's own, then All instances.
    let mut effective = private.to_vec();
    let (shared, own): (Vec<_>, Vec<_>) = super::breakpoints::active_points(points, instances).into_iter()
        .partition(|point| point.scope == super::breakpoints::ALL_INSTANCES);
    effective.extend(own);
    effective.extend(shared);
    let mut by_file = breakpoint_lines(&effective);
    for blue in blues {
        let lines = by_file.entry(blue.file.clone()).or_default();
        if !lines.contains(&blue.line) { lines.push(blue.line); lines.sort_unstable(); }
    }
    for previous in previous { by_file.entry(previous.clone()).or_default(); }
    by_file.iter().map(|(file, lines)| (file.clone(), json!({"source":{"path":file},
        "breakpoints":lines.iter().map(|line| dap_line_breakpoint(file, *line, &effective, blues)).collect::<Vec<_>>() })))
        .collect()
}

fn send_breakpoints_locked(session: &Session, points: &[Breakpoint], files: &mut HashSet<String>) -> Result<(), String> {
    let private = session.private_breakpoints.lock().map_err(|error|error.to_string())?.clone();
    let blues = session.blue.lock().map_err(|error| error.to_string())?.clone();
    let requests = breakpoint_requests(&private, points, &session.instances, &blues, files);
    for (_, arguments) in &requests { request(session, "setBreakpoints", arguments.clone())?; }
    *files = requests.into_iter().map(|(file, _)| file).collect();
    Ok(())
}

fn send_breakpoints(session: &Session, points: &[Breakpoint]) -> Result<(), String> {
    let mut files = session.breakpoint_files.lock().map_err(|e| e.to_string())?;
    send_breakpoints_locked(session, points, &mut files)
}

fn initialize_breakpoints(session: &Session, fallback: &[Breakpoint]) -> Result<(), String> {
    // Serialize the first DAP update with changes made while Cargo was building.
    let mut files = session.breakpoint_files.lock().map_err(|e| e.to_string())?;
    let points = super::breakpoints::load_breakpoints(session.solution_path.clone())
        .unwrap_or_else(|_| fallback.to_vec());
    session.breakpoints_ready.store(true, Ordering::Release);
    send_breakpoints_locked(session, &points, &mut files)
}

/// Detach a closing LDI partner without terminating the managed debugger.
/// An explicit red marker at the same location remains a normal breakpoint.
pub(crate) fn disable_ldi_blue(app: &AppHandle, label: &str, locations: &[(String, u32)]) -> Result<(), String> {
    let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
        .get(label).cloned().ok_or("Managed debugger is no longer active")?;
    let mut blues = session.blue.lock().map_err(|error| error.to_string())?;
    let previous = blues.clone();
    blues.retain(|blue| !locations.iter().any(|(file, line)| file == &blue.file && *line == blue.line));
    drop(blues);
    if session.breakpoints_ready.load(Ordering::Acquire) {
        let result = super::breakpoints::load_breakpoints(session.solution_path.clone())
            .and_then(|points| send_breakpoints(&session, &points));
        if let Err(error) = result {
            if let Ok(mut blues) = session.blue.lock() { *blues = previous; }
            return Err(error);
        }
    }
    Ok(())
}

/// Rearm a prepared managed call site or change its Blue condition without
/// rebuilding the native driver. A genuinely new call site needs Gold Restart.
pub(crate) fn arm_ldi_blue(app: &AppHandle, label: &str, file: &str, line: u32,
    condition: Option<String>) -> Result<(), String> {
    let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
        .get(label).cloned().ok_or("Managed debugger is no longer active")?;
    let mut blues = session.blue.lock().map_err(|error| error.to_string())?;
    let previous = blues.clone();
    if let Some(blue) = blues.iter_mut().find(|blue| blue.file == file && blue.line == line) {
        blue.condition = condition;
    } else {
        blues.push(super::ldi::ManagedBlueBreakpoint { file: file.into(), line, condition });
    }
    drop(blues);
    if session.breakpoints_ready.load(Ordering::Acquire) {
        let result = super::breakpoints::load_breakpoints(session.solution_path.clone())
            .and_then(|points| send_breakpoints(&session, &points));
        if let Err(error) = result {
            if let Ok(mut blues) = session.blue.lock() { *blues = previous; }
            return Err(error);
        }
    }
    Ok(())
}

#[derive(Default)]
struct DapStartup {
    configuration_sent: bool,
    configuration_succeeded: bool,
    launch_succeeded: bool,
    running_announced: bool,
}

impl DapStartup {
    fn on_initialized(&mut self) -> bool {
        if self.configuration_sent { return false; }
        self.configuration_sent = true;
        true
    }

    fn on_launch_response(&mut self) -> bool {
        self.launch_succeeded = true;
        self.ready_to_announce()
    }

    fn on_configuration_response(&mut self) -> bool {
        self.configuration_succeeded = true;
        self.ready_to_announce()
    }

    fn ready_to_announce(&mut self) -> bool {
        if !self.configuration_succeeded || !self.launch_succeeded || self.running_announced {
            return false;
        }
        self.running_announced = true;
        true
    }
}

static ADAPTER_AVAILABLE: OnceLock<Mutex<HashMap<String, (Instant, bool)>>> = OnceLock::new();

/// After a tool was chosen or looked for again. Not to be called with the preferences locked: the
/// check below reads them while it holds this.
pub(crate) fn forget_adapter_availability(language: &str) {
    if let Some(mut known) = ADAPTER_AVAILABLE.get().and_then(|cache| cache.lock().ok()) { known.remove(language); }
}

pub fn adapter_available_for_language(language: &str) -> bool {
    let cache = ADAPTER_AVAILABLE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut value) = cache.lock() {
        if let Some((checked, available)) = value.get(language) {
            if checked.elapsed() < Duration::from_secs(5) { return *available; }
        }
        let available = adapter_path(language).is_ok();
        value.insert(language.into(), (Instant::now(), available));
        available
    } else { adapter_path(language).is_ok() }
}

pub fn normalize_debug_method(method: &str) -> Option<&'static str> {
    let name = Path::new(method).file_name().and_then(|value| value.to_str()).unwrap_or(method);
    match name {
        "cargo" => Some("cargo"),
        "dotnet" => Some("dotnet"),
        "cmake" => Some("cmake"),
        "node" => Some("node"),
        _ => None,
    }
}

pub fn adapter_available_for_method(method: &str) -> bool {
    adapter_available_for_language(match normalize_debug_method(method) {
        Some("cargo") => "rust",
        Some("dotnet") => "csharp",
        Some("cmake") => "cpp",
        Some("node") => "typescript",
        _ => return false,
    })
}

/// Why a debugger refused. LLDB explains itself in the body and leaves the short message out.
fn refusal(message: &Value) -> &str {
    message["body"]["error"]["format"].as_str().filter(|text| !text.trim().is_empty())
        .or_else(|| message["message"].as_str()).unwrap_or("request failed")
}

/// The program that already traces this one, with its name.
fn tracer_of(pid: i32) -> Option<(i32, String)> {
    let tracer = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?.lines()
        .find_map(|line| line.strip_prefix("TracerPid:")?.trim().parse::<i32>().ok()).filter(|tracer| *tracer > 0)?;
    Some((tracer, std::fs::read_to_string(format!("/proc/{tracer}/comm")).unwrap_or_default().trim().to_string()))
}

/// The likely cause of a refused attach, from what the system says. `scope` is Yama's
/// `ptrace_scope`, absent where the kernel has none. None when nothing there explains it.
fn attach_obstacle(tracer: Option<&(i32, String)>, scope: Option<&str>, root: bool) -> Option<String> {
    if let Some((pid, name)) = tracer {
        return Some(format!("Another debugger is already attached to this program: {name} (PID {pid}). A program can have only one."));
    }
    let rule = match scope?.trim() {
        "1" if !root => "which lets a debugger attach only to programs that it started, unless the program allows it. An administrator can set it to 0, which lets your programs read and control each other",
        "2" if !root => "which lets only an administrator attach a debugger",
        "3" => "which forbids attaching to any program. It cannot be changed until the computer restarts",
        _ => return None,
    };
    Some(format!("The likely cause is this computer's kernel.yama.ptrace_scope setting. It is {}, {rule}.", scope?.trim()))
}

/// DotRush's Mono adapter attached to a verified Unity Editor endpoint.
pub(crate) struct UnityManagedAttach { port: u16, project: PathBuf, dotnet: PathBuf, adapter: PathBuf }

/// `dotnet` and DotRush's `monodbg.dll`, from Preferences or installed extensions.
/// Read-only: unlike `resolve_tool`, availability checks never trigger a rescan.
fn unity_mono_adapter() -> Result<(PathBuf, PathBuf), String> {
    let tools = get_toolchain("csharp".into())?;
    let chosen = |role: &str| -> Result<Option<PathBuf>, String> {
        match tools.defaults.get(role) {
            Some(path) if Path::new(path).is_file() => Ok(Some(PathBuf::from(path))),
            Some(path) => Err(format!("Selected C# {} is missing: {path}. Change it in Preferences → Toolchain.", role.replace('_', " "))),
            None => Ok(tools.tools.iter().find(|tool| tool.role == role && Path::new(&tool.path).is_file()).map(|tool| PathBuf::from(&tool.path))),
        }
    };
    let adapter = match chosen("unity_debugger")? {
        Some(path) => path,
        None => std::env::var_os("HOME")
            .and_then(|home| super::toolchain::dotrush_mono_debuggers(Path::new(&home)).into_iter().next())
            .map(|tool| PathBuf::from(tool.path))
            .ok_or("DotRush's Unity debugger (monodbg.dll) was not found. Install the DotRush extension, or choose its monodbg.dll in Preferences → Toolchain → C#.")?,
    };
    let dotnet = chosen("sdk")?.or_else(|| super::toolchain::find_executable("dotnet"))
        .ok_or("dotnet was not found. DotRush's Unity debugger needs the .NET 10 (or later) runtime.")?;
    Ok((dotnet, adapter))
}

pub fn unity_mono_adapter_available() -> bool { unity_mono_adapter().is_ok() }

fn unity_attach_arguments(unity: &UnityManagedAttach) -> Value {
    // DotRush 2026.10 reads processId as the agent's TCP port, never a PID.
    json!({"processId": unity.port, "cwd": unity.project})
}

#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
pub struct AttachRequest {
    pub target: super::processes::ProcessIdentity,
    pub adapter: String,
    #[serde(default)] pub solution_path: String,
    #[serde(default)] pub breakpoints: Vec<Breakpoint>,
}

#[tauri::command]
pub async fn attach_to_process(window: WebviewWindow, app: AppHandle, request_spec: AttachRequest) -> Result<(),String> {
    let label=window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move|| {
        let _capture_pair=if request_spec.adapter=="lldb" {Some(super::perf::PAIR.lock().map_err(|e|e.to_string())?)}else{None};
        let info=super::processes::info(request_spec.target.pid)?;
        if info.identity != request_spec.target { return Err("Attach target changed; refresh the process list".into()); }
        if info.uid != unsafe {libc::geteuid()} { return Err("Only processes owned by the current user can be attached".into()); }
        let language=match request_spec.adapter.as_str() {"lldb"=>"cpp","coreclr"|"unity-mono"=>"csharp",_=>return Err("Unsupported attach adapter".into())};
        if request_spec.adapter=="lldb" { super::perf::refuses_debugger(&app,&request_spec.target)?; }
        if request_spec.adapter=="coreclr" && info.adapter_hint != "netcoredbg · CoreCLR" {
            return Err("netcoredbg attach requires CoreCLR. Unity/Mono/IL2CPP needs a separately qualified adapter.".into());
        }
        if has_debug_session(&app,&label) {return Err("End the existing debugger session before attaching".into());}
        let executable=super::processes::executable(&request_spec.target)?;
        let unity = if request_spec.adapter == "unity-mono" {
            let endpoint = super::processes::unity_editor_endpoint(&request_spec.target)?;
            let (dotnet, adapter) = unity_mono_adapter()?;
            Some(UnityManagedAttach { port: endpoint.port, project: PathBuf::from(endpoint.project), dotnet, adapter })
        } else { None };
        let cwd=PathBuf::from(&info.cwd);
        let cwd=if let Some(unity)=&unity { unity.project.clone() } else if cwd.is_dir(){cwd}else{std::env::current_dir().map_err(|e|e.to_string())?};
        start_prepared(app,label,language,cwd,request_spec.solution_path,executable,vec![],BTreeMap::new(),
            request_spec.breakpoints,None,None,None,Some(request_spec.target),unity)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn start_debug(window: WebviewWindow, app: AppHandle, request_spec: DebugRequest) -> Result<(), String> {
    start_debug_for_label(app, window.label().to_string(), request_spec).await
}

pub async fn start_debug_for_label(app: AppHandle, label: String, request_spec: DebugRequest) -> Result<(), String> {
    super::native_debug::check_window_launch(&app, &label)?;
    super::ldi::check_launch(&app, &label, request_spec.ldi_token)?;
    if app.state::<DebugManager>().0.lock().map_err(|e| e.to_string())?.contains_key(&label) {
        return Err("This IDE window already has a debug session".into());
    }
    if app.state::<DebugBuildManager>().0.lock().map_err(|e| e.to_string())?.contains_key(&label) {
        return Err("This IDE window is already building a debug session".into());
    }
    let DebugRequest { cwd: request_cwd, solution_path, method, profile, command_args, env, order, breakpoints, program, ldi_token } = request_spec;
    let solution_path = PathBuf::from(solution_path).canonicalize().map_err(|e| e.to_string())?
        .to_string_lossy().into_owned();
    let cwd = PathBuf::from(&request_cwd).canonicalize().map_err(|e| e.to_string())?;
    if !cwd.is_dir() { return Err("Debug working directory is missing".into()); }
    let language = match method.as_str() {
        "cargo" => "rust",
        "dotnet" => "csharp",
        "cmake" => "cpp",
        "node" => "typescript",
        _ => return Err(format!("Debugging is not supported for the {method} method")),
    };
    // A configuration that names one particular Node is debugged with that one.
    let named_node = program.filter(|program| method == "node" && program.contains('/')).map(|program| cwd.join(program));
    match &named_node {
        Some(node) if !node.is_file() => return Err(format!("The configuration's command names {}, which is not there.", node.display())),
        Some(_) => {}
        None => { adapter_path(language)?; }
    }
    if language == "cpp" { super::native_debug::check_cmake_build(&app, &cwd)?; }
    let native_snapshot = if language == "rust" { Some(super::native_debug::prepare_queries(&app, &label)?) } else { None };
    let (build_args, args) = split_debug_args(&method, command_args);
    emit(&app, &label, json!({"status":"building"}));
    let prepared = if let Some(request) = order {
        let app_output = app.clone();
        let label_output = label.clone();
        match super::build_order::prepare(app.clone(), label.clone(), request, move |text|
            emit(&app_output, &label_output, json!({"status":"output", "text":text}))).await {
            Ok(artifact) => artifact,
            Err(error) => {
                emit(&app, &label, json!({"status":if error == "Build order cancelled" { "terminated" } else { "error" }, "text":error}));
                return Err(error);
            }
        }
    } else { None };
    let executable = tauri::async_runtime::spawn_blocking({
        let cwd = cwd.clone();
        let app = app.clone();
        let label = label.clone();
        let method = method.clone();
        let profile = profile.clone();
        move || match method.as_str() {
            "cargo" => return executable_from_cargo(&app, &label, &cwd, profile.eq_ignore_ascii_case("release"), &build_args)
                .map(|built| (built.path, built.for_debugging)),
            "dotnet" => prepared.map(Ok).unwrap_or_else(|| executable_from_dotnet(&app, &label, &cwd, &profile, &build_args)),
            "cmake" => executable_from_cmake(&app, &label, &cwd, &profile, &build_args),
            "node" => named_node.map_or_else(|| adapter_path("typescript"), Ok).and_then(|node| { usable_node(&super::toolchain::version_line(&node)?)?; Ok(node) }),
            _ => unreachable!(),
        }.map(|path| (path, true))
    }).await.map_err(|e| e.to_string())?;
    let (executable, for_debugging) = match executable {
        Ok(built) => built,
        Err(error) => {
            let status = if error == "Debug build cancelled" { "terminated" } else { "error" };
            emit(&app, &label, json!({"status":status, "text":error}));
            return Err(error);
        }
    };
    let dev_lease = if method == "cargo" {
        emit(&app, &label, json!({"status":"output", "text":"Checking Tauri frontend prerequisite…"}));
        let cancelled = Arc::new(AtomicBool::new(false));
        app.state::<DebugBuildManager>().0.lock().map_err(|error| error.to_string())?
            .insert(label.clone(), BuildJob { pgid: 0, cancelled: cancelled.clone() });
        let frontend = super::tauri_dev::prepare_debug(app.clone(), cwd.clone(), env.clone(), cancelled.clone(), label.clone()).await;
        if let Ok(mut builds) = app.state::<DebugBuildManager>().0.lock() { builds.remove(&label); }
        if cancelled.load(Ordering::Acquire) {
            drop(frontend);
            emit(&app, &label, json!({"status":"terminated", "text":"Debug build cancelled"}));
            return Err("Debug build cancelled".into());
        }
        match frontend {
            Ok(mut lease) => {
                // The inspector's port is for debug builds only.
                if let Some(lease) = lease.as_mut().filter(|_| !for_debugging) {
                    if lease.window.take().is_some() && !window_switched_off(&env) {
                        emit(&app, &label, json!({"status":"output", "text":"Debugging Rust only, not the window's TypeScript: Cargo built this without debug assertions, like a release build, and the window's port is for debug builds only."}));
                    }
                }
                lease
            }
            Err(error) => {
                emit(&app, &label, json!({"status":"error", "text":error}));
                return Err(error);
            }
        }
    } else { None };
    launch_prepared(app, label, language, cwd, solution_path, executable, args, env, breakpoints, dev_lease, ldi_token, native_snapshot)
}

/// Both normal debugging and the LDI library driver use the same DAP lifecycle.
pub(crate) fn launch_prepared(
    app: AppHandle, label: String, language: &'static str, cwd: PathBuf,
    solution_path: String, executable: PathBuf, args: Vec<String>, env: BTreeMap<String, String>,
    breakpoints: Vec<Breakpoint>, dev_lease: Option<super::tauri_dev::DevLease>,
    ldi_token: Option<u64>,
    native_snapshot: Option<Vec<super::native_debug::Binding>>,
) -> Result<(), String> {
    start_prepared(app,label,language,cwd,solution_path,executable,args,env,breakpoints,dev_lease,ldi_token,native_snapshot,None,None)
}

fn start_prepared(
    app: AppHandle, label: String, language: &'static str, cwd: PathBuf,
    solution_path: String, executable: PathBuf, args: Vec<String>, mut env: BTreeMap<String,String>,
    breakpoints: Vec<Breakpoint>, dev_lease: Option<super::tauri_dev::DevLease>, ldi_token: Option<u64>,
    native_snapshot: Option<Vec<super::native_debug::Binding>>, attached: Option<super::processes::ProcessIdentity>,
    unity: Option<UnityManagedAttach>,
) -> Result<(), String> {
    if let Some(target)=&attached { super::processes::verify(target)?; }
    if attached.is_none() {
        separate_collector_signal(language, &cwd, &mut env);
        match super::profiling::ensure_bridge(&app) {
            Ok(path)=>{env.insert("CRAIDD_PROFILE_SOCKET".into(),path);},
            Err(error)=>emit(&app,&label,json!({"status":"output","text":format!("Gold source provider unavailable: {error}. Debugging can continue without it.")})),
        }
    }
    super::ldi::check_launch(&app, &label, ldi_token)?;
    super::native_debug::check_window_launch(&app, &label)?;
    if ldi_token.is_some() && language == "csharp" {
        super::ldi::validate_origin_program(&app, &label, &executable)?;
        super::ldi::configure_origin_launch_env(&app, &label, &executable, &mut env)?;
    }
    let adapter = match &unity {
        Some(unity) => unity.adapter.clone(),
        None if language == "typescript" => executable.clone(),
        None => adapter_path(language)?,
    };
    if language == "csharp" {
        emit(&app, &label, json!({"status":"output",
            "text":format!("C# debugger adapter: {}", adapter.display())}));
    }
    if let Some(unity) = &unity {
        emit(&app, &label, json!({"status":"output", "text":format!(
            "Unity Editor managed debugger: 127.0.0.1:{} via DotRush Mono ({}). Detach leaves Unity running.",
            unity.port, unity.dotnet.display())}));
    }
    let unity_launch = unity.as_ref().map(unity_attach_arguments);
    let native_bindings = if language == "rust" {
        super::native_debug::prepare(&app, &label, &solution_path, &cwd, native_snapshot.unwrap_or_default())?
    } else { vec![] };
    let live_native = !native_bindings.is_empty();
    let window = match dev_lease.as_ref().and_then(|lease| lease.window.clone()).filter(|_| language == "rust") {
        None => None,
        Some(_) if window_switched_off(&env) => None,
        Some(source) => {
            let node = if live_native { Err("a linked Native window is using this session".into()) }
                else { adapter_path("typescript").and_then(|node| { usable_node(&super::toolchain::version_line(&node)?)?; Ok(node) }) };
            match node {
                Ok(node) => Some((node, source)),
                Err(error) => {
                    emit(&app, &label, json!({"status":"output", "text":format!("Debugging Rust only, not the window's TypeScript: {error}")}));
                    None
                }
            }
        }
    };
    // A breakpoint scoped to one linked instance must never activate in a
    // sibling that merely shares the solution or source file. A Rust
    // live-native Native view is a view of this same LLDB session, so its
    // pairing partner's markers are this debugger's markers too.
    let mut instances = vec![super::linked_windows::instance_for_label(&app, &label).unwrap_or_else(|| label.clone())];
    for id in super::native_debug::partner_instances(&native_bindings) {
        if !instances.contains(&id) { instances.push(id); }
    }
    let adapter_name = adapter.file_name().and_then(|name| name.to_str()).unwrap_or("debug adapter").to_string();
    if app.state::<DebugManager>().0.lock().map_err(|e| e.to_string())?.contains_key(&label) {
        return Err("This IDE window already has a debug session".into());
    }
    let download_symbols = if uses_lldb(language) {
        let enabled = get_toolchain(language.into())?.download_debug_symbols;
        emit(&app, &label, json!({"status":"output", "text":if enabled {
            "LLDB symbols: local symbols enabled; remote downloads enabled (5-second request timeout)."
        } else { "LLDB symbols: local symbols enabled; remote downloads disabled. Opt in via Preferences → Toolchain." }}));
        enabled
    } else { false };
    emit(&app, &label, json!({"status":"starting", "text":if dev_lease.is_some() {
        "Frontend is responding; starting the Tauri executable under LLDB. This is not GUI readiness."
    } else if language == "typescript" { "Starting the program with Node…" } else { "Starting the executable under its debugger…" }}));
    let mut command = match &unity {
        Some(unity) => { let mut command = Command::new(&unity.dotnet); command.arg(&unity.adapter); command }
        None if language == "typescript" => node_command(&executable, NODE_ADAPTER),
        None if window.is_some() => {
            let (node, _) = window.as_ref().unwrap();
            let mut command = node_command(node, TAURI_ADAPTER);
            command.env("CRAIDD_LLDB_DAP", &adapter);
            if let Ok(options) = std::env::var("NODE_OPTIONS") { command.env("CRAIDD_NODE_OPTIONS", options); }
            command
        }
        None => Command::new(&adapter),
    };
    if language == "csharp" && unity.is_none() { command.arg("--interpreter=vscode"); }
    command.current_dir(&cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    unsafe { command.pre_exec(|| { if libc::setsid() == -1 { return Err(std::io::Error::last_os_error()); } Ok(()) }); }
    let foreign=attached.is_some();
    // An attached process must never be recorded as an owned descendant. Its
    // adapter is launched directly and only killed after confirmed disconnect.
    let mut child = if foreign { command.spawn() } else { crate::process_supervisor::spawn(&mut command) }
        .map_err(|e| format!("Could not start {adapter_name}: {e}"))?;
    let pgid = child.id() as i32;
    let birth = crate::process_supervisor::process_birth(pgid).ok_or("Debugger process identity unavailable")?;
    let input = child.stdin.take().ok_or("Debugger input unavailable")?;
    let transport_app = app.clone();
    let transport_label = label.clone();
    let transport_quiet = Arc::new(AtomicBool::new(false));
    let quiet_reader = transport_quiet.clone();
    let writer = super::debug_transport::DapWriter::spawn(input, move |error| {
        if quiet_reader.load(Ordering::Acquire) { return; }
        eprintln!("[craidd-debug] {transport_label}: {error}");
        if !foreign {
            if let Some(cancel) = crate::process_supervisor::capture_cancel_tree(pgid, birth) { cancel(); }
        }
        emit(&transport_app, &transport_label, json!({"status":"output", "text":error}));
    });
    let session = Arc::new(Session {
        attached: attached.clone(), disconnect_ack: AtomicBool::new(false),profile_id:Mutex::new(None),
        disconnect_requested: AtomicBool::new(false), configuration_done_supported: AtomicBool::new(true),
        unity_port: unity.as_ref().map(|unity| unity.port),
        writer,
        next_seq: AtomicU64::new(1), thread_id: AtomicI64::new(0),
        ldi_token,
        // A Rust/native pairing still uses this one LLDB process. Keep its
        // thread book available in the owning Rust window.
        multi_thread: !live_native || language == "rust",
        native_single_step: AtomicBool::new(false),
        native_step_request: Mutex::new(None),
        exclusive_next_mode: AtomicU8::new(0),
        exclusive_step_in_flight: AtomicBool::new(false),
        threads: Mutex::new(ThreadBook::default()),
        inspection_requests: Mutex::new(HashMap::new()),
        client_requests: Mutex::new(HashMap::new()),
        transport_busy: AtomicBool::new(false), pgid, birth, stopping: AtomicBool::new(false), transport_quiet,
        breakpoint_files: Mutex::new(HashSet::new()),
        breakpoints_ready: AtomicBool::new(false),
        solution_path,
        instances,
        blue: Mutex::new(if ldi_token.is_some() { super::ldi::active_blues(&app, &label) } else { vec![] }),
        private_breakpoints: Mutex::new(if language == "rust" {
            super::native_debug::private_points(&native_bindings)
        } else if ldi_token.is_some() && language == "cpp" {
            breakpoints.iter().filter(|point| point.scope == "ldi-auto-entry").cloned().collect()
        } else { vec![] }),
        alive: Arc::new(AtomicBool::new(true)),
        reaped: Arc::new(AtomicBool::new(false)),
    });
    if let Some(target)=&session.attached {
        if let Ok(info)=super::processes::info(target.pid) {
            if let Ok(id)=super::profiling::start(&app,&label,target.clone()){if let Ok(mut slot)=session.profile_id.lock(){*slot=Some(id);}}
            emit(&app,&label,json!({"status":"target","attached":true,"target":info,
                "sessionKey":format!("{}:{}",pgid,birth)}));
        }
    }
    let stdout = child.stdout.take().ok_or("Debugger output unavailable")?;
    let stderr = child.stderr.take().ok_or("Debugger errors unavailable")?;
    app.state::<DebugManager>().0.lock().map_err(|e| e.to_string())?.insert(label.clone(), session.clone());
    if let Err(error) = if foreign { Ok(()) } else { super::ldi::adapter_started(&app, &label, pgid, ldi_token) } {
        session.alive.store(false, Ordering::Release);
        unsafe { libc::killpg(pgid, libc::SIGTERM); }
        let _ = child.wait();
        if let Ok(mut sessions) = app.state::<DebugManager>().0.lock() { sessions.remove(&label); }
        return Err(error);
    }
    if let Err(error) = if foreign { Ok(()) } else { super::native_debug::started(&app, &label, pgid, native_bindings) } {
        session.alive.store(false, Ordering::Release);
        unsafe { libc::killpg(pgid, libc::SIGTERM); }
        let _ = child.wait();
        if let Ok(mut sessions) = app.state::<DebugManager>().0.lock() { sessions.remove(&label); }
        return Err(error);
    }
    if let Ok(mut drains) = app.state::<DebugManager>().1.lock() {
        let active = drains.entry(label.clone()).or_default();
        active.retain(|reaped| !reaped.load(Ordering::Acquire));
        active.push(session.reaped.clone());
    }
    let app_reader = app.clone();
    let label_reader = label.clone();
    let initialized = Arc::new(AtomicBool::new(false));
    let initialized_reader = initialized.clone();
    let ready = Arc::new(AtomicBool::new(false));
    let ready_reader = ready.clone();
    let launch_accepted = Arc::new(AtomicBool::new(false));
    let launch_accepted_reader = launch_accepted.clone();
    let process_id = Arc::new(AtomicI64::new(attached.as_ref().map_or(0,|target|target.pid as i64)));
    let process_id_reader = process_id.clone();
    let watchdog_process_id = process_id;
    let sustained = Arc::new(AtomicBool::new(false));
    let sustained_reader = sustained.clone();
    let watchdog_alive = session.alive.clone();
    let watchdog_session = session.clone();
    let window_source = window.map(|(_, source)| source);
    thread::spawn(move || {
        let _dev_lease = dev_lease;
        let mut reader = BufReader::new(stdout);
        let mut pending: HashMap<u64, String> = HashMap::new();
        let mut tracer_before = None;
        let mut startup = DapStartup::default();
        let mut stopped_variables = Vec::new();
        let mut variable_requests = 0usize;
        let mut terminated_emitted = false;
        let mut stop_generation = 0u64;
        let mut stop_reason = String::new();
        let mut recent_native_stop: Option<(i64, Vec<i64>)> = None;
        let mut inspection_generations: HashMap<u64, u64> = HashMap::new();
        let mut inspection_selection_epochs: HashMap<u64, u64> = HashMap::new();
        let mut selected_variables: HashMap<u64, (usize, Vec<Value>)> = HashMap::new();
        // A private driver stop after native return must not be presented as
        // user source. Defer B's pause until its frame is verified.
        let mut pending_native_stop: Option<(u64, Value)> = None;
        // LLDB calls every signal an "exception"; this says which one it was.
        let mut stop_detail = Value::Null;
        let mut hidden_driver_frames: Option<Value> = None;
        // What LLDB started for this session. LLDB ends it on Stop, but not when LLDB itself dies.
        let mut program: Option<super::processes::ProcessIdentity> = None;
        let mut auto_resume_after_control = false;
        // Any `threads` reply triggers this check, because a running program
        // and one held in symbol lookup give the same reply. Only the process
        // state tells them apart. Announcing here, not in the watchdog, keeps
        // "running" in order with the adapter's "paused" events.
        let announce_native_running = || {
            if uses_lldb(language) && launch_accepted_reader.load(Ordering::Acquire)
                && !session.stopping.load(Ordering::Acquire)
                && sustained_reader.load(Ordering::Acquire)
                && native_process_executing(process_id_reader.load(Ordering::Acquire))
                && !ready_reader.swap(true, Ordering::AcqRel) {
                emit(&app_reader, &label_reader, json!({"status":"running", "text":"Native execution observed. Application readiness is separate from debugger startup."}));
            }
        };
        let launch = if let Some(unity) = unity_launch {
            unity
        } else if let Some(target)=&attached {
            if language == "csharp" { json!({"processId":target.pid}) }
            else { json!({"pid":target.pid,"program":executable,"initCommands":native_symbol_commands(download_symbols)}) }
        } else if language == "csharp" {
            json!({"program": executable, "cwd": cwd, "args": args, "env": env, "stopAtEntry": false, "console":"internalConsole"})
        } else if language == "typescript" {
            if let Ok(options) = std::env::var("NODE_OPTIONS") { env.entry("NODE_OPTIONS".into()).or_insert(options); }
            json!({"cwd": cwd, "args": args, "env": env})
        } else {
            let mut launch = json!({"program": executable, "cwd": cwd, "args": args, "env": lldb_environment(&env), "stopOnEntry": false,
                "initCommands":native_symbol_commands(download_symbols)});
            if let Some(source) = &window_source { launch["craiddWindow"] = json!(source); }
            launch
        };
        loop {
            let message = match read_message(&mut reader) {
                Ok(Some(message)) => message,
                Ok(None) => break,
                Err(error) => { emit(&app_reader, &label_reader, json!({"status":"error", "text":error})); break; }
            };
            if message["type"] == "event" {
                match message["event"].as_str().unwrap_or("") {
                    "process" => {
                        if let Some(pid) = message["body"]["systemProcessId"].as_i64() {
                            process_id_reader.store(pid, Ordering::Release);
                            if let Ok(target)=super::processes::info(pid as i32) {
                                if uses_lldb(language) && session.attached.is_none() { program = Some(target.identity.clone()); }
                                if session.attached.as_ref().is_some_and(|expected|expected!=&target.identity){emit(&app_reader,&label_reader,json!({"status":"error","text":"Attached target identity differs from the selected process; detaching without target signals"}));let _=request_session_stop(&session);continue;}
                                match super::profiling::start(&app_reader,&label_reader,target.identity.clone()){Ok(id)=>{if let Ok(mut slot)=session.profile_id.lock(){*slot=Some(id);}},Err(error)=>emit(&app_reader,&label_reader,json!({"status":"output","text":format!("Profiler: {error}")}))}
                                emit_current_session(&app_reader,&label_reader,&session,json!({"status":"target",
                                    "attached":session.attached.is_some(),"target":target,
                                    "sessionKey":format!("{}:{}",session.pgid,session.birth)}));
                            }
                        }
                    }
                    "initialized" => {
                        // DAP adapters may withhold the launch response until
                        // configurationDone; waiting for launch here deadlocks LLDB.
                        if startup.on_initialized() {
                            if let Err(error) = initialize_breakpoints(&session, &breakpoints) {
                                emit(&app_reader, &label_reader, json!({"status":"output",
                                    "text":format!("Could not apply breakpoints: {error}")}));
                            }
                            if session.configuration_done_supported.load(Ordering::Acquire) {
                                let _ = request(&session, "configurationDone", json!({}));
                            } else if startup.on_configuration_response() {
                                // Not advertised (DotRush Mono): configuration is complete.
                                launch_accepted_reader.store(true, Ordering::Release);
                                if !uses_lldb(language) && !ready_reader.swap(true, Ordering::AcqRel) {
                                    emit(&app_reader, &label_reader, json!({"status":"running"}));
                                }
                                if let Ok(seq) = request(&session, "threads", json!({})) { pending.insert(seq, "threads".into()); }
                            }
                        }
                    }
                    "stopped" => {
                        super::profiling::debug_pause(&app_reader,&label_reader,&message["body"],true);
                        let (secondary, requested_stop) = session.native_step_request.lock().ok()
                            .map(|pending| {
                                let step = pending.as_ref();
                                let requested = step.filter(|step| step.holds_known
                                    && matches!(step.phase, NativeStepPhase::Stepping | NativeStepPhase::AwaitingStop)
                                    && matches!(message["body"]["reason"].as_str(), Some("step" | "breakpoint"))
                                    && message["body"]["threadId"].as_i64() == Some(step.thread_id))
                                    .map(|step| (step.thread_id, step.held_ids.clone()));
                                (secondary_native_stop(&message, step, recent_native_stop.as_ref()), requested)
                            }).unwrap_or((false, None));
                        if secondary { continue; }
                        if let Some(requested) = requested_stop { recent_native_stop = Some(requested); }
                        let mut release_error = None;
                        if let Ok(mut pending) = session.native_step_request.lock() {
                            if let Some(mut step) = pending.take() {
                                if matches!(step.phase, NativeStepPhase::Stepping | NativeStepPhase::AwaitingStop)
                                    && (matches!(message["body"]["reason"].as_str(), Some("pause" | "exception"))
                                        || (matches!(message["body"]["reason"].as_str(), Some("step" | "breakpoint"))
                                            && message["body"]["threadId"].as_i64() == Some(step.thread_id))) {
                                    if let Err(error) = begin_native_plan_check(&session, &mut step) {
                                        step.phase = NativeStepPhase::ReleaseFailed;
                                        release_error = Some(error);
                                        session.transport_busy.store(false, Ordering::Release);
                                    }
                                }
                                *pending = Some(step);
                            }
                        }
                        if let Some(error) = release_error {
                            emit_current_session(&app_reader, &label_reader, &session,
                                json!({"status":"nativeReleaseFailed", "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                    "retryable":true, "text":error}));
                        }
                        session.exclusive_step_in_flight.store(false, Ordering::Release);
                        stop_generation += 1;
                        stop_reason = message["body"]["reason"].as_str().unwrap_or("").into();
                        stop_detail = if uses_lldb(language) && stop_reason == "exception" { message["body"]["description"].clone() } else { Value::Null };
                        super::native_debug::stopping(&app_reader, &label_reader, pgid, stop_generation);
                        let thread_id = message["body"]["threadId"].as_i64().unwrap_or(0);
                        super::ldi::on_stop(&app_reader, &label_reader, pgid, thread_id);
                        stopped_variables.clear();
                        variable_requests = 0;
                        ready_reader.store(true, Ordering::Release);
                        session.thread_id.store(thread_id, Ordering::Relaxed);
                        if session.multi_thread {
                            if let Ok(mut book) = session.threads.lock() {
                                // LLDB is process-centric and can omit this
                                // field even though the other threads stop.
                                let all = message["body"]["allThreadsStopped"].as_bool()
                                    .unwrap_or(uses_lldb(language));
                                book.stopped(thread_id, &stop_reason, all);
                                book.min_response_seq = session.next_seq.load(Ordering::Acquire);
                                emit_current_session(&app_reader, &label_reader, &session, book.snapshot(&session));
                            }
                            let _ = request(&session, "threads", json!({}));
                        }
                        if live_native || super::ldi::partner_stop_is_held(&app_reader, &label_reader, pgid) {
                            pending_native_stop = Some((stop_generation, message["body"]["reason"].clone()));
                        } else {
                            pending_native_stop = None;
                            emit(&app_reader, &label_reader, json!({"status":"paused", "reason":message["body"]["reason"], "detail":stop_detail, "threadId":thread_id}));
                        }
                        hidden_driver_frames = None;
                        if thread_id > 0 {
                            if let Ok(seq) = request(&session, "stackTrace", json!({"threadId":thread_id, "startFrame":0, "levels":20})) {
                                pending.insert(seq, "stackTrace".into()); inspection_generations.insert(seq, stop_generation);
                                if session.multi_thread {
                                    if let Ok(book) = session.threads.lock() { inspection_selection_epochs.insert(seq, book.selection_epoch); }
                                }
                            }
                        }
                    }
                    "continued" => {
                        super::profiling::debug_pause(&app_reader,&label_reader,&message["body"],false);
                        if session.native_step_request.lock().is_ok_and(|pending| pending.is_none()) {
                            recent_native_stop = None;
                        }
                        // This LLDB-DAP build reports allThreadsContinued=true and can
                        // report the previously selected thread even when our LLDB
                        // owner has suspended every other native thread.
                        let held_step = session.native_step_request.lock().ok().and_then(|pending|
                            pending.as_ref().filter(|step| step.holds_known
                                && !step.held_ids.is_empty()
                                && matches!(step.phase, NativeStepPhase::Stepping | NativeStepPhase::AwaitingStop))
                                .map(|step| step.thread_id));
                        stop_generation += 1;
                        pending_native_stop = None;
                        hidden_driver_frames = None;
                        auto_resume_after_control = false;
                        ready_reader.store(true, Ordering::Release);
                        if let Some(id) = held_step.or_else(|| message["body"]["threadId"].as_i64().filter(|id| *id > 0)) {
                            session.thread_id.store(id, Ordering::Relaxed);
                        }
                        if session.multi_thread {
                            if let Ok(mut book) = session.threads.lock() {
                                book.continued(held_step.or_else(|| message["body"]["threadId"].as_i64()).unwrap_or(0),
                                    held_step.is_none() && message["body"]["allThreadsContinued"] != false);
                                book.min_response_seq = session.next_seq.load(Ordering::Acquire);
                                emit_current_session(&app_reader, &label_reader, &session, book.snapshot(&session));
                            }
                        }
                        emit(&app_reader, &label_reader, json!({"status":"running"}));
                        super::native_debug::event(&app_reader, &label_reader, pgid, stop_generation, &json!({"status":"running"}));
                    }
                    "thread" => {
                        let id = message["body"]["threadId"].as_i64().filter(|id| *id > 0);
                        if let Some(id) = id.filter(|_| session.thread_id.load(Ordering::Relaxed) == 0) {
                            session.thread_id.store(id, Ordering::Relaxed);
                        }
                        if session.multi_thread {
                            if let Ok(mut book) = session.threads.lock() {
                                book.min_response_seq = session.next_seq.load(Ordering::Acquire);
                                if let Some(id) = id {
                                    match message["body"]["reason"].as_str() {
                                        Some("started") => book.started(id),
                                        Some("exited") => book.finish(id),
                                        _ => {}
                                    }
                                }
                                emit_current_session(&app_reader, &label_reader, &session, book.snapshot(&session));
                            }
                            let _ = request(&session, "threads", json!({}));
                        }
                    }
                    "module" => {
                        emit_current_session(&app_reader,&label_reader,&session,json!({"status":"module","module":message["body"]}));
                        super::native_debug::module(&app_reader, &label_reader, pgid, &message["body"]);
                    },
                    "output" => {
                        let text = message["body"]["output"].as_str().map_or(Some(Value::Null), |text| without_collector_complaint(text).map(Value::from));
                        if let Some(text) = text.filter(|_| !native_receipt_output(&message["body"])) {
                            emit(&app_reader, &label_reader, json!({"status":"output", "text":text}));
                        }
                    }
                    "exited" => {
                        emit(&app_reader, &label_reader, json!({"status":"terminated"}));
                        terminated_emitted = true;
                        // Free B's slot before releasing A: A can reach its next
                        // blue stop immediately. Never retain an exited adapter
                        // as an active session or delete a replacement later.
                        if let Ok(mut active) = app_reader.state::<DebugManager>().0.lock() {
                            if active.get(&label_reader).is_some_and(|session| session.pgid == pgid) { active.remove(&label_reader); }
                        }
                        let _ = request(&session, "disconnect", json!({"terminateDebuggee":false}));
                        super::ldi::on_exit(&app_reader, &label_reader, pgid, message["body"]["exitCode"].as_i64());
                        if session.attached.is_some() { continue; }
                        break;
                    }
                    "terminated" => {
                        // LLDB sends terminated BEFORE disconnect's acknowledgement.
                        // Keep reading so foreign-target teardown is actually confirmed.
                        // DotRush Mono sends terminated without exited and then waits:
                        // request the detach it is waiting for, still with no target signal.
                        if session.attached.is_some() {
                            if !session.disconnect_requested.load(Ordering::Acquire) {
                                emit(&app_reader, &label_reader, json!({"status":"output", "text":"The attached target ended its debug connection. Detaching the adapter."}));
                                let _ = request(&session, "disconnect", json!({"terminateDebuggee":false}));
                            }
                            continue;
                        }
                        emit(&app_reader, &label_reader, json!({"status":"terminated"}));
                        terminated_emitted = true;
                        break;
                    }
                    _ => {}
                }
            } else if message["type"] == "response" {
                let response_seq = message["request_seq"].as_u64().unwrap_or(0);
                let client = session.client_requests.lock().ok()
                    .and_then(|mut requests| requests.remove(&response_seq));
                if let Some(reply) = client { let _ = reply.send(message); continue; }
                if message["command"] == "evaluate" {
                    let mut handled = false;
                    let mut outcome: Option<(&'static str, String)> = None;
                    if let Ok(mut pending) = session.native_step_request.lock() {
                        if pending.as_ref().is_some_and(|step| step.sequence == response_seq) {
                            handled = true;
                            let mut step = pending.take().expect("matching native step request");
                            let result = message["body"]["result"].as_str().unwrap_or("");
                            match step.phase {
                                NativeStepPhase::Holding => {
                                    let parsed = native_eval_error(&message).map(Err)
                                        .unwrap_or_else(|| parse_native_ids(result, "CRAIDD_HOLDS:"));
                                    match parsed {
                                        Ok((held, failed)) => {
                                            step.held_ids = held;
                                            step.holds_known = true;
                                            if !failed.is_empty() {
                                                let reason = format!("LLDB could not suspend native thread(s) {failed:?}");
                                                if let Err(error) = fail_native_step(&session, &mut step, reason) {
                                                    outcome = Some(("nativeReleaseFailed", error));
                                                }
                                            } else {
                                                match request_native_eval(&session, format!("thread select -t {}", step.thread_id)) {
                                                    Ok(seq) => { step.sequence = seq; step.phase = NativeStepPhase::Selecting; }
                                                    Err(error) => if let Err(release_error) = fail_native_step(&session, &mut step, error) {
                                                        outcome = Some(("nativeReleaseFailed", release_error));
                                                    },
                                                }
                                            }
                                        }
                                        Err(error) => {
                                            let _ = fail_native_step(&session, &mut step, error);
                                            outcome = Some(("nativeReleaseFailed", "LLDB did not confirm which threads it suspended; Stop the debugger session".into()));
                                        }
                                    }
                                }
                                NativeStepPhase::Selecting => {
                                    let next = native_eval_error(&message).map(Err)
                                        .unwrap_or_else(|| request_native_eval(&session, "thread step-over -m this-thread".into()));
                                    match next {
                                        Ok(seq) => { step.sequence = seq; step.phase = NativeStepPhase::Stepping; }
                                        Err(error) => if let Err(release_error) = fail_native_step(&session, &mut step, error) {
                                            outcome = Some(("nativeReleaseFailed", release_error));
                                        },
                                    }
                                }
                                NativeStepPhase::Stepping => {
                                    if let Some(error) = native_eval_error(&message) {
                                        if let Err(release_error) = fail_native_step(&session, &mut step, error) {
                                            outcome = Some(("nativeReleaseFailed", release_error));
                                        }
                                    } else {
                                        step.phase = NativeStepPhase::AwaitingStop;
                                        session.transport_busy.store(false, Ordering::Release);
                                    }
                                }
                                NativeStepPhase::CheckingPlan => {
                                    let inspected = native_eval_error(&message).map(Err)
                                        .unwrap_or_else(|| active_native_plan_index(result));
                                    match inspected {
                                        Ok(Some(index)) => {
                                            match request_native_eval(&session, format!("thread select -t {}", step.thread_id)) {
                                                Ok(seq) => {
                                                    step.sequence = seq;
                                                    step.phase = NativeStepPhase::SelectingForDiscard;
                                                    // The plan index belongs to this selected thread. A normal
                                                    // one-thread step has one user-visible plan above the base.
                                                    step.plan_index = Some(index);
                                                }
                                                Err(error) => {
                                                    step.phase = NativeStepPhase::ReleaseFailed;
                                                    outcome = Some(("nativeReleaseFailed", error));
                                                }
                                            }
                                        }
                                        Ok(None) => if let Err(error) = begin_native_release(&session, &mut step) {
                                            step.phase = NativeStepPhase::ReleaseFailed;
                                            outcome = Some(("nativeReleaseFailed", error));
                                        },
                                        Err(error) => {
                                            step.phase = NativeStepPhase::ReleaseFailed;
                                            outcome = Some(("nativeReleaseFailed", error));
                                        }
                                    }
                                }
                                NativeStepPhase::SelectingForDiscard => {
                                    if let Some(error) = native_eval_error(&message) {
                                        step.phase = NativeStepPhase::ReleaseFailed;
                                        outcome = Some(("nativeReleaseFailed", error));
                                    } else {
                                        let index = step.plan_index.unwrap_or(1);
                                        match request_native_eval(&session, format!("thread plan discard {index}")) {
                                            Ok(seq) => { step.sequence = seq; step.phase = NativeStepPhase::Discarding; }
                                            Err(error) => {
                                                step.phase = NativeStepPhase::ReleaseFailed;
                                                outcome = Some(("nativeReleaseFailed", error));
                                            }
                                        }
                                    }
                                }
                                NativeStepPhase::Discarding => {
                                    if let Some(error) = native_eval_error(&message) {
                                        step.phase = NativeStepPhase::ReleaseFailed;
                                        outcome = Some(("nativeReleaseFailed", error));
                                    } else if let Err(error) = begin_native_release(&session, &mut step) {
                                        step.phase = NativeStepPhase::ReleaseFailed;
                                        outcome = Some(("nativeReleaseFailed", error));
                                    }
                                }
                                NativeStepPhase::Releasing => {
                                    let parsed = native_eval_error(&message).map(Err)
                                        .unwrap_or_else(|| parse_native_ids(result, "CRAIDD_RELEASE:"));
                                    match parsed {
                                        Ok((_, failed)) if failed.is_empty() => {
                                            session.transport_busy.store(false, Ordering::Release);
                                            outcome = Some(match step.failure.take() {
                                                Some(reason) => ("nativeStepRejected", reason),
                                                None => ("nativeHoldsReleased", String::new()),
                                            });
                                            step.held_ids.clear();
                                        }
                                        Ok((_, failed)) => {
                                            step.held_ids = failed;
                                            step.phase = NativeStepPhase::ReleaseFailed;
                                            session.transport_busy.store(false, Ordering::Release);
                                            outcome = Some(("nativeReleaseFailed", "LLDB could not release every held thread; retry release or Stop".into()));
                                        }
                                        Err(error) => {
                                            step.phase = NativeStepPhase::ReleaseFailed;
                                            session.transport_busy.store(false, Ordering::Release);
                                            outcome = Some(("nativeReleaseFailed", error));
                                        }
                                    }
                                }
                                NativeStepPhase::AwaitingStop | NativeStepPhase::ReleaseFailed => {}
                            }
                            if !matches!(outcome, Some(("nativeHoldsReleased" | "nativeStepRejected", _))) {
                                if matches!(step.phase, NativeStepPhase::ReleaseFailed) {
                                    session.transport_busy.store(false, Ordering::Release);
                                }
                                *pending = Some(step);
                            }
                        }
                    }
                    if handled {
                        if let Some((status, text)) = outcome {
                            let retryable = session.native_step_request.lock().ok()
                                .and_then(|pending| pending.as_ref().map(|step| step.holds_known)).unwrap_or(false);
                            emit_current_session(&app_reader, &label_reader, &session,
                                json!({"status":status, "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                    "retryable":retryable, "text":text}));
                        }
                        continue;
                    }
                }
                let selected = session.inspection_requests.lock().ok()
                    .and_then(|mut requests| requests.remove(&response_seq));
                if let Some(selected) = selected {
                    let current = session.threads.lock().is_ok_and(|book| book.accepts(selected));
                    if !current {
                        selected_variables.remove(&selected.selection_epoch);
                        continue;
                    }
                    if message["success"] == false {
                        emit_current_session(&app_reader, &label_reader, &session, json!({"status":"inspection", "threadId":selected.thread_id,
                            "sessionKey":format!("{}:{}", session.pgid, session.birth),
                            "selectionEpoch":selected.selection_epoch,
                            "error":message["message"].as_str().unwrap_or("Thread inspection failed")}));
                        selected_variables.remove(&selected.selection_epoch);
                        continue;
                    }
                    match selected.stage {
                        "stackTrace" => {
                            let frames = annotate_debug_frames(message["body"]["stackFrames"].clone())
                                .as_array().cloned().unwrap_or_default();
                            super::native_debug::selected_frames(&app_reader, &label_reader, pgid,
                                stop_generation, selected.thread_id, &json!(frames));
                            emit_current_session(&app_reader, &label_reader, &session, json!({"status":"inspection", "threadId":selected.thread_id,
                                "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                "selectionEpoch":selected.selection_epoch, "frames":frames, "variables":[]}));
                            if let Some(frame_id) = frames.first().and_then(|frame| frame["id"].as_i64()) {
                                let _ = request_selection(&session, "scopes", json!({"frameId":frame_id}),
                                    SelectionRequest { stage: "scopes", ..selected });
                            }
                        }
                        "scopes" => {
                            let references: Vec<i64> = message["body"]["scopes"].as_array().into_iter().flatten()
                                .filter(|scope| scope["expensive"] != true)
                                .filter_map(|scope| scope["variablesReference"].as_i64().filter(|id| *id > 0))
                                .collect();
                            let mut started = 0usize;
                            for reference in references {
                                if request_selection(&session, "variables", json!({"variablesReference":reference}),
                                    SelectionRequest { stage: "variables", ..selected }).is_ok() { started += 1; }
                            }
                            if started > 0 {
                                selected_variables.insert(selected.selection_epoch, (started, Vec::new()));
                            }
                        }
                        "variables" => {
                            if let Some((remaining, values)) = selected_variables.get_mut(&selected.selection_epoch) {
                                if let Some(items) = message["body"]["variables"].as_array() { values.extend(items.iter().cloned()); }
                                *remaining = remaining.saturating_sub(1);
                                if *remaining == 0 {
                                    super::native_debug::selected_variables(&app_reader, &label_reader, pgid,
                                        stop_generation, &json!(values));
                                    emit_current_session(&app_reader, &label_reader, &session, json!({"status":"inspection", "threadId":selected.thread_id,
                                        "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                        "selectionEpoch":selected.selection_epoch, "variables":values}));
                                    selected_variables.remove(&selected.selection_epoch);
                                }
                            }
                        }
                        _ => {}
                    }
                    continue;
                }
                if inspection_generations.remove(&response_seq).is_some_and(|generation| generation != stop_generation) {
                    pending.remove(&response_seq);
                    continue;
                }
                let auto_selection_epoch = inspection_selection_epochs.remove(&response_seq);
                if auto_selection_epoch.is_some_and(|epoch| session.threads.lock()
                    .is_ok_and(|book| book.selection_epoch != epoch)) {
                    pending.remove(&response_seq);
                    continue;
                }
                if matches!(message["command"].as_str(), Some("continue" | "pause" | "next" | "stepIn" | "stepOut" | "craiddExclusiveNext" | "craiddReleaseManagedHolds")) {
                    session.transport_busy.store(false, Ordering::Release);
                    if matches!(message["command"].as_str(), Some("next" | "craiddExclusiveNext"))
                        && message["success"] == false
                        && session.exclusive_step_in_flight.swap(false, Ordering::AcqRel) {
                        emit_current_session(&app_reader, &label_reader, &session,
                            json!({"status":"exclusiveStepRejected",
                                "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                "text":message["message"].as_str().unwrap_or("Adapter rejected the one-thread step")}));
                    }
                    if message["command"] == "craiddReleaseManagedHolds" {
                        emit_current_session(&app_reader, &label_reader, &session,
                            json!({"status":"exclusiveReleaseResult",
                                "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                "success":message["success"] == true,
                                "text":message["message"].as_str().unwrap_or("Managed hold release failed")}));
                    }
                    if auto_resume_after_control {
                        auto_resume_after_control = false;
                        let result = if message["success"] == true {
                            continue_ldi_partner_after_return(&session)
                        } else {
                            Err(message["message"].as_str().unwrap_or("native step failed").to_string())
                        };
                        if let Err(error) = result {
                            super::ldi::native_auto_resume_failed(&app_reader, &label_reader, pgid, &error);
                            if let Some(frames) = hidden_driver_frames.take() {
                                emit(&app_reader, &label_reader, json!({"status":"paused", "frames":frames,
                                    "reason":"step", "threadId":session.thread_id.load(Ordering::Acquire)}));
                            }
                        }
                    }
                }
                if message["success"] == false {
                    if message["command"] == "threads" { announce_native_running(); }
                    if session.multi_thread && message["command"] == "threads" {
                        if let Ok(mut book) = session.threads.lock() {
                            if response_seq >= book.min_response_seq && response_seq >= book.last_response_seq {
                                book.stale = true;
                                emit_current_session(&app_reader, &label_reader, &session, book.snapshot(&session));
                            }
                        }
                    }
                    if message["command"] == "stackTrace" {
                        if let Some((_, reason)) = pending_native_stop.take().filter(|(generation, _)| *generation == stop_generation) {
                            emit(&app_reader, &label_reader, json!({"status":"paused", "reason":reason,
                                "threadId":session.thread_id.load(Ordering::Acquire)}));
                        }
                    }
                    if message["command"] == "continue" && hidden_driver_frames.is_some() {
                        super::ldi::native_auto_resume_failed(&app_reader, &label_reader, pgid,
                            message["message"].as_str().unwrap_or("native continue failed"));
                        if let Some(frames) = hidden_driver_frames.take() {
                            emit(&app_reader, &label_reader, json!({"status":"paused", "frames":frames,
                                "reason":"step", "threadId":session.thread_id.load(Ordering::Acquire)}));
                        }
                    }
                    super::ldi::on_inspection_error(&app_reader, &label_reader, pgid,
                        message["command"].as_str().unwrap_or(""), message["message"].as_str().unwrap_or("DAP request failed"));
                    if message["command"] == "disconnect" && session.attached.is_some() {
                        session.stopping.store(false,Ordering::Release);
                        emit(&app_reader,&label_reader,json!({"status":"output","text":"Detach was rejected. The attached session remains available; retry Detach. No termination was requested."}));
                    }
                    // A poisoned lock counts as fully stopped, so the reply is reported.
                    if expected_threads_refusal(&message, session.threads.lock().map_or(true, |book| book.all_stopped)) { continue; }
                    let fatal = message["command"] == "initialize" || message["command"] == "launch" || message["command"] == "attach";
                    let mut text = format!("{}: {}", message["command"].as_str().unwrap_or("DAP request"), refusal(&message));
                    if message["command"] == "attach" && !text.contains("ptrace_scope") {
                        let scope = std::fs::read_to_string("/proc/sys/kernel/yama/ptrace_scope").ok();
                        if let Some(cause) = attach_obstacle(tracer_before.as_ref(), scope.as_deref(), unsafe { libc::geteuid() } == 0) { text = format!("{text}\n{cause}"); }
                    }
                    emit(&app_reader, &label_reader, json!({"status":if fatal { "error" } else { "output" }, "text":text}));
                    if fatal {
                        if session.attached.is_some() { let _=request_session_stop(&session); continue; }
                        break;
                    }
                    continue;
                }
                let command = pending.remove(&message["request_seq"].as_u64().unwrap_or(0))
                    .or_else(|| message["command"].as_str().map(String::from)).unwrap_or_default();
                match command.as_str() {
                    "initialize" => {
                        let (native_single_step, exclusive_next_mode) = single_thread_capabilities(
                            &language, session.multi_thread, session.ldi_token, &message["body"]);
                        session.native_single_step.store(native_single_step, Ordering::Release);
                        session.exclusive_next_mode.store(exclusive_next_mode, Ordering::Release);
                        session.configuration_done_supported.store(
                            message["body"]["supportsConfigurationDoneRequest"] == true, Ordering::Release);
                        emit_current_session(&app_reader, &label_reader, &session,
                            json!({"status":"capabilities", "sessionKey":format!("{}:{}", session.pgid, session.birth),
                                "language":language, "nativeSingleStep":native_single_step,
                                "exclusiveNext":exclusive_next_mode != 0,
                                "exclusiveMethod":match exclusive_next_mode { 1 => "dap", 2 => "experimentalManaged", _ => "none" }}));
                        initialized_reader.store(true, Ordering::Release);
                        let command=if session.attached.is_some(){"attach"}else{"launch"};
                        if session.attached.as_ref().is_some_and(|target|super::processes::verify(target).is_err()) {
                            emit(&app_reader,&label_reader,json!({"status":"error","text":"Attach target exited or changed identity before connection"})); let _=request_session_stop(&session);continue;
                        }
                        // Now, since the debugger's own attempt also counts as tracing it.
                        tracer_before = session.attached.as_ref().and_then(|target| tracer_of(target.pid));
                        if let (Some(target), Some(port)) = (&session.attached, session.unity_port) {
                            if super::processes::unity_editor_endpoint(target).map(|endpoint| endpoint.port) != Ok(port) {
                                emit(&app_reader,&label_reader,json!({"status":"error","text":"Unity managed endpoint changed before connection; nothing was attached and no target signal was sent"}));
                                let _=request_session_stop(&session);continue;
                            }
                        }
                        if let Ok(seq) = request(&session, command, launch.clone()) { pending.insert(seq, command.into()); }
                    }
                    "disconnect" if session.attached.is_some() => {
                        session.disconnect_ack.store(true,Ordering::Release);
                        emit(&app_reader,&label_reader,json!({"status":"terminated","text":"Detached. The foreign target was not terminated."}));
                        terminated_emitted=true;
                        break;
                    }
                    "launch" | "attach" => {
                        if startup.on_launch_response() {
                            launch_accepted_reader.store(true, Ordering::Release);
                            if !uses_lldb(language) && !ready_reader.swap(true, Ordering::AcqRel) {
                                emit(&app_reader, &label_reader, json!({"status":"running"}));
                            } else if uses_lldb(language) && !ready_reader.load(Ordering::Acquire) {
                                emit(&app_reader, &label_reader, json!({"status":"starting", "text":"Debugger connected; waiting for native execution or a reported breakpoint stop…"}));
                            }
                            if let Ok(seq) = request(&session, "threads", json!({})) { pending.insert(seq, "threads".into()); }
                        }
                    }
                    "configurationDone" => {
                        if startup.on_configuration_response() {
                            launch_accepted_reader.store(true, Ordering::Release);
                            if !uses_lldb(language) && !ready_reader.swap(true, Ordering::AcqRel) {
                                emit(&app_reader, &label_reader, json!({"status":"running"}));
                            } else if uses_lldb(language) && !ready_reader.load(Ordering::Acquire) {
                                emit(&app_reader, &label_reader, json!({"status":"starting", "text":"Debugger connected; waiting for native execution or a reported breakpoint stop…"}));
                            }
                            if let Ok(seq) = request(&session, "threads", json!({})) { pending.insert(seq, "threads".into()); }
                        }
                    }
                    "threads" => {
                        let mut retry_membership = false;
                        let mut observed_names = Vec::new();
                        if session.multi_thread {
                            if let Some(items) = message["body"]["threads"].as_array() {
                                if let Ok(mut book) = session.threads.lock() {
                                    if response_seq >= book.min_response_seq && response_seq >= book.last_response_seq {
                                        retry_membership = book.replace_membership(items);
                                        book.last_response_seq = response_seq;
                                        book.stale = retry_membership;
                                        observed_names = book.rows.iter().map(|(id, row)| (*id, row.name.clone())).collect();
                                        emit_current_session(&app_reader, &label_reader, &session, book.snapshot(&session));
                                    }
                                }
                            }
                        }
                        if !observed_names.is_empty() {
                            super::ldi::on_origin_threads(&app_reader, &label_reader, pgid, &observed_names);
                        }
                        if retry_membership { let _ = request(&session, "threads", json!({})); }
                        if let Some(id) = message["body"]["threads"].as_array()
                            .and_then(|threads| threads.first()).and_then(|thread| thread["id"].as_i64()) {
                            if session.thread_id.load(Ordering::Relaxed) == 0 { session.thread_id.store(id, Ordering::Relaxed); }
                        }
                        // launch/configurationDone may succeed while LLDB's
                        // loader/symbol lookup still holds the process. Thread
                        // enumeration alone is not a running signal either.
                        announce_native_running();
                    }
                    "stackTrace" => {
                        let frames = annotate_debug_frames(message["body"]["stackFrames"].clone());
                        let first = frames.as_array().and_then(|items| items.first());
                        let (native_routed, skip_private_entry) = super::native_debug::on_frames(
                            &app_reader, &label_reader, pgid, stop_generation,
                            session.thread_id.load(Ordering::Acquire), &frames, &stop_reason);
                        let reason = pending_native_stop.as_ref().filter(|(generation, _)| *generation == stop_generation)
                            .and_then(|(_, reason)| reason.as_str());
                        let finish_native = first.is_some_and(|frame| super::ldi::on_frame(
                            &app_reader, &label_reader, pgid, frame, reason));
                        if finish_native || skip_private_entry {
                            pending_native_stop = None;
                            hidden_driver_frames = Some(frames);
                            if session.transport_busy.load(Ordering::Acquire) {
                                auto_resume_after_control = true;
                            } else if let Err(error) = continue_ldi_partner_after_return(&session) {
                                super::ldi::native_auto_resume_failed(&app_reader, &label_reader, pgid, &error);
                                if let Some(frames) = hidden_driver_frames.take() {
                                    emit(&app_reader, &label_reader, json!({"status":"paused", "frames":frames,
                                        "reason":"step", "threadId":session.thread_id.load(Ordering::Acquire)}));
                                }
                            }
                            continue;
                        }
                        if let Some((_, reason)) = pending_native_stop.take().filter(|(generation, _)| *generation == stop_generation) {
                            emit(&app_reader, &label_reader, json!({"status":"paused", "reason":reason,
                                "threadId":session.thread_id.load(Ordering::Acquire)}));
                        }
                        emit(&app_reader, &label_reader, json!({"status":"paused", "frames":frames,
                            "nativeRouted":native_routed, "detail":stop_detail,
                            "file":first.filter(|frame| debug_frame_has_source(frame))
                                .and_then(|frame| frame["source"]["path"].as_str()),
                            "line":first.filter(|frame| debug_frame_has_source(frame))
                                .and_then(|frame| frame["line"].as_u64())}));
                        if let Some(id) = first.and_then(|frame| frame["id"].as_i64()) {
                            if let Ok(seq) = request(&session, "scopes", json!({"frameId":id})) {
                                pending.insert(seq, "scopes".into()); inspection_generations.insert(seq, stop_generation);
                                if let Some(epoch) = auto_selection_epoch { inspection_selection_epochs.insert(seq, epoch); }
                            }
                        }
                    }
                    "scopes" => {
                        let scopes = message["body"]["scopes"].clone();
                        emit(&app_reader, &label_reader, json!({"status":"scopes", "scopes":scopes}));
                        if let Some(scopes) = scopes.as_array() {
                            for scope in scopes.iter().filter(|scope| scope["expensive"] != true) {
                                if let Some(reference) = scope["variablesReference"].as_i64().filter(|id| *id > 0) {
                                    if let Ok(seq) = request(&session, "variables", json!({"variablesReference":reference})) {
                                        pending.insert(seq, "variables".into());
                                        inspection_generations.insert(seq, stop_generation);
                                        if let Some(epoch) = auto_selection_epoch { inspection_selection_epochs.insert(seq, epoch); }
                                        variable_requests += 1;
                                    }
                                }
                            }
                            if variable_requests == 0 { super::ldi::on_variables(&app_reader, &label_reader, pgid, &[]); }
                        }
                    }
                    "variables" => {
                        if let Some(values) = message["body"]["variables"].as_array() { stopped_variables.extend(values.iter().cloned()); }
                        variable_requests = variable_requests.saturating_sub(1);
                        if variable_requests == 0 {
                            emit(&app_reader, &label_reader, json!({"status":"variables", "variables":stopped_variables}));
                            super::native_debug::event(&app_reader, &label_reader, pgid, stop_generation,
                                &json!({"status":"variables", "variables":stopped_variables}));
                            super::ldi::on_variables(&app_reader, &label_reader, pgid, &stopped_variables);
                        }
                    }
                    _ => {}
                }
            }
        }
        if session.attached.is_none() { let _ = request(&session, "disconnect", disconnect_arguments(&session)); }
        session.alive.store(false, Ordering::Release);
        if let Ok(id)=session.profile_id.lock(){if let Some(id)=id.as_ref(){super::profiling::stop_session(&app_reader,&label_reader,id,"Debug session ended");}}
        super::ldi::on_adapter_end(&app_reader, &label_reader, pgid);
        // What runs under Craidd's own adapter is a process of its own, whose debug port must
        // not outlive an adapter that failed.
        if language == "typescript" || window_source.is_some() {
            if let Some(cancel) = crate::process_supervisor::capture_cancel_tree(pgid, birth) { thread::spawn(cancel); }
        }
        if session.attached.is_none() || session.disconnect_ack.load(Ordering::Acquire) {
            let _ = child.kill();
        } else {
            emit(&app_reader,&label_reader,json!({"status":"error","text":format!("Adapter transport ended without confirmed Detach. No target signal was sent. Target PID {}; adapter PID {pgid}. Check target state before reconnecting.",session.attached.as_ref().unwrap().pid)}));
            terminated_emitted=true;
        }
        if program.is_some_and(|program| crate::process_supervisor::end_program(program.pid, program.birth))
            && !session.stopping.load(Ordering::Acquire) {
            emit(&app_reader, &label_reader, json!({"status":"output", "text":"The debugger ended unexpectedly, so Craidd ended the program it was debugging."}));
        }
        let _ = child.wait();
        super::native_debug::ended(&app_reader, &label_reader, pgid);
        let mut replacement = false;
        if let Ok(mut active) = app_reader.state::<DebugManager>().0.lock() {
            replacement = active.get(&label_reader).is_some_and(|session| session.pgid != pgid);
            if active.get(&label_reader).is_some_and(|session| session.pgid == pgid) { active.remove(&label_reader); }
        }
        if !terminated_emitted && !replacement { emit(&app_reader, &label_reader, json!({"status":"terminated"})); }
        drop(_dev_lease);
        session.reaped.store(true, Ordering::Release);
    });
    let app_stderr = app.clone();
    let stderr_label = label.clone();
    thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            emit(&app_stderr, &stderr_label, json!({"status":"output", "text":line}));
        }
    });
    let manager = app.state::<DebugManager>();
    let active = manager.0.lock().map_err(|e| e.to_string())?;
    if let Some(session) = active.get(&label) {
        if let Err(error) = request(session, "initialize", json!({"clientID":"craidd-studio", "adapterID":if session.unity_port.is_some() { "unity" } else if language == "csharp" { "coreclr" } else if language == "typescript" { "node" } else { "lldb-dap" },
            "pathFormat":"path", "linesStartAt1":true, "columnsStartAt1":true,
            "supportsRunInTerminalRequest":false})) {
            if session.attached.is_none() { unsafe { libc::killpg(session.pgid, libc::SIGTERM); } }
            else { let _ = request_session_stop(session); }
            return Err(format!("Could not initialize {adapter_name}: {error}"));
        }
    }
    drop(active);
    let app_watchdog = app.clone();
    let label_watchdog = label.clone();
    thread::spawn(move || {
        let mut connected = false;
        let mut began = Instant::now();
        let mut said = false;
        let mut polled_at = Instant::now() - Duration::from_secs(1);
        let mut execution = SustainedExecution::default();
        loop {
            if !watchdog_alive.load(Ordering::Acquire) || ready.load(Ordering::Acquire)
                || watchdog_session.stopping.load(Ordering::Acquire) { return; }
            if !connected && initialized.load(Ordering::Acquire) {
                connected = true;
                began = Instant::now();
                said = false;
            }
            let (slow, longest) = start_limits(language, connected);
            let waited = began.elapsed();
            if !said && slow.is_some_and(|slow| waited >= slow) {
                said = true;
                emit(&app_watchdog, &label_watchdog, json!({"status":"output", "text":if connected {
                    format!("{adapter_name} is still loading the program after {} seconds. A busy disk can cause this, and so can LLDB symbol downloads (Preferences → Toolchain). Craidd goes on waiting; Stop ends it.", waited.as_secs())
                } else {
                    format!("{adapter_name} is still starting after {} seconds. A busy disk can cause this. Craidd goes on waiting; Stop ends it.", waited.as_secs())
                }}));
            }
            if waited >= longest {
                let waited = waited.as_secs();
                emit(&app_watchdog, &label_watchdog, json!({"status":"error", "text":if !connected {
                    format!("{adapter_name} did not respond to initialization within {waited} seconds.")
                } else if language == "csharp" { format!("{adapter_name} did not complete managed launch/configuration within 30 seconds.") }
                else if language == "typescript" { "Node did not start the program under the debugger within 30 seconds.".into() }
                else { format!("{adapter_name} connected but native execution or a breakpoint stop was not observed within {waited} seconds. Check LLDB symbol downloads in Preferences → Toolchain; the application has not been marked ready.") }}));
                let _ = request_session_stop(&watchdog_session);
                return;
            }
            if uses_lldb(language) && launch_accepted.load(Ordering::Acquire) {
                let executing = native_process_executing(watchdog_process_id.load(Ordering::Acquire));
                sustained.store(execution.observe(executing, Instant::now()), Ordering::Release);
                if polled_at.elapsed() >= Duration::from_millis(500) {
                    let _ = request(&watchdog_session, "threads", json!({}));
                    polled_at = Instant::now();
                }
            }
            thread::sleep(Duration::from_millis(100));
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn debug_control(window: WebviewWindow, app: AppHandle, action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || control_debug_by_label(&app, window.label(), &action))
        .await.map_err(|error| error.to_string())?
}

/// Expand a variable or evaluate an expression in a paused session. Only
/// `variables` and `evaluate` are accepted; both are read-only in the adapters
/// Craidd uses, apart from expressions with side effects that the user types.
#[tauri::command]
pub async fn debug_inspect(window: WebviewWindow, app: AppHandle, target_label: Option<String>,
    command: String, arguments: Value) -> Result<Value, String> {
    if command != "variables" && command != "evaluate" { return Err(format!("{command} is not an inspection request")); }
    let label = target_label.unwrap_or_else(|| window.label().to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(&label).cloned().ok_or("No debug session is active")?;
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
            return Err("Debugger session ended".into());
        }
        let (reply, response) = std::sync::mpsc::channel();
        {
            // Hold the lock until the request is recorded, so a fast reply finds its sender.
            let mut pending = session.client_requests.lock().map_err(|error| error.to_string())?;
            let seq = request(&session, &command, arguments)?;
            pending.insert(seq, reply);
        }
        let message = response.recv_timeout(Duration::from_secs(5))
            .map_err(|_| format!("The debugger did not answer the {command} request"))?;
        if message["success"] == false {
            return Err(message["message"].as_str().or_else(|| message["body"]["error"]["format"].as_str())
                .unwrap_or("request failed").to_string());
        }
        Ok(message["body"].clone())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_step_thread_only(
    window: WebviewWindow, app: AppHandle, session_key: String, thread_id: i64, incarnation: u64,
) -> Result<(), String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || super::ldi::with_control(&app, &label, "stepThreadOnly", || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(&label).cloned().ok_or("No debug session is active")?;
        if format!("{}:{}", session.pgid, session.birth) != session_key {
            return Err("Debugger session changed; select the thread again".into());
        }
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
            return Err("Debugger session is ending".into());
        }
        if thread_id > WINDOW_THREADS { return Err("A window has one thread; use the ordinary Step".into()); }
        let mode = session.exclusive_next_mode.load(Ordering::Acquire);
        if mode == 0 {
            return Err("This debugger session does not support Step This Thread Only".into());
        }
        if session.native_step_request.lock().map_err(|error| error.to_string())?.is_some() {
            return Err("Wait for the native one-thread Step to finish".into());
        }
        {
            let book = session.threads.lock().map_err(|error| error.to_string())?;
            if !book.all_stopped || book.stale {
                return Err("Wait for a verified all-thread stop before stepping one thread".into());
            }
            if book.selected_id != Some(thread_id) || !book.rows.get(&thread_id).is_some_and(|row|
                row.state == "paused" && row.incarnation == incarnation) {
                return Err("Selected thread changed or exited; select it again".into());
            }
        }
        if session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Err("A debugger control is already in progress".into());
        }
        session.exclusive_step_in_flight.store(true, Ordering::Release);
        let result = if mode == 1 {
            request(&session, "next", json!({"threadId":thread_id, "singleThread":true}))
        } else {
            request(&session, "craiddExclusiveNext", json!({"threadId":thread_id}))
        };
        if let Err(error) = result {
            session.exclusive_step_in_flight.store(false, Ordering::Release);
            session.transport_busy.store(false, Ordering::Release);
            return Err(error);
        }
        Ok(())
    })).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_release_thread_holds(
    window: WebviewWindow, app: AppHandle, session_key: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || super::ldi::with_control(&app, &label, "releaseThreadHolds", || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(&label).cloned().ok_or("No debug session is active")?;
        if format!("{}:{}", session.pgid, session.birth) != session_key {
            return Err("Debugger session changed".into());
        }
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire)
            || session.exclusive_next_mode.load(Ordering::Acquire) != 2 {
            return Err("Managed hold release is unavailable for this session".into());
        }
        {
            let book = session.threads.lock().map_err(|error| error.to_string())?;
            if !book.all_stopped || book.stale {
                return Err("Pause all threads before releasing managed holds".into());
            }
        }
        if session.exclusive_step_in_flight.load(Ordering::Acquire) {
            return Err("Pause the active one-thread step first".into());
        }
        if session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Err("A debugger control is already in progress".into());
        }
        if let Err(error) = request(&session, "craiddReleaseManagedHolds", json!({})) {
            session.transport_busy.store(false, Ordering::Release);
            return Err(error);
        }
        Ok(())
    })).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_select_thread(window: WebviewWindow, app: AppHandle, thread_id: i64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || select_thread_by_label(&app, window.label(), thread_id))
        .await.map_err(|error| error.to_string())?
}

/// Pause goes to the side that stopped last, so a window that has not stopped yet needs its own.
#[tauri::command]
pub async fn debug_pause_window(window: WebviewWindow, app: AppHandle, thread_id: i64) -> Result<(), String> {
    if thread_id <= WINDOW_THREADS { return Err("Only a window of the app can be paused by itself".into()); }
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(&label).cloned().ok_or("No debug session is active")?;
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
            return Err("Debugger session is ending".to_string());
        }
        request(&session, "pause", json!({"threadId":thread_id})).map(|_| ())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_step_native_thread_only(
    window: WebviewWindow, app: AppHandle, session_key: String, thread_id: i64, incarnation: u64,
) -> Result<(), String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || step_native_thread_only_by_label(&app, &label, &session_key, thread_id, incarnation))
        .await.map_err(|error| error.to_string())?
}

pub(crate) fn step_native_thread_only_by_label(
    app: &AppHandle, label: &str, session_key: &str, thread_id: i64, incarnation: u64,
) -> Result<(), String> {
    super::ldi::with_control(app, label, "stepNativeThreadOnly", || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(label).cloned().ok_or("No debug session is active")?;
        if format!("{}:{}", session.pgid, session.birth) != session_key {
            return Err("Debugger session changed; select the thread again".into());
        }
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
            return Err("Debugger session is ending".into());
        }
        if thread_id > WINDOW_THREADS { return Err("A window has one thread; use the ordinary Step".into()); }
        if !session.native_single_step.load(Ordering::Acquire) {
            return Err("This LLDB-DAP session has not qualified for experimental one-thread Step".into());
        }
        if session.exclusive_step_in_flight.load(Ordering::Acquire) {
            return Err("Wait for the current one-thread Step to finish".into());
        }
        {
            let book = session.threads.lock().map_err(|error| error.to_string())?;
            if !book.all_stopped || book.stale {
                return Err("Wait for a verified all-thread stop before stepping one thread".into());
            }
            if book.selected_id != Some(thread_id) || !book.rows.get(&thread_id).is_some_and(|row|
                row.state == "paused" && row.incarnation == incarnation) {
                return Err("Selected thread changed or exited; select it again".into());
            }
        }
        let mut pending = session.native_step_request.lock().map_err(|error| error.to_string())?;
        if pending.is_some() || session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Err("A debugger control is already in progress".into());
        }
        let result = request_native_eval(&session, native_hold_expression(thread_id));
        match result {
            Ok(sequence) => {
                *pending = Some(NativeStepRequest { sequence, thread_id, phase: NativeStepPhase::Holding,
                    plan_index: None, held_ids: Vec::new(), holds_known: false, failure: None });
                Ok(())
            }
            Err(error) => { session.transport_busy.store(false, Ordering::Release); Err(error) }
        }
    })
}

#[tauri::command]
pub async fn debug_release_native_holds(
    window: WebviewWindow, app: AppHandle, session_key: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || super::ldi::with_control(&app, &label, "releaseNativeHolds", || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(&label).cloned().ok_or("No debug session is active")?;
        if format!("{}:{}", session.pgid, session.birth) != session_key {
            return Err("Debugger session changed".into());
        }
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
            return Err("Debugger session is ending".into());
        }
        {
            let book = session.threads.lock().map_err(|error| error.to_string())?;
            if !book.all_stopped || book.stale {
                return Err("Wait for a verified all-thread stop before releasing native holds".into());
            }
        }
        let mut pending = session.native_step_request.lock().map_err(|error| error.to_string())?;
        let step = pending.as_mut().ok_or("No Craidd native holds are pending")?;
        if !step.holds_known {
            return Err("Native hold state is unverified; Stop this debugger session".into());
        }
        if !matches!(step.phase, NativeStepPhase::AwaitingStop | NativeStepPhase::ReleaseFailed) {
            return Err("Wait for the current native control request to finish".into());
        }
        if session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Err("A debugger control is already in progress".into());
        }
        if matches!(step.phase, NativeStepPhase::AwaitingStop) {
            step.failure = Some("One-thread Step was interrupted; native holds were released".into());
        }
        if let Err(error) = begin_native_plan_check(&session, step) {
            step.phase = NativeStepPhase::ReleaseFailed;
            session.transport_busy.store(false, Ordering::Release);
            return Err(error);
        }
        Ok(())
    })).await.map_err(|error| error.to_string())?
}

fn select_thread_by_label(app: &AppHandle, label: &str, thread_id: i64) -> Result<(), String> {
    select_thread_by_label_expected(app, label, thread_id, None)
}

fn select_thread_by_label_expected(app: &AppHandle, label: &str, thread_id: i64, expected_pgid: Option<i32>) -> Result<(), String> {
    super::ldi::thread_inspection_ready(app, label)?;
    let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
        .get(label).cloned().ok_or("No debug session is active")?;
    if expected_pgid.is_some_and(|pgid| pgid != session.pgid) {
        return Err("The owning Rust debugger ended or restarted".into());
    }
    if !session.multi_thread { return Err("Thread selection is unavailable for this linked debugging session".into()); }
    if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
        return Err("Debugger session ended".into());
    }
    if session.native_step_request.lock().map_err(|error| error.to_string())?.is_some() {
        return Err("Wait for the one-thread Step to stop before selecting another thread".into());
    }
    if session.exclusive_step_in_flight.load(Ordering::Acquire) {
        return Err("Finish or Pause the current one-thread Step before selecting another thread".into());
    }
    let selection = {
        let mut book = session.threads.lock().map_err(|error| error.to_string())?;
        let row = book.rows.get(&thread_id).ok_or("Thread is no longer reported by the debugger")?;
        if row.state != "paused" { return Err("Pause this thread before inspecting its stack".into()); }
        let incarnation = row.incarnation;
        book.selected_id = Some(thread_id);
        book.selection_epoch += 1;
        SelectionRequest { stop_epoch: book.stop_epoch, selection_epoch: book.selection_epoch,
            thread_id, incarnation, stage: "stackTrace" }
    };
    emit_current_session(app, label, &session, json!({"status":"threadSelected", "threadId":thread_id,
        "selectionEpoch":selection.selection_epoch,
        "sessionKey":format!("{}:{}", session.pgid, session.birth)}));
    request_selection(&session, "stackTrace",
        json!({"threadId":thread_id, "startFrame":0, "levels":20}), selection)
}

pub(crate) fn live_native_threads(app: &AppHandle, owner: &str, pgid: i32) -> Result<Value, String> {
    let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
        .get(owner).filter(|session| session.pgid == pgid).cloned()
        .ok_or("The owning Rust debugger ended or restarted")?;
    if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
        return Err("The owning Rust debugger is ending".into());
    }
    if !session.multi_thread { return Err("This Rust debugger has no thread list".into()); }
    let _ = request(&session, "threads", json!({}));
    let book = session.threads.lock().map_err(|error| error.to_string())?;
    let mut snapshot = book.snapshot(&session);
    snapshot["selectedThreadId"] = json!(book.selected_id);
    drop(book);
    snapshot["nativeSingleStep"] = json!(session.native_single_step.load(Ordering::Acquire));
    snapshot["stepPending"] = json!(session.native_step_request.lock().map_err(|error| error.to_string())?.is_some());
    Ok(snapshot)
}

pub(crate) fn select_live_native_thread(app: &AppHandle, owner: &str, pgid: i32, thread_id: i64) -> Result<(), String> {
    select_thread_by_label_expected(app, owner, thread_id, Some(pgid))
}

#[tauri::command]
pub async fn debug_ldi_partner_threads(
    window: WebviewWindow, app: AppHandle, token: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (partner, pair_token, pgid) = super::ldi::active_partner_for_origin(&app, window.label(), &token)?;
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(&partner).filter(|session| session.pgid == pgid && session.ldi_token == Some(pair_token))
            .cloned().ok_or("The native driver session has changed")?;
        if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
            return Err("The native driver is ending".into());
        }
        let _ = request(&session, "threads", json!({}));
        let book = session.threads.lock().map_err(|error| error.to_string())?;
        let mut snapshot = book.snapshot(&session);
        snapshot["selectedThreadId"] = json!(book.selected_id);
        snapshot["partnerLabel"] = json!(partner);
        Ok(snapshot)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_select_ldi_partner_thread(
    window: WebviewWindow, app: AppHandle, token: String, thread_id: i64,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (partner, pair_token, pgid) = super::ldi::active_partner_for_origin(&app, window.label(), &token)?;
        {
            let manager = app.state::<DebugManager>();
            let active = manager.0.lock().map_err(|error| error.to_string())?;
            let session = active.get(&partner).ok_or("The native driver session has changed")?;
            if session.pgid != pgid || session.ldi_token != Some(pair_token) {
                return Err("The native driver session has changed".into());
            }
        }
        select_thread_by_label(&app, &partner, thread_id)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn debug_refresh_threads(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<DebugManager>().0.lock().map_err(|error| error.to_string())?
            .get(window.label()).cloned().ok_or("No debug session is active")?;
        if !session.multi_thread { return Err("Thread list is unavailable for this linked debugging session".into()); }
        request(&session, "threads", json!({})).map(|_| ())
    }).await.map_err(|error| error.to_string())?
}

pub fn control_debug_by_label(app: &AppHandle, label: &str, action: &str) -> Result<(), String> {
    super::ldi::with_control(app, label, action, || {
        if action == "stop" && super::build_order::cancel(app, label) { return Ok(()); }
        let state = app.state::<DebugManager>();
        let builds = app.state::<DebugBuildManager>();
        control_debug(label, &state, &builds, action)
    })
}

/// A native subscriber cannot accidentally operate a replacement adapter.
pub(crate) fn control_live_native(app: &AppHandle, label: &str, pgid: i32, action: &str) -> Result<(), String> {
    let manager = app.state::<DebugManager>();
    let active = manager.0.lock().map_err(|e| e.to_string())?;
    let session = active.get(label).filter(|session|session.pgid == pgid && session.alive.load(Ordering::Acquire)).cloned()
        .ok_or("The owning Rust debugger ended or restarted")?;
    drop(active);
    if action != "stop" && session.stopping.load(Ordering::Acquire) { return Err("The Rust debugger is stopping".into()); }
    let command = match action {
        "continue" => "continue", "pause" => "pause", "stepOver" => "next",
        "stepInto" => "stepIn", "stepOut" => "stepOut", "stop" => "disconnect",
        _ => return Err("Unsupported native debug control".into()),
    };
    if action == "stop" {
        request_session_stop(&session)?;
        return Ok(());
    }
    if !matches!(action, "pause") && session.native_step_request.lock().map_err(|e| e.to_string())?.is_some() {
        return Err("Wait for the one-thread Step to stop, or Pause it".into());
    }
    let thread = if action == "pause" { session.thread_id.load(Ordering::Acquire) }
        else { session.threads.lock().map_err(|e| e.to_string())?.selected_id
            .ok_or("Select a paused thread in the shared Rust debugger first")? };
    if thread <= 0 { return Err("The Rust debugger thread is not ready".into()); }
    if session.transport_busy.compare_exchange(false,true,Ordering::AcqRel,Ordering::Acquire).is_err() {
        return Err("A debugger control is already in progress".into());
    }
    if let Err(error)=request(&session,command,json!({"threadId":thread})) {session.transport_busy.store(false,Ordering::Release); return Err(error);}
    Ok(())
}

pub(crate) fn detach_native_points(app: &AppHandle, label: &str, pgid: i32, points: &[Breakpoint]) -> Result<(),String> {
    let session = app.state::<DebugManager>().0.lock().map_err(|e|e.to_string())?.get(label)
        .filter(|s|s.pgid==pgid).cloned();
    let Some(session)=session else {return Ok(())};
    // Remove only this provider's private entry; solution red markers survive.
    session.private_breakpoints.lock().map_err(|e|e.to_string())?.retain(|p|p.scope!="rust-native-entry" || !points.iter().any(|r|r.file==p.file && r.line==p.line));
    if session.breakpoints_ready.load(Ordering::Acquire) {
        send_breakpoints(&session,&super::breakpoints::load_breakpoints(session.solution_path.clone())?)?;
    }
    Ok(())
}

pub(crate) fn continue_ldi_origin(app: &AppHandle, label: &str, pgid: i32, thread_id: i64) -> Result<(), String> {
    let state = app.state::<DebugManager>();
    let active = state.0.lock().map_err(|e| e.to_string())?;
    let session = active.get(label).filter(|session| session.pgid == pgid).ok_or("Origin debug session changed")?;
    if session.stopping.load(Ordering::Acquire) { return Err("Origin debugger is stopping".into()); }
    if thread_id <= 0 { return Err("Origin thread is unavailable".into()); }
    if session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err("Origin debugger control is busy".into());
    }
    if let Err(error) = request(session, "continue", json!({"threadId":thread_id})) {
        session.transport_busy.store(false, Ordering::Release);
        return Err(error);
    }
    Ok(())
}

pub(crate) fn ldi_origin_thread_id(app: &AppHandle, label: &str, pgid: i32, thread_id: i64) -> Result<u32, String> {
    let state = app.state::<DebugManager>();
    let active = state.0.lock().map_err(|error| error.to_string())?;
    active.get(label).filter(|session| session.pgid == pgid).ok_or("Origin debug session changed")?;
    u32::try_from(thread_id).ok().filter(|id| *id > 0)
        .ok_or("Origin Linux thread ID is unavailable".into())
}

/// Finish only the verified generated-driver handoff. A remains held until
/// B reports a successful exit and the driver records an actual native return.
fn continue_ldi_partner_after_return(session: &Session) -> Result<(), String> {
    if !session.alive.load(Ordering::Acquire) || session.stopping.load(Ordering::Acquire) {
        return Err("Native debugger ended before completion".into());
    }
    let thread_id = session.thread_id.load(Ordering::Acquire);
    if thread_id <= 0 { return Err("Native debugger thread is unavailable".into()); }
    if session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err("Native debugger control is busy".into());
    }
    if let Err(error) = request(session, "continue", json!({"threadId":thread_id})) {
        session.transport_busy.store(false, Ordering::Release);
        return Err(error);
    }
    Ok(())
}

/// Called while the LDI hold mutex is held, before A is released. This must
/// not route through the label-based LDI control hook and cancel a later stop.
pub(crate) fn stop_ldi_partner(app: &AppHandle, label: &str) -> Result<(), String> {
    control_debug(label, &app.state::<DebugManager>(), &app.state::<DebugBuildManager>(), "stop")
}

fn control_debug(label: &str, state: &DebugManager, builds: &DebugBuildManager, action: &str) -> Result<(), String> {
    if action == "stop" {
        let active_builds = builds.0.lock().map_err(|e| e.to_string())?;
        if let Some(job) = active_builds.get(label) {
            job.cancelled.store(true, Ordering::Release);
            if job.pgid > 0 { unsafe { libc::killpg(job.pgid, libc::SIGTERM); } }
            return Ok(());
        }
    }
    let active = state.0.lock().map_err(|e| e.to_string())?;
    let Some(session) = active.get(label).cloned() else {
        return if action == "stop" { Ok(()) } else { Err("No debug session is active".into()) };
    };
    drop(active);
    if action != "stop" && session.stopping.load(Ordering::Acquire) { return Err("Debugger is stopping".into()); }
    if !matches!(action, "pause" | "stop")
        && session.native_step_request.lock().map_err(|error| error.to_string())?.is_some() {
        return Err("Wait for the one-thread Step to stop, or Pause it".into());
    }
    if !matches!(action, "pause" | "stop") && session.exclusive_step_in_flight.load(Ordering::Acquire) {
        return Err("Wait for the one-thread Step to stop, or Pause it".into());
    }
    let command = match action {
        "continue" => "continue", "pause" => "pause", "stepOver" => "next",
        "stepInto" => "stepIn", "stepOut" => "stepOut",
        "stop" => {
            request_session_stop(&session)?;
            return Ok(());
        }
        _ => return Err("Unsupported debug control".into()),
    };
    let thread_id = if session.multi_thread && action != "pause" {
        let book = session.threads.lock().map_err(|error| error.to_string())?;
        book.selected_id.filter(|id| book.rows.get(id).is_some_and(|row| row.state == "paused"))
            .or_else(|| book.rows.iter().find(|(_, row)| row.state == "paused").map(|(id, _)| *id))
            .ok_or("No paused thread is available for this debugger control")?
    } else { session.thread_id.load(Ordering::Relaxed) };
    if thread_id <= 0 { return Err("Debugger thread is not ready yet; try again after it starts".into()); }
    // Pause is the recovery path when a one-thread step waits on a held
    // worker. Let it pass an in-flight step; the DAP writer serializes the
    // packets and the stop handler releases the recorded holds.
    let owns_busy = session.transport_busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok();
    if !owns_busy && action != "pause" {
        return Err("A debugger step command is already in progress".into());
    }
    match request(&session, command, json!({"threadId":thread_id})) {
        Ok(_) => Ok(()),
        Err(error) => { if owns_busy { session.transport_busy.store(false, Ordering::Release); } Err(error) }
    }
}

pub fn cancel_window_debug(window: &tauri::Window) {
    cancel_closing_window_debug_by_label(window.app_handle(), window.label());
}

pub fn cancel_debug_by_label(app: &AppHandle, label: &str) {
    super::ldi::cancel(app, label);
    cancel_debug_session_only(app, label);
}

/// LDI invalidates its holds before calling this, and never holds its mutex
/// across debugger teardown. Removed sessions already have a stop scheduled.
pub(crate) fn stop_cancelled_ldi_adapter(app: &AppHandle, label: &str, pgid: i32) {
    let session = app.state::<DebugManager>().0.lock().ok()
        .and_then(|active| active.get(label).filter(|session| session.pgid == pgid).cloned());
    if let Some(session) = session {
        let _ = request_session_stop(&session);
    }
}

/// Closing B detaches LDI; it is not Gold Stop and must not kill A.
pub fn cancel_closing_window_debug_by_label(app: &AppHandle, label: &str) {
    super::native_debug::window_closed(app, label);
    match super::ldi::partner_window_closing(app, label) {
        Ok(true) => cancel_debug_session_only(app, label),
        Ok(false) => cancel_debug_by_label(app, label),
        Err(error) => {
            emit(app, label, json!({"status":"error", "text":format!("Could not detach LDI partner: {error}")}));
            // Fail closed rather than leave A invisibly held after B vanishes.
            cancel_debug_by_label(app, label);
        }
    }
}

fn cancel_debug_session_only(app: &AppHandle, label: &str) {
    super::build_order::cancel(app, label);
    if let Some(builds) = app.try_state::<DebugBuildManager>() {
        if let Ok(active) = builds.0.lock() {
            if let Some(job) = active.get(label) {
                job.cancelled.store(true, Ordering::Release);
                if job.pgid > 0 { unsafe { libc::killpg(job.pgid, libc::SIGTERM); } }
            }
        }
    }
    if let Some(manager) = app.try_state::<DebugManager>() {
        let session = manager.0.lock().ok().and_then(|mut active| {
            if active.get(label).is_some_and(|session|session.attached.is_some()) { active.get(label).cloned() }
            else { active.remove(label) }
        });
        if let Some(session) = session { let _ = request_session_stop(&session); }
    }
}

#[cfg(test)]
#[path = "debug_engine_tests.rs"]
mod engine_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paired_sessions_expose_only_their_own_qualified_thread_step() {
        for shown_to_work in ["lldb version 23.1.1", "lldb version 23.1.7"] {
            let lldb = json!({"$__lldb_version":shown_to_work});
            assert_eq!(single_thread_capabilities("rust", true, None, &lldb), (true, 0));
            assert_eq!(single_thread_capabilities("cpp", true, Some(1), &lldb), (true, 0));
        }
        for never_tried in ["lldb version 23.1.5", "lldb version 23.1.70", "lldb version 21.1.8", ""] {
            assert_eq!(single_thread_capabilities("rust", true, None, &json!({"$__lldb_version":never_tried})), (false, 0), "{never_tried}");
        }
        let managed = json!({"craiddManagedExclusiveNext":true});
        assert_eq!(single_thread_capabilities("csharp", true, Some(1), &managed), (false, 2));
        assert_eq!(single_thread_capabilities("csharp", true, Some(1), &json!({})), (false, 0));
        assert_eq!(single_thread_capabilities("cpp", true, Some(1),
            &json!({"supportsSingleThreadExecutionRequests":true})), (false, 0));
    }

    #[test]
    fn a_refused_attach_says_why() {
        // As lldb-dap 23.1.7 answers: the reason is in the body, and there is no message.
        let lldb = json!({"command":"attach", "success":false, "body":{"error":{"format":"The current value of ptrace_scope is 1", "id":3}}});
        assert_eq!(refusal(&lldb), "The current value of ptrace_scope is 1");
        assert_eq!(refusal(&json!({"message":"Failed command 'attach' : 0x80070057"})), "Failed command 'attach' : 0x80070057");
        assert_eq!(refusal(&json!({})), "request failed");

        let obstacle = |scope| attach_obstacle(None, scope, false).unwrap_or_default();
        assert!(obstacle(Some("1\n")).contains("ptrace_scope setting. It is 1, which lets a debugger attach only to programs that it started"));
        assert!(obstacle(Some("2")).contains("only an administrator") && obstacle(Some("3")).contains("restarts"));
        // Nothing is guessed: not where the setting allows it, is absent, or does not apply to root.
        for scope in [Some("0"), None, Some("?")] { assert_eq!(attach_obstacle(None, scope, false), None); }
        assert_eq!(attach_obstacle(None, Some("1"), true), None);
        assert!(attach_obstacle(None, Some("3"), true).is_some());
        assert!(attach_obstacle(Some(&(42, "gdb".into())), Some("0"), false).unwrap().contains("already attached to this program: gdb (PID 42)"));
        assert_eq!(tracer_of(std::process::id() as i32), None);
    }

    #[test]
    fn thread_book_preserves_scope_and_rejects_expired_inspection() {
        let mut book = ThreadBook::default();
        book.replace_membership(&[json!({"id":1,"name":"worker one"}), json!({"id":2,"name":"worker two"})]);
        assert_eq!(book.rows[&2].state, "unknown");
        book.stopped(1, "exception", true);
        assert_eq!(book.rows[&1].reason.as_deref(), Some("exception"));
        assert_eq!(book.rows[&2].state, "paused");
        assert_eq!(book.rows[&2].reason, None);
        let selected = SelectionRequest { stop_epoch: book.stop_epoch,
            selection_epoch: book.selection_epoch, thread_id: 2,
            incarnation: book.rows[&2].incarnation, stage: "stackTrace" };
        assert!(book.accepts(selected));
        book.replace_membership(&[json!({"id":1,"name":"worker one"})]);
        book.replace_membership(&[json!({"id":1,"name":"worker one"}), json!({"id":2,"name":"new worker"})]);
        assert_eq!(book.rows[&2].state, "paused");
        assert!(!book.accepts(selected), "a reused DAP ID cannot inherit an old response");
        book.continued(1, false);
        assert_eq!(book.rows[&1].state, "running");
        assert_eq!(book.rows[&2].state, "paused");
        assert!(!book.accepts(selected));
        book.replace_membership(&[json!({"id":1,"name":"worker one"})]);
        assert!(!book.rows.contains_key(&2));
    }

    #[test]
    fn thread_book_retains_three_completed_rows_across_refreshes_and_id_reuse() {
        let mut book = ThreadBook::default();
        for id in 1..=4 {
            book.started(id);
            book.replace_membership(&[json!({"id":id,"name":format!("short worker {id}")})]);
            book.finish(id);
            book.replace_membership(&[]);
        }
        assert_eq!(book.completed.len(), 3);
        assert_eq!(book.completed.iter().map(|row| row.id).collect::<Vec<_>>(), vec![2, 3, 4]);
        assert_eq!(book.completed.back().unwrap().name, "short worker 4");
        let old_incarnation = book.completed.back().unwrap().incarnation;
        book.started(4);
        assert!(book.rows[&4].incarnation > old_incarnation);
        assert_eq!(book.completed.len(), 3);
    }

    #[test]
    fn thread_book_keeps_descriptive_name_through_generic_refresh_and_completion() {
        let mut book = ThreadBook::default();
        book.replace_membership(&[json!({"id":7,"name":"<No name>"})]);
        book.replace_membership(&[json!({"id":7,"name":"cs worker 1"})]);
        book.replace_membership(&[json!({"id":7,"name":"<No name>"})]);
        assert_eq!(book.rows[&7].name, "cs worker 1");
        book.finish(7);
        assert_eq!(book.completed.back().unwrap().name, "cs worker 1");

        book.replace_membership(&[json!({"id":7,"name":"Thread 7"})]);
        assert_eq!(book.rows[&7].name, "Thread 7", "a reused ID starts a new incarnation");
    }

    #[test]
    fn thread_book_retries_first_list_that_omits_the_stopped_worker() {
        let mut book = ThreadBook::default();
        book.replace_membership(&[json!({"id":1,"name":"mt-rust-console"})]);
        book.stopped(3, "breakpoint", true);
        assert!(book.replace_membership(&[json!({"id":1,"name":"mt-rust-console"})]));
        assert_eq!(book.selected_id, Some(3));
        assert_eq!(book.rows[&3].state, "paused");
        assert!(!book.replace_membership(&[
            json!({"id":1,"name":"mt-rust-console"}),
            json!({"id":2,"name":"rs worker 1"}),
            json!({"id":3,"name":"rs worker 2"})]));
        assert_eq!(book.rows[&3].name, "rs worker 2");
        assert_eq!(book.rows[&2].state, "paused");
        book.continued(3, true);
        assert!(book.rows.values().all(|row| row.state == "running"));

        book.stopped(3, "breakpoint", true);
        assert!(book.replace_membership(&[json!({"id":1,"name":"mt-rust-console"})]));
        assert!(!book.replace_membership(&[json!({"id":1,"name":"mt-rust-console"})]));
        assert!(!book.rows.contains_key(&3), "a second omission retires the missing worker");
    }

    #[test]
    fn native_thread_snapshot_reports_all_thread_stop_scope() {
        let mut book = ThreadBook::default();
        book.started(1);
        book.started(2);
        book.stopped(1, "breakpoint", true);
        let paused = book.snapshot_for("session".into());
        assert_eq!(paused["allThreadsStopped"], true);
        assert_eq!(paused["threads"][1]["state"], "paused");
        book.continued(1, true);
        assert_eq!(book.snapshot_for("session".into())["allThreadsStopped"], false);
    }

    #[test]
    fn thread_running_time_freezes_on_pause_and_accumulates_across_steps() {
        let mut book = ThreadBook::default();
        book.started(1);
        book.started(2);
        book.rows.get_mut(&1).unwrap().running_since = Some(Instant::now() - Duration::from_millis(5));
        book.stopped(1, "breakpoint", true);
        assert_eq!(book.rows[&1].state, "paused");
        assert_eq!(book.rows[&2].state, "paused");
        let first_run = book.rows[&1].ran_ms();
        let other_run = book.rows[&2].ran_ms();
        assert!(first_run >= 5);
        assert_eq!(book.rows[&1].ran_ms(), first_run, "time must stay fixed while paused");

        book.continued(1, false);
        assert_eq!(book.rows[&1].state, "running");
        assert_eq!(book.rows[&2].state, "paused");
        assert_eq!(book.rows[&2].ran_ms(), other_run, "another thread's pause must remain fixed");

        book.rows.get_mut(&1).unwrap().running_since = Some(Instant::now() - Duration::from_millis(5));
        book.stopped(1, "step", false);
        assert_eq!(book.rows[&1].state, "paused");
        let after_step = book.rows[&1].ran_ms();
        assert!(after_step >= first_run + 5);
        assert_eq!(book.rows[&1].ran_ms(), after_step);
        book.continued(0, true);
        assert_eq!(book.rows[&1].state, "running");
        assert_eq!(book.rows[&2].state, "running");
        book.finish(1);
        assert!(book.completed.back().unwrap().ran_ms >= after_step);
    }

    #[test]
    fn native_remote_symbol_policy_is_explicit_and_session_local() {
        assert_eq!(native_symbol_commands(false), vec!["settings set symbols.enable-external-lookup false"]);
        assert_eq!(native_symbol_commands(true), vec!["settings set symbols.enable-external-lookup true", "settings set plugin.symbol-locator.debuginfod.timeout 5"]);
        assert!(!native_process_executing(0));
        assert!(!native_process_executing(-1));
        assert!(native_process_executing(std::process::id().into()));
    }

    #[test]
    fn lldb_gets_the_environment_as_a_list() {
        let env = [("B", "x=y z"), ("A", "")].map(|(name, value)| (name.to_string(), value.to_string())).into();
        assert_eq!(lldb_environment(&env), ["A=", "B=x=y z"]);
        assert!(lldb_environment(&BTreeMap::new()).is_empty());
    }

    #[test]
    fn separates_cargo_and_program_args_for_debug_launch() {
        let (cargo, program) = split_cargo_debug_args(vec![
            "run".into(), "--release".into(), "--message-format=json".into(),
            "--bin".into(), "server".into(), "--".into(), "--port".into(), "3000".into(),
        ]);
        assert_eq!(cargo, vec!["--release", "--bin", "server"]);
        assert_eq!(program, vec!["--port", "3000"]);
    }

    #[test]
    fn a_bare_cargo_argument_is_the_programs_as_in_cargo_run() {
        let split = |args: &[&str]| split_cargo_debug_args(args.iter().map(ToString::to_string).collect());
        let strings = |args: &[&str]| args.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert_eq!(split(&["run", "two words"]), (vec![], strings(&["two words"])));
        assert_eq!(split(&["run", "--release", "-p", "app", "--bin=server", "-j8", "in.txt", "--release", "-p", "1"]),
            (strings(&["--release", "-p", "app", "--bin=server", "-j8"]), strings(&["in.txt", "--release", "-p", "1"])));
        assert_eq!(split(&["build", "--bin", "--", "--bin"]), (strings(&["--bin"]), strings(&["--bin"])));
    }

    #[test]
    fn strips_paired_cargo_message_format_for_debug_launch() {
        let (cargo, program) = split_cargo_debug_args(vec![
            "build".into(), "--message-format".into(), "json".into(), "--features".into(), "demo".into(),
        ]);
        assert_eq!(cargo, vec!["--features", "demo"]);
        assert!(program.is_empty());
    }

    #[test]
    fn separates_dotnet_build_and_program_args() {
        let (build, program) = split_debug_args("dotnet", vec![
            "build".into(), "--configuration".into(), "Debug".into(),
            "--".into(), "--urls".into(), "http://localhost:5050".into(),
        ]);
        assert_eq!(build, vec!["build", "--configuration", "Debug"]);
        assert_eq!(program, vec!["--urls", "http://localhost:5050"]);
    }

    #[test]
    fn strips_dotnet_run_only_options_from_debug_build() {
        let project = Path::new("/tmp/Api.csproj");
        let args = dotnet_debug_build_args(project, "Debug", &[
            "run".into(), "--project".into(), "Api.csproj".into(),
            "--no-launch-profile".into(), "--configuration".into(), "Release".into(),
            "-p:TreatWarningsAsErrors=true".into(),
        ]);
        assert_eq!(args, vec![
            "build", "/tmp/Api.csproj", "--configuration", "Debug", "--nologo",
            "-p:TreatWarningsAsErrors=true",
        ]);
    }

    #[test]
    fn reads_dotnet_target_path_from_plain_or_json_output() {
        let cwd = Path::new("/tmp/example");
        assert_eq!(dotnet_target_path(&["bin/Debug/net10.0/app.dll".into()], cwd),
            Some(cwd.join("bin/Debug/net10.0/app.dll")));
        assert_eq!(dotnet_target_path(&["  Demo -> /tmp/Demo.dll".into()], cwd),
            Some(PathBuf::from("/tmp/Demo.dll")));
        assert_eq!(dotnet_target_path(&[r#"{"Properties":{"TargetPath":"/tmp/app.dll"}}"#.into()], cwd),
            Some(PathBuf::from("/tmp/app.dll")));
    }

    #[test]
    fn finds_single_cmake_executable_target() {
        let root = std::env::temp_dir().join(format!("craidd-cmake-target-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("CMakeLists.txt"), "project(demo)\nADD_EXECUTABLE( demo main.cpp )\n").unwrap();
        assert_eq!(cmake_targets(&root), vec!["demo"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn session_requests_arm_only_its_instance_and_prefer_its_own_condition() {
        let point = |line, scope: &str, condition: Option<&str>| Breakpoint { file: "/p/main.rs".into(), line,
            scope: scope.into(), condition: condition.map(Into::into) };
        let points = [point(2, "cs1", None), point(5, "all", Some("value == 1")), point(5, "cs2", Some("value == 2")),
            point(7, "cs2", None)];
        let lines = |instance: &str| breakpoint_requests(&[], &points, &[instance.into()], &[], &HashSet::new())[0].1["breakpoints"].clone();
        assert_eq!(lines("cs1"), json!([{"line":2},{"line":5,"condition":"value == 1"}]));
        assert_eq!(lines("cs2"), json!([{"line":5,"condition":"value == 2"},{"line":7}]));
        // A file whose markers all moved to another session is cleared explicitly.
        let cleared = breakpoint_requests(&[], &[point(2, "cs2", None)], &["cs1".into()], &[], &HashSet::from(["/p/main.rs".into()]));
        assert_eq!(cleared[0].1["breakpoints"], json!([]));
    }

    #[test]
    fn dap_breakpoints_ignore_legacy_window_scope_and_deduplicate_lines() {
        let lines = breakpoint_lines(&[
            Breakpoint { file: "/project/main.rs".into(), line: 10, scope: "window-a".into(), condition: None },
            Breakpoint { file: "/project/main.rs".into(), line: 8, scope: "window-b".into(), condition: None },
            Breakpoint { file: "/project/main.rs".into(), line: 10, scope: "all".into(), condition: None },
        ]);
        assert_eq!(lines.get("/project/main.rs"), Some(&vec![8, 10]));
    }

    #[test]
    fn dap_red_condition_applies_unless_gold_blue_owns_the_same_line() {
        let points = [Breakpoint { file: "/project/main.cs".into(), line: 8, scope: "all".into(), condition: Some("i > 6".into()) }];
        assert_eq!(dap_line_breakpoint("/project/main.cs", 8, &points, &[]), json!({"line":8,"condition":"i > 6"}));
        let blue = super::super::ldi::ManagedBlueBreakpoint { file: "/project/main.cs".into(), line: 8, condition: Some("i < 10".into()) };
        assert_eq!(dap_line_breakpoint("/project/main.cs", 8, &points, &[blue.clone()]), json!({"line":8,"condition":"i < 10"}));
        let blue = super::super::ldi::ManagedBlueBreakpoint { condition: None, ..blue };
        assert_eq!(dap_line_breakpoint("/project/main.cs", 8, &points, &[blue]), json!({"line":8}));
    }

    #[test]
    fn unity_mono_attach_sends_the_verified_port_not_the_pid() {
        let unity = UnityManagedAttach { port: 56471, project: PathBuf::from("/project"),
            dotnet: PathBuf::from("/usr/bin/dotnet"), adapter: PathBuf::from("/x/monodbg.dll") };
        assert_eq!(unity_attach_arguments(&unity), json!({"processId":56471,"cwd":"/project"}));
    }

    #[test]
    fn native_readiness_needs_sustained_execution() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);

        let mut held = SustainedExecution::default();
        assert!((0..=300).all(|tick| !held.observe(false, at(tick * 100))), "a held program never becomes ready");

        // The client ran for 17 ms before its libraries loaded.
        let mut briefly = SustainedExecution::default();
        assert!(!briefly.observe(true, at(0)));
        assert!((1..=300).all(|tick| !briefly.observe(false, at(tick * 100))), "a short run, then held, never becomes ready");

        let mut running = SustainedExecution::default();
        assert!((0..5).all(|tick| !running.observe(true, at(tick * 100))));
        assert!(running.observe(true, at(500)));

        let mut interrupted = SustainedExecution::default();
        assert!(!interrupted.observe(true, at(0)));
        assert!(!interrupted.observe(true, at(400)));
        assert!(!interrupted.observe(false, at(450)), "a held sample resets the time");
        assert!(!interrupted.observe(true, at(500)));
        assert!(!interrupted.observe(true, at(999)));
        assert!(interrupted.observe(true, at(1000)));
    }

    #[test]
    fn node_is_checked_for_the_version_debugging_needs() {
        for good in ["v22.2.0", "v22.18.0", "v24.21.0", "v100.0.0"] { assert_eq!(usable_node(good), Ok(()), "{good}"); }
        let old = usable_node("v20.19.1\n").unwrap_err();
        assert!(old.starts_with("Node 20.19.1 is too old to debug with.") && old.contains("Preferences → Toolchain"), "{old}");
        assert!(usable_node("v22.1.9").is_err());
        for other in ["Python 3.14.0", "", "v", "22.18.0"] { assert!(usable_node(other).unwrap_err().contains("does not look like Node"), "{other}"); }
        assert!(MISSING_NODE.contains("Node 22.2 or later") && MISSING_NODE.contains("Preferences → Toolchain"));
    }

    #[test]
    fn typescript_and_javascript_frames_have_source() {
        let dir = std::env::temp_dir().join(format!("craidd-frames-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["a.ts", "a.mts", "a.tsx", "a.js", "a.cjs"] {
            std::fs::write(dir.join(name), "").unwrap();
            assert!(debug_frame_has_source(&json!({"line":1,"source":{"path":dir.join(name)}})), "{name}");
        }
        assert!(!debug_frame_has_source(&json!({"line":1,"source":{"name":"node:internal/timers"}})));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cargo_says_whether_it_built_for_debugging() {
        let line = |kind: &str, executable: Value, profile: Value| json!({"reason":"compiler-artifact",
            "target":{"kind":[kind]}, "executable":executable, "profile":profile});
        let built = |profile: Value| cargo_executable(&line("bin", json!("/t/x/app"), profile)).unwrap().for_debugging;
        // dev, release (however it was asked for), and custom profiles that go either way.
        assert!(built(json!({"opt_level":"0", "debug_assertions":true})));
        assert!(!built(json!({"opt_level":"3", "debug_assertions":false})));
        assert!(built(json!({"opt_level":"3", "debug_assertions":true})));
        assert!(!built(json!({"opt_level":"0", "debug_assertions":false})));
        assert!(!built(Value::Null), "unknown opens nothing");
        assert!(cargo_executable(&line("lib", Value::Null, json!({}))).is_none());
        assert!(cargo_executable(&json!({"reason":"build-finished", "success":true})).is_none());
    }

    #[test]
    fn only_lldb_gets_longer_to_start() {
        let seconds = Duration::from_secs;
        for language in ["rust", "cpp"] {
            assert_eq!(start_limits(language, false), (Some(seconds(15)), seconds(120)));
            assert_eq!(start_limits(language, true), (Some(seconds(30)), seconds(180)));
        }
        for language in ["typescript", "csharp"] {
            assert_eq!(start_limits(language, false), (None, seconds(15)));
            assert_eq!(start_limits(language, true), (None, seconds(30)));
        }
    }

    #[test]
    fn only_a_tauri_apps_garbage_collector_gets_a_signal_of_its_own() {
        let root = std::env::temp_dir().join(format!("craidd-collector-{}", std::process::id()));
        let (tauri, plain) = (root.join("app/src-tauri"), root.join("plain"));
        for folder in [&tauri, &plain] { std::fs::create_dir_all(folder).unwrap(); }
        std::fs::write(tauri.join("tauri.conf.json"), "{}").unwrap();
        let given = |language: &str, cwd: &Path, own: Option<&str>| {
            let mut env: BTreeMap<String, String> = own.map(|value| (COLLECTOR_SIGNAL.to_string(), value.to_string())).into_iter().collect();
            separate_collector_signal(language, cwd, &mut env);
            env.remove(COLLECTOR_SIGNAL)
        };
        assert_eq!(given("rust", &tauri, None).as_deref(), Some("63"));
        assert_eq!(given("rust", &tauri, Some("40")).as_deref(), Some("40"), "the user's own choice");
        assert_eq!(given("rust", &plain, None), None);
        assert_eq!(given("cpp", &tauri, None), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn webkits_complaint_about_the_collectors_signal_is_left_out() {
        assert_eq!(without_collector_complaint("ERROR: invalid option: JSC_SIGNAL_FOR_GC=63\r\n"), None);
        assert_eq!(without_collector_complaint("one\nERROR: invalid option: JSC_SIGNAL_FOR_GC=63\ntwo").as_deref(), Some("one\ntwo"));
        for kept in ["", "ERROR: invalid option: JSC_other=1\n", "my JSC_SIGNAL_FOR_GC=63\n"] {
            assert_eq!(without_collector_complaint(kept).as_deref(), Some(kept));
        }
    }

    #[test]
    fn a_node_command_reaches_node_whole() {
        let args: Vec<String> = ["--env-file=.env", "src/main.ts", "--", "--port", "1"].map(String::from).into();
        assert_eq!(split_debug_args("node", args.clone()), (vec![], args));
        assert_eq!(normalize_debug_method("/opt/node/bin/node"), Some("node"));
        assert_eq!(normalize_debug_method("npm"), None);
        for script in [NODE_ADAPTER, TAURI_ADAPTER, SHARED_ADAPTER] {
            assert!(script.len() < 120_000, "one environment variable holds at most 128 KiB");
            assert!(script == SHARED_ADAPTER || script.contains("./debug_adapter_shared.mjs"));
        }
    }

    /// The real adapter through the real start command. Every behaviour is tested in tests/nodeDebugAdapter.test.mjs.
    #[test]
    fn the_node_adapter_starts_from_its_variable_and_debugs_a_program() {
        let Some(node) = crate::commands::toolchain::find_executable("node") else { eprintln!("skipped: no node"); return; };
        let dir = std::env::temp_dir().join(format!("craidd node debug {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("app.mjs"), "const left = Object.keys(process.env).filter((name) => name.startsWith('CRAIDD_NODE'));\nconsole.log('left', left.length, process.env.NODE_OPTIONS);\n").unwrap();
        let mut child = node_command(&node, NODE_ADAPTER).current_dir(&dir).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let mut send = |command: &str, arguments: Value| {
            let body = json!({"seq":1,"type":"request","command":command,"arguments":arguments}).to_string();
            std::io::Write::write_all(&mut input, format!("Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
        };
        send("initialize", json!({}));
        send("launch", json!({"cwd":dir,"args":["app.mjs"],"env":{"NODE_OPTIONS":"--no-warnings"}}));
        let (mut output, mut stops) = (String::new(), 0);
        while let Some(message) = read_message(&mut reader).unwrap() {
            match message["event"].as_str() {
                Some("initialized") => {
                    send("setBreakpoints", json!({"source":{"path":dir.join("app.mjs")},"breakpoints":[{"line":2}]}));
                    send("configurationDone", json!({}));
                }
                Some("stopped") => { stops += 1; send("continue", json!({"threadId":1})); }
                Some("output") => output.push_str(message["body"]["output"].as_str().unwrap()),
                Some("exited") => { assert_eq!(message["body"]["exitCode"], 0); send("disconnect", json!({})); }
                _ => {}
            }
        }
        child.wait().unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!((stops, output.as_str()), (1, "left 0 --no-warnings\nThe program exited with code 0.\n"));
    }

    #[test]
    fn missing_debugger_messages_mention_choosing_a_path() {
        let advice = "Install the debugger, then rescan, or choose its path in File → Preferences → Toolchain.";
        assert_eq!(missing_adapter("netcoredbg"), format!("netcoredbg was not found. {advice}"));
        // "Learn more" in the missing-debugger banner gives the same advice.
        assert!(include_str!("../../../src/components/layout/AppShell.tsx").contains(advice));
    }

    #[test]
    fn only_the_expected_threads_refusal_stays_out_of_output() {
        let refusal = |command, message| json!({"type":"response", "success":false, "command":command, "message":message});
        let expected = refusal("threads", json!("notStopped"));
        assert!(expected_threads_refusal(&expected, false));
        assert!(!expected_threads_refusal(&expected, true), "the adapter and Craidd disagree");
        for message in [json!("process crashed"), json!("notStopped: lost connection"), json!("cancelled"), Value::Null] {
            assert!(!expected_threads_refusal(&refusal("threads", message.clone()), false), "{message}");
        }
        for command in ["next", "stepIn", "stepOut", "continue", "pause", "stackTrace", "scopes", "evaluate",
            "initialize", "launch", "attach", "disconnect"] {
            assert!(!expected_threads_refusal(&refusal(command, json!("notStopped")), false), "{command}");
        }
    }

    #[test]
    fn only_executing_process_states_count() {
        // The process name may itself contain spaces and brackets.
        let stat = |state| format!("42 (odd ) name) {state} 1 42 42 0");
        for state in ['R', 'S', 'D', 'I'] { assert!(proc_stat_executing(&stat(state)), "{state}"); }
        for state in ['t', 'T', 'Z', 'X'] { assert!(!proc_stat_executing(&stat(state)), "{state}"); }
        assert!(!proc_stat_executing(""));
        assert!(!native_process_executing(0));
        let mut child = Command::new("true").spawn().unwrap();
        let gone = i64::from(child.id());
        child.wait().unwrap();
        assert!(!native_process_executing(gone), "a missing process");
        assert!(native_process_executing(i64::from(std::process::id())));
    }

    #[test]
    fn dap_configuration_does_not_wait_for_launch_response() {
        let mut startup = DapStartup::default();
        assert!(startup.on_initialized());
        assert!(!startup.on_initialized());
        assert!(!startup.on_configuration_response());
        assert!(startup.on_launch_response());
        assert!(!startup.on_launch_response());

        let mut early_launch = DapStartup::default();
        assert!(!early_launch.on_launch_response());
        assert!(early_launch.on_initialized());
        assert!(early_launch.on_configuration_response());
        assert!(!early_launch.on_configuration_response());
    }

    #[test]
    fn parses_dap_frames_with_utf8_byte_lengths() {
        let body = r#"{"type":"event","event":"output","body":{"output":"λ"}}"#;
        let packet = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut reader = BufReader::new(packet.as_bytes());
        let value = read_message(&mut reader).unwrap().unwrap();
        assert_eq!(value["body"]["output"], "λ");
        assert!(read_message(&mut reader).unwrap().is_none());
    }

    #[test]
    fn native_hold_receipt_preserves_failed_threads_for_recovery() {
        assert_eq!(parse_native_ids("CRAIDD_HOLDS:101,202;FAILED:303\n", "CRAIDD_HOLDS:").unwrap(),
            (vec![101, 202], vec![303]));
        assert!(parse_native_ids("CRAIDD_HOLDS:101;FAILED:broken", "CRAIDD_HOLDS:").is_err());
        assert!(parse_native_ids("thread list output", "CRAIDD_HOLDS:").is_err());
        assert!(parse_native_ids("CRAIDD_HOLDS:-1;FAILED:", "CRAIDD_HOLDS:").is_err());
    }

    #[test]
    fn interrupted_lldb_step_plan_is_discarded_before_hold_release() {
        let interrupted = "thread #1: tid = 0x48e2d:\n  Active plan stack:\n    Element 0: Base thread plan.\n    Element 1: Stepping over line syscall_cancel.S:56.\n  Completed plan stack:\n    Element 0: Single thread timeout, state(AsyncInterrupt)\n";
        let completed = "thread #2: tid = 0x48e2e:\n  Active plan stack:\n    Element 0: Base thread plan.\n  Completed plan stack:\n    Element 0: Stepping over line main.rs:21.\n";
        assert_eq!(active_native_plan_index(interrupted).unwrap(), Some(1));
        assert_eq!(active_native_plan_index(completed).unwrap(), None);
        assert!(active_native_plan_index("error: thread is running").is_err());
    }

    #[test]
    fn disassembly_and_missing_source_are_not_source_step_targets() {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join("experiments/lldb-native-thread-control/RustExclusiveStep/src/main.rs");
        assert!(debug_frame_has_source(&json!({"line":21,"source":{"path":source}})));
        assert!(!debug_frame_has_source(&json!({"line":15,"source":{"path":"/usr/lib/libc.so.6"}})));
        assert!(!debug_frame_has_source(&json!({"line":56,"source":{"path":"/usr/src/debug/missing/syscall_cancel.S"}})));
        assert!(!debug_frame_has_source(&json!({"line":0,"source":{"path":source}})));
    }

    #[test]
    fn queued_lldb_stop_for_held_worker_does_not_replace_selected_step_stop() {
        let mut step = NativeStepRequest { sequence: 7, thread_id: 3,
            phase: NativeStepPhase::Stepping, plan_index: None, held_ids: vec![1, 2], holds_known: true, failure: None };
        let old_step = json!({"body":{"reason":"step","threadId":2,"allThreadsStopped":true}});
        let old_breakpoint = json!({"body":{"reason":"breakpoint","threadId":2}});
        let target_step = json!({"body":{"reason":"step","threadId":3}});
        assert!(secondary_native_stop(&old_step, Some(&step), None));
        assert!(secondary_native_stop(&old_breakpoint, Some(&step), None));
        assert!(!secondary_native_stop(&target_step, Some(&step), None));
        assert!(!secondary_native_stop(&json!({"body":{"reason":"exception","threadId":2}}), Some(&step), None));
        assert!(!secondary_native_stop(&json!({"body":{"reason":"step","threadId":4}}), Some(&step), None),
            "a newly created thread was not in the confirmed hold set");
        step.phase = NativeStepPhase::Releasing;
        assert!(secondary_native_stop(&old_step, Some(&step), None));
        assert!(secondary_native_stop(&old_step, None, Some(&(3, vec![1, 2]))));
        assert!(!secondary_native_stop(&old_breakpoint, None, Some(&(3, vec![1, 2]))));
    }

    #[test]
    fn internal_hold_receipts_do_not_hide_debuggee_output() {
        assert!(native_receipt_output(&json!({"category":"console","output":"CRAIDD_HOLDS:1;FAILED:\n"})));
        assert!(native_receipt_output(&json!({"category":"console","output":"CRAIDD_RELEASE:1;FAILED:\n"})));
        assert!(!native_receipt_output(&json!({"category":"stdout","output":"CRAIDD_HOLDS:my app log\n"})));
        assert!(!native_receipt_output(&json!({"category":"console","output":"LLDB error: release failed\n"})));
    }

    #[test]
    fn native_cli_error_is_not_a_successful_dap_evaluate() {
        assert_eq!(native_eval_error(&json!({"success":true,"body":{"result":"error: Invalid thread ID 99\n"}})),
            Some("Invalid thread ID 99".into()));
        assert!(native_eval_error(&json!({"success":true,"body":{"result":""}})).is_none());
    }
}

/// Linked-session red breakpoint isolation against real processes: one Rust
/// CLI built once, run as two independent `lldb-dap` sessions (CS1, CS2) that
/// receive exactly what [`breakpoint_requests`] computes for each instance
/// from one shared solution breakpoint list.
#[cfg(test)]
mod linked_isolation_dap {
    use super::*;
    use std::fs;
    use std::io::{Read, Write};
    use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};

    // Breakpoints sit on plain statements: a `println!` line resolves to
    // several LLDB locations and would stop more than once per pass.
    const SOURCE: &str = "fn main() {
    let pid = std::process::id();
    let mut total = 0;
    for value in 1..=3 {
        total += value;
    }
    let done = total * 2;
    println!(\"pid={pid} total={total} done={done}\");
}
";
    const WAIT: Duration = Duration::from_secs(60);

    /// (program, canonical main.rs) for the CLI, built once per test binary.
    fn cli() -> &'static (PathBuf, String) {
        static BUILT: OnceLock<(PathBuf, String)> = OnceLock::new();
        BUILT.get_or_init(|| {
            let root = std::env::temp_dir().join(format!("craidd-linked-isolation-{}", std::process::id()));
            fs::create_dir_all(root.join("src")).unwrap();
            fs::write(root.join("Cargo.toml"), "[package]\nname = \"linked_isolation_cli\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[workspace]\n").unwrap();
            fs::write(root.join("src/main.rs"), SOURCE).unwrap();
            let status = Command::new("cargo").args(["build", "--quiet"]).current_dir(&root)
                .env_remove("CARGO_TARGET_DIR").status().expect("cargo is required");
            assert!(status.success(), "the Rust CLI fixture did not build");
            let source = root.join("src/main.rs").canonicalize().unwrap().to_string_lossy().into_owned();
            (root.join("target/debug/linked_isolation_cli"), source)
        })
    }

    #[derive(Debug, PartialEq)]
    enum Stop { At { line: u64, reason: String }, Exited(i64) }

    /// A minimal DAP client for one linked session's real debugger.
    struct Dap {
        name: &'static str,
        child: std::process::Child,
        stdin: std::process::ChildStdin,
        rx: Receiver<Value>,
        backlog: Vec<Value>,
        seq: u64,
        thread: i64,
        pid: Option<u64>,
        printed_pid: Option<u64>,
    }

    impl Drop for Dap {
        fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
    }

    impl Dap {
        fn launch(name: &'static str, instance: &str, points: &[Breakpoint]) -> Self {
            let (program, _) = cli();
            let mut child = Command::new(adapter_path("rust").expect("lldb-dap is required"))
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
            let stdin = child.stdin.take().unwrap();
            let mut stdout = BufReader::new(child.stdout.take().unwrap());
            let (tx, rx) = channel();
            thread::spawn(move || loop {
                let mut length = 0usize;
                loop {
                    let mut header = String::new();
                    if stdout.read_line(&mut header).unwrap_or(0) == 0 { return; }
                    let header = header.trim();
                    if header.is_empty() { break; }
                    if let Some(value) = header.strip_prefix("Content-Length:") { length = value.trim().parse().unwrap(); }
                }
                let mut body = vec![0; length];
                if stdout.read_exact(&mut body).is_err() { return; }
                if tx.send(serde_json::from_slice(&body).unwrap()).is_err() { return; }
            });
            let mut dap = Self { name, child, stdin, rx, backlog: vec![], seq: 0, thread: 0, pid: None, printed_pid: None };
            dap.call("initialize", json!({"clientID":"craidd-test","adapterID":"lldb-dap",
                "linesStartAt1":true,"columnsStartAt1":true,"pathFormat":"path"}));
            dap.send("launch", json!({"program":program,"cwd":program.parent().unwrap(),"stopOnEntry":false}));
            dap.event("initialized");
            dap.apply(points, instance, &HashSet::new());
            dap.call("configurationDone", json!({}));
            dap
        }

        /// Send the production per-instance `setBreakpoints` requests; returns their files.
        fn apply(&mut self, points: &[Breakpoint], instance: &str, previous: &HashSet<String>) -> HashSet<String> {
            let requests = breakpoint_requests(&[], points, &[instance.to_owned()], &[], previous);
            for (_, arguments) in &requests { self.call("setBreakpoints", arguments.clone()); }
            requests.into_iter().map(|(file, _)| file).collect()
        }

        fn send(&mut self, command: &str, arguments: Value) -> u64 {
            self.seq += 1;
            let body = json!({"seq":self.seq,"type":"request","command":command,"arguments":arguments}).to_string();
            write!(self.stdin, "Content-Length: {}\r\n\r\n{body}", body.len()).unwrap();
            self.stdin.flush().unwrap();
            self.seq
        }

        fn next(&mut self, matches: impl Fn(&Value) -> bool) -> Value {
            if let Some(index) = self.backlog.iter().position(&matches) { return self.backlog.remove(index); }
            let deadline = Instant::now() + WAIT;
            loop {
                let message = match self.rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(message) => message,
                    Err(RecvTimeoutError::Timeout) => panic!("{}: timed out; backlog {:?}", self.name, self.backlog),
                    Err(RecvTimeoutError::Disconnected) => panic!("{}: adapter closed; backlog {:?}", self.name, self.backlog),
                };
                if message["event"] == "process" { self.pid = message["body"]["systemProcessId"].as_u64(); }
                if message["event"] == "output" {
                    if let Some(pid) = message["body"]["output"].as_str().and_then(|text| text.split_whitespace().next()?.strip_prefix("pid=")) {
                        self.printed_pid = pid.parse().ok();
                    }
                }
                if matches(&message) { return message; }
                self.backlog.push(message);
            }
        }

        fn call(&mut self, command: &str, arguments: Value) -> Value {
            let seq = self.send(command, arguments);
            let response = self.next(|message| message["type"] == "response" && message["request_seq"] == seq);
            assert!(response["success"].as_bool().unwrap_or(false), "{}: {command} failed: {response}", self.name);
            response
        }

        fn event(&mut self, name: &str) -> Value { self.next(|message| message["event"] == name) }

        fn stop(&mut self) -> Stop {
            let message = self.next(|message| matches!(message["event"].as_str(), Some("stopped" | "exited" | "terminated")));
            if message["event"] != "stopped" {
                let code = if message["event"] == "exited" { message["body"]["exitCode"].as_i64().unwrap_or(-1) } else {
                    self.event("exited")["body"]["exitCode"].as_i64().unwrap_or(-1)
                };
                return Stop::Exited(code);
            }
            self.thread = message["body"]["threadId"].as_i64().unwrap();
            let frames = self.call("stackTrace", json!({"threadId":self.thread,"levels":1}));
            let frame = &frames["body"]["stackFrames"][0];
            assert_eq!(frame["source"]["path"].as_str().map(|path| fs::canonicalize(path).unwrap().to_string_lossy().into_owned()),
                Some(cli().1.clone()), "{}: stopped outside the fixture", self.name);
            Stop::At { line: frame["line"].as_u64().unwrap(), reason: message["body"]["reason"].as_str().unwrap_or("").into() }
        }

        fn resume(&mut self, command: &str) { let thread = self.thread; self.call(command, json!({"threadId":thread})); }

        /// Continue to every remaining stop and the exit, returning the stop lines.
        fn run_out(&mut self) -> Vec<u64> {
            let mut lines = vec![];
            loop {
                match self.stop() {
                    Stop::At { line, .. } => { lines.push(line); self.resume("continue"); }
                    Stop::Exited(code) => { assert_eq!(code, 0, "{}: abnormal exit", self.name); return lines; }
                }
            }
        }
    }

    fn red(line: u32, scope: &str, condition: Option<&str>) -> Breakpoint {
        Breakpoint { file: cli().1.clone(), line, scope: scope.into(), condition: condition.map(Into::into) }
    }

    fn breakpoint(line: u64) -> Stop { Stop::At { line, reason: "breakpoint".into() } }

    /// The 29 November report: a CS1-only red at main.rs:2 also paused CS2.
    #[test]
    #[ignore = "requires cargo and lldb-dap; builds and debugs a real Rust CLI twice"]
    fn cs1_only_breakpoint_never_pauses_cs2_and_processes_are_distinct() {
        let points = vec![red(2, "cs1", None)];
        let mut cs1 = Dap::launch("CS1", "cs1", &points);
        let mut cs2 = Dap::launch("CS2", "cs2", &points);
        assert_eq!(cs1.stop(), breakpoint(2));
        // CS2 runs to a normal exit while CS1 is still paused at its own breakpoint.
        assert_eq!(cs2.run_out(), Vec::<u64>::new());
        assert_eq!(cs1.call("threads", json!({}))["success"], true);
        cs1.resume("continue");
        assert_eq!(cs1.run_out(), Vec::<u64>::new());
        let (one, two) = (cs1.pid.expect("CS1 pid"), cs2.pid.expect("CS2 pid"));
        assert_ne!(one, two, "the two linked sessions must be distinct processes");
        assert_eq!(cs2.printed_pid, Some(two));
    }

    #[test]
    #[ignore = "requires cargo and lldb-dap; builds and debugs a real Rust CLI twice"]
    fn different_breakpoints_in_one_file_stay_with_their_sessions() {
        let points = vec![red(3, "cs1", None), red(7, "cs2", None)];
        let mut cs1 = Dap::launch("CS1", "cs1", &points);
        let mut cs2 = Dap::launch("CS2", "cs2", &points);
        assert_eq!(cs1.run_out(), vec![3]);
        assert_eq!(cs2.run_out(), vec![7]);
    }

    #[test]
    #[ignore = "requires cargo and lldb-dap; builds and debugs a real Rust CLI twice"]
    fn independent_definitions_on_one_line_keep_their_own_conditions() {
        let points = vec![red(5, "cs1", None), red(5, "cs2", Some("value == 2"))];
        let mut cs1 = Dap::launch("CS1", "cs1", &points);
        let mut cs2 = Dap::launch("CS2", "cs2", &points);
        assert_eq!(cs1.run_out(), vec![5, 5, 5]);
        assert_eq!(cs2.run_out(), vec![5]);
    }

    #[test]
    #[ignore = "requires cargo and lldb-dap; builds and debugs a real Rust CLI twice"]
    fn all_instances_breakpoint_pauses_both_alongside_private_ones() {
        let points = vec![red(3, ALL, None), red(7, "cs1", None)];
        let mut cs1 = Dap::launch("CS1", "cs1", &points);
        let mut cs2 = Dap::launch("CS2", "cs2", &points);
        assert_eq!(cs1.run_out(), vec![3, 7]);
        assert_eq!(cs2.run_out(), vec![3]);
    }

    #[test]
    #[ignore = "requires cargo and lldb-dap; builds and debugs a real Rust CLI twice"]
    fn step_and_continue_address_only_their_session() {
        let points = vec![red(2, "cs1", None), red(2, "cs2", None)];
        let mut cs1 = Dap::launch("CS1", "cs1", &points);
        let mut cs2 = Dap::launch("CS2", "cs2", &points);
        assert_eq!(cs1.stop(), breakpoint(2));
        assert_eq!(cs2.stop(), breakpoint(2));
        cs1.resume("next");
        assert_eq!(cs1.stop(), Stop::At { line: 3, reason: "step".into() });
        // CS2 is still at line 2: stepping CS1 did not move it.
        let frames = cs2.call("stackTrace", json!({"threadId":cs2.thread,"levels":1}));
        assert_eq!(frames["body"]["stackFrames"][0]["line"], 2);
        cs2.resume("continue");
        assert_eq!(cs2.run_out(), Vec::<u64>::new());
        cs1.resume("continue");
        assert_eq!(cs1.run_out(), Vec::<u64>::new());
    }

    /// A live store change (another session adds its own red) reaches every
    /// running debugger of the solution, but arms only in its owner.
    #[test]
    #[ignore = "requires cargo and lldb-dap; builds and debugs a real Rust CLI twice"]
    fn live_update_for_cs2_does_not_arm_in_running_cs1() {
        let before = vec![red(2, "cs1", None), red(2, "cs2", None)];
        let mut cs1 = Dap::launch("CS1", "cs1", &before);
        let mut cs2 = Dap::launch("CS2", "cs2", &before);
        assert_eq!(cs1.stop(), breakpoint(2));
        assert_eq!(cs2.stop(), breakpoint(2));
        let after = vec![red(2, "cs1", None), red(2, "cs2", None), red(7, "cs2", None)];
        let files = HashSet::from([cli().1.clone()]);
        cs1.apply(&after, "cs1", &files);
        cs2.apply(&after, "cs2", &files);
        cs1.resume("continue");
        cs2.resume("continue");
        assert_eq!(cs1.run_out(), Vec::<u64>::new());
        assert_eq!(cs2.run_out(), vec![7]);
    }

    const ALL: &str = super::super::breakpoints::ALL_INSTANCES;
}
