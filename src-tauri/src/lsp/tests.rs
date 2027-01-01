//! Session, registry and lifecycle tests against the scripted fake server.
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::adapter::{ServerContext, ToolRef};
use super::delivery::{Delivered, Phase};
use super::fake_server;
use super::protocol::{LogSource, Outcome};
use super::registry::{LaunchDecision, LspRegistry};
use super::session::{LaunchSpec, Limits, RequestError, SendError, Session};

const WAIT: Duration = Duration::from_secs(10);

fn limits() -> Limits {
    Limits { initialize_timeout: Duration::from_secs(2), shutdown_wait: Duration::from_millis(500),
        exit_wait: Duration::from_millis(500), ..Limits::default() }
}

fn spec(script: &str) -> LaunchSpec {
    let (program, args, env) = fake_server::command(script);
    LaunchSpec { program, args, env, runs_nothing_else: false, cwd: std::env::temp_dir(), root_uri: "file:///ws".into(), workspace_name: "ws".into(),
        init_options: json!({"cargo": {"targetDir": true}}), configuration: json!({"rust-analyzer": {"cargo": {"targetDir": true}}}),
        lazy_additional_edits: false, edits_code: false, experimental: json!({}), reload_method: Some("rust-analyzer/reloadWorkspace".into()) }
}

fn start(script: &str) -> Session { Session::start(spec(script), limits(), 1) }

fn ready(script: &str) -> Session {
    let session = start(script);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready || s.phase.is_terminal()));
    assert_eq!(session.status().phase, Phase::Ready, "{:?}", session.status().terminal_reason);
    session
}

fn alive(pid: i32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()
        .and_then(|stat| stat.rfind(')').map(|end| !stat[end + 2..].starts_with('Z')))
        .unwrap_or(false)
}

fn eventually(mut condition: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + WAIT;
    while Instant::now() < deadline {
        if condition() { return true; }
        std::thread::sleep(Duration::from_millis(20));
    }
    condition()
}

fn log_text(session: &Session, prefix: &str) -> Option<String> {
    session.logs().0.into_iter().find(|line| line.text.starts_with(prefix)).map(|line| line.text)
}

/// The invariants every terminal cause must leave behind.
fn assert_clean_end(session: &Session, phase: Phase, reason: &str) {
    assert!(session.wait_until(WAIT, |s| s.phase.is_terminal()), "never terminal (expected {reason:?}): {:?}", session.status().phase);
    let status = session.status();
    assert_eq!(status.phase, phase, "reason: {:?}", status.terminal_reason);
    assert!(status.terminal_reason.as_deref().unwrap_or("").contains(reason), "reason {:?} lacks {reason:?}", status.terminal_reason);
    // `terminate()` publishes the terminal phase first (so new requests are refused at once) and then resolves the
    // pending table, discards the snapshots and empties the document table. A reader that saw the phase can
    // therefore catch those steps a few microseconds from done, so wait for them, bounded, instead of asserting
    // the instant the phase is visible. No caller is ever left waiting: they are woken by step 2, not by the phase.
    assert!(eventually(|| session.pending_len() == 0), "no pending entry left, left {}", session.pending_len());
    assert!(eventually(|| session.snapshot_keys() == 0), "no class S entry left, left {}", session.snapshot_keys());
    assert!(eventually(|| session.torn_down() && session.live_threads() == 0 && !session.has_writer()),
        "threads remain: {}, writer held: {}", session.live_threads(), session.has_writer());
    if let Some(pid) = session.pid() { assert!(eventually(|| !alive(pid)), "server {pid} still alive"); }
    // A second cause changes nothing.
    let before = session.counters().later_terminal_causes;
    assert!(!session.terminate(Phase::Failed, "second cause"));
    assert_eq!(session.status().phase, phase);
    assert_eq!(session.counters().later_terminal_causes, before + 1);
}

#[test]
fn handshake_validates_capabilities_and_stop_is_graceful() {
    let session = ready("");
    let caps = session.caps().unwrap();
    assert!(caps.completion.as_ref().is_some_and(|c| c.resolve && c.trigger_characters == [":", ".", "'"]));
    assert!(log_text(&session, "[lsp] ready after").is_some_and(|line| line.contains("sync Incremental")));
    assert_eq!(session.request("test/echo", json!({"x": "λ"}), WAIT), Ok(Outcome::Result(json!({"x": "λ"}))));
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    assert_eq!(session.request("test/echo", json!(1), WAIT), Err(RequestError::NotReady));
}

#[test]
fn server_requests_are_answered_by_the_backend_alone() {
    let session = ready("asks");
    // Nobody consumes deliveries in this test: answers must not depend on it.
    assert!(eventually(|| log_text(&session, "replies ").is_some()));
    let replies: Vec<Value> = serde_json::from_str(log_text(&session, "replies ").unwrap().trim_start_matches("replies ")).unwrap();
    let by_id = |id: Value| replies.iter().find(|r| r["id"] == id).unwrap().clone();
    assert_eq!(by_id(json!(1001))["result"], Value::Null);
    assert_eq!(by_id(json!("c1"))["result"], json!([{"targetDir": true}, null, {"rust-analyzer": {"cargo": {"targetDir": true}}}]));
    assert_eq!(by_id(json!(1002))["result"], json!([{"uri": "file:///ws", "name": "ws"}]));
    assert!(by_id(json!(1003)).get("error").is_some(), "registration is refused, never acknowledged as success");
    assert_eq!(by_id(json!(1004))["result"], Value::Null);
    assert_eq!(by_id(json!(1005))["error"]["code"], -32601);
    let counters = session.counters();
    assert_eq!((counters.server_requests, counters.capability_gaps, counters.notices), (6, 1, 1));
    assert!(session.logs().0.iter().any(|l| l.source == LogSource::Show && l.text == "pick one"));
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn a_server_that_refuses_null_params_still_stops_gracefully() {
    // Long waits: a refused `shutdown` or `exit` would use one up and be plain to see.
    let waits = Limits { shutdown_wait: Duration::from_secs(6), exit_wait: Duration::from_secs(6), ..limits() };
    let session = Session::start(spec("strict_params"), waits, 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    let started = Instant::now();
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    assert!(started.elapsed() < Duration::from_secs(5), "took {:?}", started.elapsed());
}

#[test]
fn the_settings_registration_is_accepted_and_any_other_refused() {
    let session = ready("registers");
    let replied = |id: &str| session.logs().0.into_iter().find(|l| l.text.starts_with("reply ") && l.text.contains(id)).map(|l| l.text);
    assert!(eventually(|| replied("2001").is_some() && replied("2002").is_some()));
    assert_eq!(replied("2001").unwrap(), r#"reply {"id":2001,"jsonrpc":"2.0","result":null}"#);
    assert!(replied("2002").unwrap().contains("error"));
    assert_eq!(session.counters().capability_gaps, 1);
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

const RUST_REPLY: &str = r#"reply {"id":3001,"jsonrpc":"2.0","result":[{"cargo":{"targetDir":true},"files":{"watcher":"server"}},{"targetDir":true},null,{"rust-analyzer":{"cargo":{"targetDir":true},"files":{"watcher":"server"}}}]}"#;

/// The bytes each server receives for its settings, frozen from the code before Stage 4 split settings from init
/// options. A change here is a change to what rust-analyzer or clangd is told.
#[test]
fn stage_4_rust_analyzer_and_clangd_settings_replies_are_unchanged() {
    let reply = |context: ServerContext, sections: &str| {
        let own = context.own_launch_spec();
        let mut spec = spec(&format!("configuration={sections}"));
        (spec.configuration, spec.root_uri, spec.init_options) = (own.configuration, own.root_uri, own.init_options);
        let session = Session::start(spec, limits(), 1);
        assert!(eventually(|| log_text(&session, "reply ").is_some()));
        let text = log_text(&session, "reply ").unwrap();
        session.stop();
        assert_clean_end(&session, Phase::Exited, "stopped");
        text
    };
    let context = |section: &'static str, init_options: Value| ServerContext {
        implementation: ToolRef { path: "/s".into(), version: "1".into() }, args: vec![], root: "/ws".into(), projects: vec![], init_options,
        settings: None, env: vec![], runs_nothing_else: false, lsp_language_id: "x", section, experimental: Value::Null, reload_method: None, manifests: None,
        notes: vec![], launch_lines: vec![], provisional: None, owned_accept_key: None, edits_code: false, diagnostic_notes: vec![], watch: None };
    assert_eq!(reply(context("rust-analyzer", super::rust_adapter::default_init_options()), "rust-analyzer+rust-analyzer.cargo+typescript+*"), RUST_REPLY);
    assert_eq!(reply(context("clangd", json!({})), "clangd+rust-analyzer+*"), r#"reply {"id":3001,"jsonrpc":"2.0","result":[{},null,{"clangd":{}}]}"#);
}

#[test]
fn a_stalled_consumer_never_stalls_the_server_or_loses_replaceable_state() {
    let session = ready("flood=4000");
    // No batch is taken while the server floods; the reader must keep draining.
    assert!(eventually(|| log_text(&session, "flood done").is_some()), "server blocked on a full pipe");
    assert_eq!(session.request("test/echo", json!("after flood"), WAIT), Ok(Outcome::Result(json!("after flood"))));
    assert!(session.snapshot_keys() <= 3 + 1000, "bounded by distinct keys, not messages");
    let (_, dropped) = session.logs();
    assert!(dropped > 0, "log drops are counted");
    // The consumer resumes: drain everything with bounded, acknowledged batches.
    let mut delivered = vec![];
    while let Some(batch) = session.take_batch(256, 1 << 20) {
        if batch.is_empty() { break; }
        delivered.extend(batch);
        assert!(session.take_batch(256, 1 << 20).is_none(), "next batch waits for the acknowledgement");
        session.ack_batch();
    }
    let last = |uri: &str| delivered.iter().rev().find_map(|d| match d {
        Delivered::Diagnostics { uri: u, diagnostics, .. } if u == uri => Some(diagnostics.clone()), _ => None });
    assert_eq!(last("file:///f0.rs"), Some(vec![]), "the clearing set is delivered");
    assert_eq!(last("file:///f1.rs"), Some(vec![json!({"message": "d3997"})]));
    assert_eq!(last("file:///f2.rs"), Some(vec![json!({"message": "d3998"})]));
    let ended = delivered.iter().filter(|d| matches!(d, Delivered::ProgressEnd { .. } | Delivered::ProgressCompleted { .. })).count();
    assert_eq!(ended, 1000, "every progress end is delivered");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    assert!(session.status().phase.is_terminal(), "the terminal phase is pullable after the stall");
}

#[test]
fn cancellation_wakes_the_caller_and_drops_the_late_reply() {
    let session = ready("");
    let request = session.begin_request("test/late", Value::Null).unwrap();
    session.cancel(request.id);
    assert_eq!(session.pending_len(), 1, "kept until the server replies");
    assert!(eventually(|| session.pending_stats().dropped_cancelled == 1));
    assert_eq!(session.pending_len(), 0);
    // A request that never gets a reply times out to no result and is cancelled.
    assert_eq!(session.request("test/never", Value::Null, Duration::from_millis(100)), Ok(Outcome::NoResult));
    assert_eq!(session.pending_len(), 1);
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn bad_bodies_are_skipped_until_the_bound_then_fail() {
    let session = ready("");
    for _ in 0..3 { session.notify("test/bad_body", Value::Null).unwrap(); }
    assert_eq!(session.request("test/echo", json!(1), WAIT), Ok(Outcome::Result(json!(1))), "still aligned and usable");
    assert_eq!(session.counters().bad_bodies, 3);
    session.notify("test/bad_body", Value::Null).unwrap();
    assert_clean_end(&session, Phase::Failed, "more than 3 invalid messages");
}

#[test]
fn a_reply_with_an_id_we_never_issued_is_ignored() {
    let session = ready("");
    session.notify("test/panic_body", Value::Null).unwrap();
    assert!(eventually(|| session.pending_stats().unknown == 1));
    assert_eq!(session.status().phase, Phase::Ready);
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn a_full_writer_refuses_requests_before_sync_and_is_never_silent() {
    let session = ready("stall_reads");
    let payload = "x".repeat(16 * 1024);
    let mut requests = 0;
    let busy = loop {
        match session.begin_request("test/echo", json!(payload)) {
            Ok(_) => requests += 1,
            Err(error) => break error,
        }
        assert!(requests < 10_000);
    };
    assert_eq!(busy, RequestError::Busy);
    assert!(requests <= limits().pending_cap);
    // Sync notifications may still use the reserve, until the queue is truly full.
    let mut admitted = 0;
    let full = loop {
        match session.notify("textDocument/didChange", json!(payload)) {
            Ok(()) => admitted += 1,
            Err(error) => break error,
        }
        assert!(admitted < 10_000);
    };
    assert_eq!(full, SendError::Full, "the caller is told, so it can mark the document desynced");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn a_server_that_ignores_shutdown_exit_and_term_is_still_removed_with_its_descendants() {
    let session = ready("child,ignore_shutdown,ignore_exit,ignore_term");
    assert!(eventually(|| log_text(&session, "child ").is_some()));
    let child: i32 = log_text(&session, "child ").unwrap().trim_start_matches("child ").parse().unwrap();
    let server = session.pid().unwrap();
    assert!(alive(child) && alive(server));
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    assert!(eventually(|| !alive(child)), "descendant {child} survived");
}

#[test]
fn every_terminal_cause_leaves_the_same_invariants() {
    // Spawn failure.
    let mut missing = spec("");
    missing.program = PathBuf::from("/nonexistent/language-server");
    let session = Session::start(missing, limits(), 1);
    assert_clean_end(&session, Phase::Failed, "Could not start");
    // Handshake timeout (process alive, initialize never answered).
    assert_clean_end(&start("silent_init"), Phase::Failed, "initialize timed out");
    // Initialize error and invalid capabilities.
    assert_clean_end(&start("init_error"), Phase::Failed, "initialize failed");
    assert_clean_end(&start("encoding=utf-8"), Phase::Failed, "position encoding");
    // Unexpected exit with a code, and with a signal; a waiting request resolves.
    let session = ready("stderr");
    let waiting = session.begin_request("test/never", Value::Null).unwrap();
    assert!(eventually(|| log_text(&session, "fake stderr line 4").is_some()));
    session.notify("test/crash", Value::Null).unwrap();
    assert_clean_end(&session, Phase::Crashed, "exited with code 3");
    assert!(session.status().terminal_reason.unwrap().contains("fake stderr line"), "last stderr lines are kept");
    assert!(session.logs().0.iter().any(|l| l.source == LogSource::Stderr), "the log ring survives the end");
    drop(waiting);
    let session = ready("");
    let waiting = session.begin_request("test/never", Value::Null).unwrap();
    session.notify("test/segv", Value::Null).unwrap();
    assert_clean_end(&session, Phase::Crashed, "SIGSEGV");
    drop(waiting);
    // Framing error.
    let session = ready("");
    session.notify("test/bad_framing", Value::Null).unwrap();
    assert_clean_end(&session, Phase::Failed, "framing error");
    // Thread panic.
    let session = ready("");
    session.spawn_tracked_for_test(|| panic!("injected"));
    assert_clean_end(&session, Phase::Crashed, "panicked");
    // Internal error.
    let session = ready("");
    session.terminate(Phase::Failed, "internal error");
    assert_clean_end(&session, Phase::Failed, "internal error");
    // Stop before initialization completes.
    let session = start("silent_init");
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Initializing));
    session.stop();
    assert_clean_end(&session, Phase::Exited, "before initialization");
}

fn context(script: &str, root: &str) -> ServerContext {
    let (program, args, env) = fake_server::command(script);
    ServerContext { implementation: ToolRef { path: program, version: "fake".into() }, args, root: root.into(),
        projects: vec![], init_options: json!({}), settings: None, env, runs_nothing_else: false, lsp_language_id: "rust", section: "rust-analyzer", experimental: json!({}), reload_method: None, manifests: None, notes: vec![], launch_lines: vec![], provisional: None, owned_accept_key: None, edits_code: false, diagnostic_notes: vec![], watch: None }
}

#[test]
fn registry_shares_one_server_per_identity_and_solution_close_stops_all() {
    let root = std::env::temp_dir();
    let registry = LspRegistry::new(limits());
    let LaunchDecision::Launch(first) = registry.revalidate_and_ensure(Ok(context("child", &root.to_string_lossy()))) else { panic!() };
    let LaunchDecision::Attach(same) = registry.revalidate_and_ensure(Ok(context("child", &root.to_string_lossy()))) else { panic!() };
    assert_eq!(first.pid(), same.pid());
    let other_root = root.join("..").canonicalize().unwrap();
    let LaunchDecision::Launch(_) = registry.revalidate_and_ensure(Ok(context("", &other_root.to_string_lossy()))) else { panic!() };
    assert_eq!(registry.len(), 2);
    assert!(matches!(registry.revalidate_and_ensure(Err(super::adapter::ResolveNote("gone".into()))), LaunchDecision::Skip(_)));
    // Navigated-file bindings follow the session's life.
    let navigated = PathBuf::from("/home/u/.cargo/registry/src/x/lib.rs");
    registry.bind_navigated(&navigated, context("child", &root.to_string_lossy()).identity());
    assert!(first.wait_until(WAIT, |s| s.phase == Phase::Ready));
    assert!(registry.binding(&navigated).is_some());
    assert!(eventually(|| log_text(&first, "child ").is_some()));
    let child: i32 = log_text(&first, "child ").unwrap().trim_start_matches("child ").parse().unwrap();
    let stopped = registry.stop_all();
    assert_eq!(stopped.len(), 2);
    for session in &stopped { assert_clean_end(session, Phase::Exited, "stop"); }
    assert!(eventually(|| !alive(child)), "descendant survived solution close");
    assert!(registry.binding(&navigated).is_none());
    assert!(matches!(registry.revalidate_and_ensure(Ok(context("", &root.to_string_lossy()))), LaunchDecision::Skip("solution is closing")));
}

#[test]
fn a_dead_session_is_not_restarted_automatically() {
    let root = std::env::temp_dir().to_string_lossy().into_owned();
    let registry = LspRegistry::new(limits());
    let LaunchDecision::Launch(session) = registry.revalidate_and_ensure(Ok(context("", &root))) else { panic!() };
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    session.notify("test/crash", Value::Null).unwrap();
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Crashed));
    let LaunchDecision::Attach(dead) = registry.revalidate_and_ensure(Ok(context("", &root))) else { panic!("restarted on its own") };
    assert_eq!(dead.status().phase, Phase::Crashed);
    let LaunchDecision::Launch(fresh) = registry.restart(context("", &root)) else { panic!() };
    assert!(fresh.wait_until(WAIT, |s| s.phase == Phase::Ready));
    for session in registry.stop_all() { assert_clean_end(&session, Phase::Exited, "stop"); }
}

// ---- Stage 1b: documents, pull diagnostics, refresh, health, delivery ----

fn replies(session: &Session) -> Vec<Value> {
    session.logs().0.iter().filter_map(|l| l.text.strip_prefix("reply ")).map(|t| serde_json::from_str(t).unwrap()).collect()
}

fn server_text(session: &Session, uri: &str) -> Value {
    match session.request("test/text", json!({"uri": uri}), WAIT) { Ok(Outcome::Result(value)) => value, other => panic!("{other:?}") }
}

fn drain(session: &Session) -> Vec<super::session::Batch> {
    let mut batches = vec![];
    while let Some(batch) = session.next_batch(256, 1 << 20, 1000) { batches.push(batch); session.ack_batch(); }
    batches
}

const DOC: &str = "file:///ws/src/main.rs";

#[test]
fn f2_refresh_is_answered_null_once_each_and_moves_the_counter_only_with_pull() {
    // Pull enabled; nobody consumes deliveries (stalled consumer).
    // Asked for once the session is ready: Craidd sends `initialized` just
    // before that, and what a server sends in between is not counted.
    let session = ready("pull");
    session.notify("test/refresh", json!({"count": 5})).unwrap();
    assert!(eventually(|| replies(&session).len() == 5));
    for (n, reply) in replies(&session).iter().enumerate() {
        assert_eq!(reply["id"], json!(format!("r{n}")), "string ids are echoed verbatim");
        assert_eq!(reply["result"], Value::Null);
        assert!(reply.get("error").is_none(), "never an error");
    }
    assert!(session.wait_until(WAIT, |s| s.refresh == 5));
    assert_eq!(session.counters().refreshes, 5);
    session.stop();
    // Pull disabled: still answered null, the counter never moves.
    let session = ready("");
    session.notify("test/refresh", json!({"count": 3})).unwrap();
    assert!(eventually(|| replies(&session).len() == 3));
    assert!(replies(&session).iter().all(|r| r["result"] == Value::Null && r.get("error").is_none()));
    assert_eq!(session.status().refresh, 0);
    assert!(session.begin_pull(DOC, None).is_err(), "no pull for a server without diagnosticProvider");
    session.stop();
}

/// Nothing is lost: a refresh asks for results again, and none can have been
/// asked for before the session is ready.
#[test]
fn a_refresh_before_the_session_is_ready_is_answered_and_not_counted() {
    let waiting = start("silent_init,pull");
    assert!(waiting.wait_until(WAIT, |s| s.phase == Phase::Initializing));
    assert!(matches!(waiting.begin_pull(DOC, None), Err(super::session::PullError::Disabled)), "no pull before the session is ready");
    waiting.stop();
    let session = ready("pull,early_refresh=3");
    assert!(eventually(|| replies(&session).len() == 3));
    assert!(replies(&session).iter().all(|r| r["result"] == Value::Null && r.get("error").is_none()));
    assert_eq!(session.status().refresh, 0);
    session.stop();
}

#[test]
fn f3_show_message_request_before_initialize_reply_is_answered_once() {
    let session = ready("early_ask");
    assert!(eventually(|| replies(&session).iter().any(|r| r["id"] == "early")));
    let early: Vec<Value> = replies(&session).into_iter().filter(|r| r["id"] == "early").collect();
    assert_eq!(early.len(), 1);
    assert_eq!(early[0]["result"], Value::Null);
    assert!(session.logs().0.iter().any(|l| l.source == LogSource::Show && l.text == "early" && l.severity == 3), "no type → severity 3");
    session.stop();
}

#[test]
fn server_health_updates_the_status_record_without_changing_the_phase() {
    let session = ready("serverstatus");
    assert!(eventually(|| log_text(&session, "status sent").is_some()));
    assert!(session.wait_until(WAIT, |s| s.health.as_ref().is_some_and(|h| h.health == "error")));
    let status = session.status();
    assert_eq!(status.phase, Phase::Ready, "health is separate from the phase");
    let message = status.health.unwrap().message.unwrap();
    assert!(message.len() <= super::protocol::HEALTH_MESSAGE_BYTES + 3, "bounded: {}", message.len());
    assert_eq!(session.counters().malformed_health, 1, "unknown health is ignored and logged");
    assert!(log_text(&session, "[lsp] ignored server status").is_some());
    assert!(log_text(&session, "[lsp] server status warning: Failed spawning proc-macro server").is_some());
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

fn pull(session: &Session, previous: Option<&str>) -> Outcome {
    let request = session.begin_pull(DOC, previous).unwrap();
    request_outcome(request)
}

fn request_outcome(request: super::session::PendingRequest) -> Outcome { request.wait(WAIT) }

#[test]
fn documents_sync_through_the_session_and_pull_reports_follow_result_ids() {
    let session = ready("pull");
    let open = session.open_document(DOC, "rust", "fn main() {}\n").unwrap();
    assert_eq!(server_text(&session, DOC)["text"], "fn main() {}\n");
    // An incremental change in UTF-16 units after a non-BMP character.
    let change = json!({"range": {"start": {"line": 0, "character": 11}, "end": {"line": 0, "character": 11}}, "text": " /*😀*/ bad()"});
    let view = session.change_document(DOC, open.epoch, vec![change]).unwrap();
    assert_eq!(view.version, 2);
    let change = json!({"range": {"start": {"line": 0, "character": 15}, "end": {"line": 0, "character": 15}}, "text": "!"});
    session.change_document(DOC, open.epoch, vec![change]).unwrap();
    assert_eq!(server_text(&session, DOC)["text"], "fn main() { /*😀!*/ bad()}\n");
    let Outcome::Result(first) = pull(&session, None) else { panic!() };
    assert_eq!(first["kind"], "full");
    assert_eq!(first["items"].as_array().unwrap().len(), 1);
    let result_id = first["resultId"].as_str().unwrap().to_string();
    let Outcome::Result(second) = pull(&session, Some(&result_id)) else { panic!() };
    assert_eq!(second["kind"], "unchanged", "previousResultId is sent and honoured");
    session.save_document(DOC, "").unwrap();
    assert_eq!(server_text(&session, DOC)["saves"], 1);
    session.close_document(DOC).unwrap();
    assert_eq!(server_text(&session, DOC)["text"], Value::Null);
    assert!(matches!(session.begin_pull(DOC, None), Err(super::session::PullError::NotSynced)), "closed documents are not pulled");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn a_server_cancelled_pull_with_retrigger_data_is_reported_as_retrigger() {
    let session = ready("pull,retrigger");
    session.open_document(DOC, "rust", "x").unwrap();
    assert_eq!(pull(&session, None), Outcome::Retrigger);
    session.stop();
}

#[test]
fn session_death_resolves_pending_pulls_and_empties_the_document_table() {
    let session = ready("pull");
    session.open_document(DOC, "rust", "x").unwrap();
    let never = session.begin_request("test/never", json!({})).unwrap();
    session.request("test/crash", json!({}), Duration::from_millis(100)).ok();
    assert_eq!(never.wait(WAIT), Outcome::NoResult);
    assert_clean_end(&session, Phase::Crashed, "exited with code 3");
    assert!(session.document(DOC).is_none());
    assert!(session.status().resync.is_empty());
}

#[test]
fn a_forced_writer_overflow_desyncs_then_resyncs_to_the_model_text_exactly_once() {
    let mut limits = limits();
    limits.writer_capacity = 8;
    limits.request_reserve = 2;
    limits.writer_low_water = 2;
    limits.resync_bound = Duration::from_millis(400);
    let session = Session::start(spec("pull,stall_after_open=1500"), limits, 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    let open = session.open_document(DOC, "rust", "").unwrap();
    // The server stops reading; changes fill the pipe and then the writer.
    let mut model = String::new();
    let mut epoch = open.epoch;
    let mut desynced = false;
    // Read before anything can be refused: on a busy machine the queue can overflow because our own writer thread is
    // late, not because the pipe is full. It then drains at once, and a count read later already includes the signal.
    let room = session.status().writer_room;
    for n in 0..400 {
        let piece = format!("{n:04}{}\n", "x".repeat(4096));
        let at = model.lines().count();
        model.push_str(&piece);
        let change = json!({"range": {"start": {"line": at, "character": 0}, "end": {"line": at, "character": 0}}, "text": piece});
        let view = session.change_document(DOC, epoch, vec![change]).unwrap();
        if view.sync != super::documents::DocState::Synced { desynced = true; epoch = view.epoch; break; }
    }
    assert!(desynced, "the writer never filled");
    assert_eq!(session.status().resync.iter().collect::<Vec<_>>(), vec![DOC]);
    // Edits while desynced are not queued.
    model.push_str("tail\n");
    let flagged = session.change_document(DOC, epoch, vec![json!({"text": "ignored"})]).unwrap();
    assert!(matches!(flagged.sync, super::documents::DocState::Desynced { changed: true, .. }));
    assert!(session.begin_pull(DOC, None).is_err(), "requests on a desynced document fail fast");
    assert!(session.wait_until(WAIT, |s| s.unresponsive), "the bound reports Unresponsive while the server is not reading");
    assert!(session.wait_until(WAIT, |s| s.writer_room > room), "the drain is signalled as an event");
    let synced = session.resync_document(DOC, &model).unwrap();
    assert_eq!(synced.sync, super::documents::DocState::Synced);
    assert_eq!(server_text(&session, DOC)["text"], Value::String(model.clone()), "server text equals model text");
    assert!(session.wait_until(WAIT, |s| !s.unresponsive && s.resync.is_empty()));
    let stats = session.document_stats();
    assert_eq!((stats.desyncs, stats.resyncs), (1, 1));
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn delivery_batches_are_acknowledged_and_carry_status_logs_and_fresh_pushes() {
    let session = ready("pull,flood=10");
    assert!(eventually(|| log_text(&session, "flood done").is_some()));
    let first = session.next_batch(256, 1 << 20, 1000).expect("a first batch");
    assert!(first.status.is_some(), "the first batch carries the status record");
    assert!(session.next_batch(256, 1 << 20, 1000).is_none(), "held until acknowledged");
    session.ack_batch();
    let rest = drain(&session);
    let logs: usize = std::iter::once(&first).chain(rest.iter()).map(|b| b.logs.len()).sum();
    assert!(logs >= 10, "log lines are delivered once each: {logs}");
    assert!(session.next_batch(256, 1 << 20, 1000).is_none(), "nothing new, nothing sent");
    session.stop();
}

#[test]
fn a_shown_windows_new_page_replaces_the_text_of_its_kept_server() {
    let session = ready("pull");
    session.open_document(DOC, "rust", "one bad\n").unwrap();
    session.open_document("file:///ws/src/util.rs", "rust", "old").unwrap();
    let old_reply = session.begin_request("test/never", json!({})).unwrap();
    session.take_over();
    assert_eq!(server_text(&session, "file:///ws/src/util.rs")["text"], Value::Null, "not opened by the new page: the disk is read");
    assert!(matches!(session.begin_pull(DOC, None), Err(super::session::PullError::NotSynced)), "no request before the new text");
    let view = session.open_document(DOC, "rust", "// added\none bad\ntwo bad\n").unwrap();
    assert_eq!((view.version, view.epoch), (2, 2));
    assert_eq!(server_text(&session, DOC)["text"], "// added\none bad\ntwo bad\n");
    let Outcome::Result(report) = pull(&session, None) else { panic!() };
    assert_eq!(report["items"].as_array().unwrap().len(), 2);
    session.cancel(old_reply.id);
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn a_push_older_than_the_documents_version_is_dropped() {
    let session = ready("push_stale");
    session.open_document(DOC, "rust", "a").unwrap();
    session.change_document(DOC, 1, vec![json!({"text": "b"})]).unwrap();
    assert!(eventually(|| log_text(&session, "pushed stale").is_some()));
    let events: Vec<Delivered> = drain(&session).into_iter().flat_map(|b| b.events).collect();
    assert!(!events.iter().any(|e| matches!(e, Delivered::Diagnostics { uri, .. } if uri == DOC)), "{events:?}");
    assert_eq!(session.counters().stale_pushes, 1);
    session.stop();
}

#[test]
fn a_server_that_may_run_nothing_else_cannot_hand_over_to_another_program() {
    // The fake's command is a shell that starts the test program in its place.
    let mut limited = spec("");
    limited.runs_nothing_else = true;
    let session = Session::start(limited, limits(), 1);
    assert!(session.wait_until(WAIT, |s| s.phase.is_terminal()));
    assert_ne!(session.status().phase, Phase::Exited, "{:?}", session.status().terminal_reason);
    ready("").stop();
}

#[test]
fn a_wrapper_script_that_may_run_nothing_else_is_not_started_and_says_why() {
    let script = std::env::temp_dir().join(format!("craidd-wrapper-{}", std::process::id()));
    std::fs::write(&script, format!("#!/bin/sh\n{}", "# a wrapper\n".repeat(20))).unwrap();
    let mut wrapped = spec("");
    (wrapped.program, wrapped.runs_nothing_else) = (script.clone(), true);
    let session = Session::start(wrapped, limits(), 1);
    assert!(session.wait_until(WAIT, |s| s.phase.is_terminal()));
    let _ = std::fs::remove_file(&script);
    let status = session.status();
    assert_eq!(status.phase, Phase::Failed);
    assert!(status.terminal_reason.as_ref().is_some_and(|why| why.contains("script") && why.contains("Toolchain")), "{:?}", status.terminal_reason);
}

fn status_spec(script: &str) -> LaunchSpec {
    let mut spec = spec(script);
    spec.experimental = json!({"serverStatusNotification": true});
    spec
}

#[test]
fn v24_pulls_wait_for_the_workspace_to_report_ready() {
    let session = Session::start(status_spec("pull,loading"), limits(), 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    assert_eq!(session.status().workspace_ready, Some(false));
    session.open_document(DOC, "rust", "bad()").unwrap();
    assert!(matches!(session.begin_pull(DOC, None), Err(super::session::PullError::NotReady)),
        "an empty report before readiness proves nothing, so none is requested");
    // Quiescent with health error: the workspace did not load; still not ready.
    session.notify("test/quiesce_error", json!({})).unwrap();
    assert!(session.wait_until(WAIT, |s| s.health.as_ref().is_some_and(|h| h.health == "error")));
    assert_eq!(session.status().workspace_ready, Some(false));
    session.notify("test/quiesce", json!({})).unwrap();
    assert!(session.wait_until(WAIT, |s| s.workspace_ready == Some(true)));
    let Outcome::Result(report) = pull(&session, None) else { panic!() };
    assert_eq!(report["items"].as_array().unwrap().len(), 1);
    // A workspace reload re-arms the gate until the next ready report.
    assert!(session.reload_workspace("Cargo.toml changed"));
    assert!(session.wait_until(WAIT, |s| s.workspace_ready == Some(false)));
    assert!(matches!(session.begin_pull(DOC, None), Err(super::session::PullError::NotReady)));
    session.notify("test/quiesce", json!({})).unwrap();
    assert!(session.wait_until(WAIT, |s| s.workspace_ready == Some(true)));
    session.stop();
    // A server that reports no status is never gated.
    let plain = ready("pull");
    assert_eq!(plain.status().workspace_ready, None);
    plain.open_document(DOC, "rust", "x").unwrap();
    assert!(plain.begin_pull(DOC, None).is_ok());
    plain.stop();
}

#[test]
fn a_newer_pull_cancels_the_documents_in_flight_pull() {
    let session = ready("pull");
    session.open_document(DOC, "rust", "x").unwrap();
    let first = session.begin_pull(DOC, None).unwrap();
    let second = session.begin_pull(DOC, None).unwrap();
    assert_eq!(first.wait(WAIT), Outcome::NoResult, "the older pull is cancelled");
    assert!(matches!(second.wait(WAIT), Outcome::Result(_)));
    session.stop();
}

#[test]
fn v27_workspace_reloads_are_coalesced() {
    let session = ready("");
    assert!(session.reload_workspace("Cargo.toml changed"));
    for _ in 0..5 { assert!(session.reload_workspace("Cargo.toml changed again")); }
    assert!(eventually(|| log_text(&session, "reload 2").is_some()));
    std::thread::sleep(Duration::from_millis(800));
    assert!(log_text(&session, "reload 3").is_none(), "six requests in a burst send two reloads, never more");
    assert_eq!(session.status().reloads, 2);
    assert!(eventually(|| { let ok = session.reload_workspace("later"); ok }) && eventually(|| log_text(&session, "reload 3").is_some()),
        "after the burst settles, a new change reloads again");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

/// Opt-in smoke test against an installed rust-analyzer (skips cleanly when
/// absent): `cargo test --lib real_rust_analyzer -- --ignored --nocapture`.
/// Prints the measured timings and facts for the Stage 1b record.
#[test]
#[ignore]
fn real_rust_analyzer_smoke() {
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::rust_adapter::RustAdapter;
    let which = |name: &str| std::process::Command::new("which").arg(name).output().ok()
        .filter(|o| o.status.success()).map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    let (Some(server), Some(cargo)) = (which("rust-analyzer"), which("cargo")) else { eprintln!("rust-analyzer or cargo absent: skipped"); return; };
    let version = String::from_utf8_lossy(&std::process::Command::new(&server).arg("--version").output().unwrap().stdout).trim().to_string();
    let dir = std::env::temp_dir().join(format!("craidd-ra-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let manifest = "[package]\nname = \"smoke\"\nversion = \"0.1.0\"\nedition = \"2021\"\n";
    std::fs::write(dir.join("Cargo.toml"), manifest).unwrap();
    let main = "mod util;\nfn main() { util::ok(1); }\n";
    std::fs::write(dir.join("src/main.rs"), main).unwrap();
    std::fs::write(dir.join("src/util.rs"), "pub fn ok() {}\n").unwrap();
    let tool = (server.clone(), version.clone());
    let adapter = RustAdapter::with(move || Ok(ToolRef { path: tool.0.clone(), version: tool.1.clone() }), move || Ok(cargo.clone()), Duration::from_secs(10));
    let project = ProjectRef { id: "smoke".into(), name: "smoke".into(), language: "rust".into(), folder: dir.clone(), solution_root: dir.clone(), build_dir: None, build_root: None, build_refused: None };
    let context = adapter.resolve(&project).unwrap();
    let started = Instant::now();
    let session = Session::start(context.launch_spec(adapter.configuration_section()), Limits::default(), 1);
    let long = Duration::from_secs(120);
    assert!(session.wait_until(long, |s| s.phase == Phase::Ready || s.phase.is_terminal()));
    assert_eq!(session.status().phase, Phase::Ready, "{:?}", session.status().terminal_reason);
    let ready_ms = started.elapsed().as_millis();
    let uri = super::adapter::file_uri(&dir.join("src/main.rs"));
    session.open_document(&uri, "rust", main).unwrap();
    let gated = matches!(session.begin_pull(&uri, None), Err(super::session::PullError::NotReady));
    // Ready by status, or (status-less, for example a tap that drops every serverStatus) by the fallback.
    assert!(session.wait_until(long, |s| s.workspace_ready == Some(true) || s.ready_fallback), "the gate never opened: {:?}", session.status());
    let quiescent_ms = started.elapsed().as_millis();
    let status_less = session.status().ready_fallback;
    if status_less { eprintln!("[smoke] status-less: no serverStatus arrived; fallback opened the gate after {quiescent_ms} ms"); }
    let first = session.begin_pull(&uri, None).unwrap().wait(long);
    let Outcome::Result(report) = &first else { panic!("pull: {first:?}") };
    let codes: Vec<String> = report["items"].as_array().unwrap().iter().map(|d| format!("{}:{}", d["source"], d["code"])).collect();
    assert!(codes.iter().any(|c| c.contains("E0061")), "pull reports the argument-count break: {codes:?}");
    let second = session.begin_pull(&uri, report["resultId"].as_str()).unwrap().wait(long);
    session.save_document(&uri, main).unwrap();
    let saved = Instant::now();
    let mut pushed = None;
    while pushed.is_none() && saved.elapsed() < long {
        if let Some(batch) = session.next_batch(256, 1 << 20, 1000) {
            for event in batch.events {
                if let Delivered::Diagnostics { uri: u, diagnostics, .. } = event {
                    if u == uri && !diagnostics.is_empty() { pushed = Some((saved.elapsed().as_millis(), diagnostics.iter().map(|d| d["source"].to_string()).collect::<Vec<_>>())); }
                }
            }
            session.ack_batch();
        } else { session.wait_for_delivery(Duration::from_millis(200)); }
    }
    // V27: break the manifest, then fix it; health recovers only after a reload.
    if status_less {
        eprintln!("[smoke] ready after {ready_ms} ms; gate opened by fallback after {quiescent_ms} ms; pull refused before: {gated}");
        eprintln!("[smoke] first pull: kind {} items {codes:?}; second pull: {second:?}; push after didSave: {pushed:?}", report["kind"]);
        eprintln!("[smoke] V27 part skipped: health is only reported through serverStatus");
        assert!(pushed.is_some());
        session.stop();
        assert_clean_end(&session, Phase::Exited, "stopped");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }
    std::fs::write(dir.join("Cargo.toml"), "[package\nname = \"smoke\"\n").unwrap();
    let broke = session.wait_until(Duration::from_secs(60), |s| s.health.as_ref().is_some_and(|h| h.health == "error"));
    let broken_message = session.status().health.and_then(|h| h.message);
    std::fs::write(dir.join("Cargo.toml"), manifest).unwrap();
    let recovered_alone = session.wait_until(Duration::from_secs(10), |s| s.health.as_ref().is_some_and(|h| h.health == "ok"));
    let reload_at = Instant::now();
    let reloaded = !recovered_alone && session.reload_workspace("Cargo.toml changed");
    let recovered = recovered_alone || session.wait_until(Duration::from_secs(60), |s| s.health.as_ref().is_some_and(|h| h.health == "ok"));
    eprintln!("[smoke] server: {version}");
    eprintln!("[smoke] ready after {ready_ms} ms; workspace quiescent after {quiescent_ms} ms; pull refused before readiness: {gated}");
    eprintln!("[smoke] first pull: kind {} resultId {:?} items {codes:?}", report["kind"], report["resultId"]);
    eprintln!("[smoke] second pull with previousResultId: {second:?}");
    eprintln!("[smoke] push after didSave: {pushed:?}");
    eprintln!("[smoke] broken manifest -> health error: {broke} ({broken_message:?}); recovered without reload in 10 s: {recovered_alone}; reload sent: {reloaded}; recovered: {recovered} ({} ms after reload)", reload_at.elapsed().as_millis());
    eprintln!("[smoke] refreshes answered: {}, reloads: {}", session.counters().refreshes, session.status().reloads);
    assert!(pushed.is_some(), "cargo check pushes after didSave");
    assert!(recovered, "health returns to ok after the manifest is fixed");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    let _ = std::fs::remove_dir_all(&dir);
}

/// V27 variant: the session starts with a broken manifest that is fixed later.
#[test]
#[ignore]
fn real_rust_analyzer_broken_at_start_recovers_through_reload() {
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::rust_adapter::RustAdapter;
    let which = |name: &str| std::process::Command::new("which").arg(name).output().ok()
        .filter(|o| o.status.success()).map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    let (Some(server), Some(cargo)) = (which("rust-analyzer"), which("cargo")) else { eprintln!("absent: skipped"); return; };
    let dir = std::env::temp_dir().join(format!("craidd-ra-broken-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("Cargo.toml"), "[package\nname = \"smoke\"\n").unwrap();
    std::fs::write(dir.join("src/main.rs"), "fn main() {}\n").unwrap();
    let adapter = RustAdapter::with(move || Ok(ToolRef { path: server.clone(), version: "installed".into() }), move || Ok(cargo.clone()), Duration::from_secs(10));
    let project = ProjectRef { id: "b".into(), name: "b".into(), language: "rust".into(), folder: dir.clone(), solution_root: dir.clone(), build_dir: None, build_root: None, build_refused: None };
    let session = Session::start(adapter.resolve(&project).unwrap().launch_spec("rust-analyzer"), Limits::default(), 1);
    assert!(session.wait_until(Duration::from_secs(60), |s| s.phase == Phase::Ready));
    let broke = session.wait_until(Duration::from_secs(60), |s| s.health.as_ref().is_some_and(|h| h.health == "error") || s.ready_fallback);
    if session.status().ready_fallback {
        eprintln!("[broken-start] status-less: no serverStatus within the fallback bound; V27 needs health, skipped");
        session.stop();
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }
    std::fs::write(dir.join("Cargo.toml"), "[package]\nname = \"smoke\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
    let alone = session.wait_until(Duration::from_secs(15), |s| s.health.as_ref().is_some_and(|h| h.health == "ok"));
    let at = Instant::now();
    if !alone { assert!(session.reload_workspace("Cargo.toml changed")); }
    let recovered = alone || session.wait_until(Duration::from_secs(60), |s| s.health.as_ref().is_some_and(|h| h.health == "ok"));
    eprintln!("[broken-start] error at start: {broke}; recovered without reload in 15 s: {alone}; recovered after reload: {recovered} in {} ms; reloads {}",
        at.elapsed().as_millis(), session.status().reloads);
    assert!(recovered);
    session.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn v2_a_watch_limit_line_on_stderr_warns_on_the_chip_and_stays_in_output() {
    let session = ready("watch_limit");
    assert!(session.wait_until(WAIT, |s| s.watcher_warning.is_some()));
    let status = session.status();
    assert!(status.watcher_warning.as_deref().unwrap().contains("OS file watch limit reached."));
    assert_eq!(status.phase, Phase::Ready);
    assert!(status.health.is_none(), "health is untouched: the server reports nothing on the protocol");
    let lines = session.logs().0;
    assert!(lines.iter().any(|l| l.source == LogSource::Stderr && l.text.ends_with("WARN notify error: OS file watch limit reached.")),
        "the raw line is kept for Output");
    assert!(lines.iter().any(|l| l.text.ends_with("No path was found.")));
    session.stop();
    let quiet = ready("stderr");
    std::thread::sleep(Duration::from_millis(200));
    assert!(quiet.status().watcher_warning.is_none(), "ordinary stderr never warns");
    quiet.stop();
}

#[test]
fn decision_31_a_status_less_server_falls_back_after_the_bound() {
    let mut limits = limits();
    limits.ready_fallback = Duration::from_millis(600);
    // Declares the status notification; the fake never sends one.
    let session = Session::start(status_spec("pull"), limits.clone(), 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    session.open_document(DOC, "rust", "bad()").unwrap();
    assert!(matches!(session.begin_pull(DOC, None), Err(super::session::PullError::NotReady)), "before the timeout: no pull, so no early report");
    assert!(session.wait_until(WAIT, |s| s.ready_fallback), "suppression is bounded");
    assert!(log_text(&session, "[lsp] the server sent no workspace status").is_some(), "the log records it");
    assert!(matches!(pull(&session, None), Outcome::Result(_)), "after the timeout the gate is open");
    // A status arriving later switches gating to it: closed until it reports ready.
    session.notify("test/quiesce_error", json!({})).unwrap();
    assert!(session.wait_until(WAIT, |s| !s.ready_fallback && s.health.is_some()));
    assert!(matches!(session.begin_pull(DOC, None), Err(super::session::PullError::NotReady)));
    session.notify("test/quiesce", json!({})).unwrap();
    assert!(session.wait_until(WAIT, |s| s.workspace_ready == Some(true)));
    session.stop();
    // A server that sends status (still loading) is never treated as status-less.
    let loading = Session::start(status_spec("pull,loading"), limits, 1);
    assert!(loading.wait_until(WAIT, |s| s.phase == Phase::Ready));
    std::thread::sleep(Duration::from_millis(1200));
    assert!(!loading.status().ready_fallback, "a long load with status is not a fallback");
    loading.stop();
}

#[test]
fn f3_show_message_request_with_no_type_or_actions_is_answered_while_the_consumer_is_stalled() {
    let session = ready("flood=3000,ask_stalled");
    // No batch is ever taken or acknowledged: the reply must not wait on the frontend (A3).
    assert!(eventually(|| replies(&session).iter().any(|r| r["id"] == "s-1")), "never answered");
    assert!(session.snapshot_keys() > 0, "the flood is still undelivered: the consumer really is stalled");
    let reply: Vec<Value> = replies(&session).into_iter().filter(|r| r["id"] == "s-1").collect();
    assert_eq!(reply.len(), 1, "exactly once");
    assert_eq!(reply[0]["id"], json!("s-1"), "the string id is echoed verbatim");
    assert_eq!(reply[0]["result"], Value::Null, "no selection");
    assert!(reply[0].get("error").is_none());
    assert!(session.logs().0.iter().any(|l| l.source == LogSource::Show && l.text == "while stalled" && l.severity == 3),
        "no type → severity 3, shown as a notice");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

/// V2 against the real server, opt-in: `CRAIDD_INOTIFY_HOG=<path to the
/// Verification lane's inotify_hog.py> cargo test --lib real_rust_analyzer_v2 -- --ignored --nocapture`.
/// The helper holds this user's watches (no sudo, bounded hold, freed on exit).
#[test]
#[ignore]
fn real_rust_analyzer_v2_watch_limit_warns() {
    use std::io::BufRead as _;
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::rust_adapter::RustAdapter;
    let Ok(hog) = std::env::var("CRAIDD_INOTIFY_HOG") else { eprintln!("CRAIDD_INOTIFY_HOG unset: skipped"); return; };
    let which = |name: &str| std::process::Command::new("which").arg(name).output().ok()
        .filter(|o| o.status.success()).map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    let (Some(server), Some(cargo)) = (which("rust-analyzer"), which("cargo")) else { eprintln!("absent: skipped"); return; };
    let dir = std::env::temp_dir().join(format!("craidd-ra-v2-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("Cargo.toml"), "[package]\nname = \"v2\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
    std::fs::write(dir.join("src/main.rs"), "fn main() {}\n").unwrap();
    struct Hog(std::process::Child);
    impl Drop for Hog { fn drop(&mut self) { unsafe { libc::kill(self.0.id() as i32, libc::SIGTERM); } let _ = self.0.wait(); } }
    let mut child = std::process::Command::new("python3").args(["-I", &hog, "--hold", "60"])
        .stdout(std::process::Stdio::piped()).spawn().unwrap();
    let mut lines = std::io::BufReader::new(child.stdout.take().unwrap()).lines();
    let hog = Hog(child);
    let holding = lines.by_ref().map_while(Result::ok).find(|l| l.contains("\"holding\"")).expect("helper never held watches");
    eprintln!("[v2] {holding}");
    let started = Instant::now();
    let adapter = RustAdapter::with(move || Ok(ToolRef { path: server.clone(), version: "installed".into() }), move || Ok(cargo.clone()), Duration::from_secs(10));
    let project = ProjectRef { id: "v2".into(), name: "v2".into(), language: "rust".into(), folder: dir.clone(), solution_root: dir.clone(), build_dir: None, build_root: None, build_refused: None };
    let mut spec = adapter.resolve(&project).unwrap().launch_spec("rust-analyzer");
    spec.env.retain(|(k, _)| k != "RA_LOG");
    let session = Session::start(spec, Limits::default(), 1);
    let warned = session.wait_until(Duration::from_secs(40), |s| s.watcher_warning.is_some());
    let status = session.status();
    eprintln!("[v2] RA_LOG unset; warned: {warned} after {} ms; warning: {:?}; health: {:?}; phase: {:?}",
        started.elapsed().as_millis(), status.watcher_warning, status.health, status.phase);
    let raw = session.logs().0.into_iter().filter(|l| l.text.contains("watch limit")).map(|l| format!("{:?}: {}", l.source, l.text)).collect::<Vec<_>>();
    eprintln!("[v2] raw lines kept for Output: {raw:?}");
    session.stop();
    drop(hog);
    eprintln!("[v2] released: {:?}", lines.map_while(Result::ok).find(|l| l.contains("released")));
    let _ = std::fs::remove_dir_all(&dir);
    assert!(warned, "the watch-limit line must reach the status record");
}

#[test]
fn decision_33_a_reload_timeout_is_logged_never_fatal() {
    let mut limits = limits();
    limits.reload_timeout = Duration::from_millis(300);
    let session = Session::start(spec("hang_reload"), limits, 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    assert!(session.reload_workspace("Cargo.toml changed"));
    assert!(eventually(|| log_text(&session, "[lsp] workspace reload got no reply").is_some()));
    assert_eq!(session.status().phase, Phase::Ready, "the session survives");
    assert_eq!(session.request("test/echo", json!(1), WAIT), Ok(Outcome::Result(json!(1))));
    assert!(session.reload_workspace("again"), "a later change can reload again");
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
}

#[test]
fn decision_28_log_message_text_warns_but_show_message_does_not() {
    let session = ready("watch_limit_log");
    assert!(session.wait_until(WAIT, |s| s.watcher_warning.is_some()));
    assert_eq!(session.status().watcher_warning.as_deref(), Some("notify error: OS File Watch Limit Reached."), "logMessage, any case");
    session.stop();
}

#[test]
fn decision_28_the_output_ring_stays_bounded_and_keeps_the_raw_lines() {
    let mut limits = limits();
    limits.stderr_lines = 8;
    let session = Session::start(spec("stderr,watch_limit"), limits, 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready && s.watcher_warning.is_some()));
    assert!(eventually(|| session.logs().0.iter().any(|l| l.text.ends_with("OS file watch limit reached."))));
    let (lines, dropped) = session.logs();
    assert!(lines.len() <= 8, "the ring bound holds: {}", lines.len());
    assert!(dropped > 0, "older lines are dropped and counted");
    assert!(lines.iter().any(|l| l.source == LogSource::Stderr && l.text.ends_with("WARN notify error: OS file watch limit reached.")),
        "the raw line is kept for Output");
    session.stop();
}

/// Decision 33 against the real server: a root broken from the start, a
/// nested non-member manifest saved (expect no reload), then the root fixed.
/// Runs the same layout, membership and action steps as `lsp_manifest_changed`.
#[test]
#[ignore]
fn real_rust_analyzer_decision_33_broken_root_ignores_a_nested_non_member() {
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::commands::{manifest_action, manifest_affects, ManifestAction};
    use super::rust_adapter::RustAdapter;
    let which = |name: &str| std::process::Command::new("which").arg(name).output().ok()
        .filter(|o| o.status.success()).map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    let (Some(server), Some(cargo)) = (which("rust-analyzer"), which("cargo")) else { eprintln!("absent: skipped"); return; };
    let dir = std::env::temp_dir().join(format!("craidd-ra-d33-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("Cargo.toml"), "[package\nname = \"d33\"\n").unwrap();
    std::fs::write(dir.join("src/main.rs"), "fn main() {}\n").unwrap();
    let adapter = RustAdapter::with(move || Ok(ToolRef { path: server.clone(), version: "installed".into() }), move || Ok(cargo.clone()), Duration::from_secs(10));
    let project = ProjectRef { id: "d33".into(), name: "d33".into(), language: "rust".into(), folder: dir.clone(), solution_root: dir.clone(), build_dir: None, build_root: None, build_refused: None };
    let context = adapter.resolve(&project).unwrap();
    assert!(context.manifests.is_none(), "membership was never resolved");
    let (root, members) = (context.root.clone(), context.manifests.clone());
    let session = Session::start(context.launch_spec("rust-analyzer"), Limits::default(), 1);
    assert!(session.wait_until(Duration::from_secs(60), |s| s.phase == Phase::Ready));
    if !session.wait_until(Duration::from_secs(60), |s| s.health.as_ref().is_some_and(|h| h.health == "error") || s.ready_fallback)
        || session.status().ready_fallback { eprintln!("[d33] no serverStatus: skipped"); session.stop(); return; }
    let decide = |path: &std::path::Path| {
        let fresh = adapter.workspace_layout(&project);
        let mut known: Vec<&[PathBuf]> = vec![];
        if let Some(m) = &members { known.push(m); }
        if let Some((_, m)) = &fresh { known.push(m); }
        let affected = manifest_affects(path, &root, &known);
        let root_changed = fresh.as_ref().is_some_and(|(r, _)| r.canonicalize().ok() != root.canonicalize().ok());
        let status = session.status();
        let action = manifest_action(affected, root_changed, status.phase == Phase::Ready, status.health.is_some_and(|h| h.health == "ok"), false);
        if action == ManifestAction::Reload { session.reload_workspace("Cargo.toml changed"); }
        (affected, action)
    };
    // A separate crate nested under the root, saved while the root is broken.
    let nested = dir.join("tools/gen");
    std::fs::create_dir_all(nested.join("src")).unwrap();
    std::fs::write(nested.join("src/main.rs"), "fn main() {}\n").unwrap();
    std::fs::write(nested.join("Cargo.toml"), "[package]\nname = \"gen\"\nversion = \"0.1.0\"\nedition = \"2021\"\n[workspace]\n").unwrap();
    let (affected, action) = decide(&nested.join("Cargo.toml"));
    std::thread::sleep(Duration::from_secs(5));
    let after_nested = session.status();
    eprintln!("[d33] nested non-member saved: affected {affected}, action {action:?}, reloads {}, health {:?}",
        after_nested.reloads, after_nested.health.as_ref().map(|h| h.health.clone()));
    assert!(!affected && action == ManifestAction::Nothing && after_nested.reloads == 0);
    // The root manifest fixed: it is affected even with membership unknown.
    std::fs::write(dir.join("Cargo.toml"), "[package]\nname = \"d33\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
    let at = Instant::now();
    let (affected, action) = decide(&dir.join("Cargo.toml"));
    let recovered = session.wait_until(Duration::from_secs(60), |s| s.health.as_ref().is_some_and(|h| h.health == "ok"));
    eprintln!("[d33] root fixed: affected {affected}, action {action:?}, reloads {}, recovered {recovered} in {} ms",
        session.status().reloads, at.elapsed().as_millis());
    assert!(affected && recovered);
    session.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- Stage 1c step 1: provider request plumbing (fake server) ----

mod providers_1c {
    use super::*;
    use crate::lsp::commands::{reply_for, ProviderReply};
    use crate::lsp::providers::ProviderKind;
    use crate::lsp::session::ProviderError;

    const KINDS: [ProviderKind; 4] = [ProviderKind::Hover, ProviderKind::Definition, ProviderKind::References, ProviderKind::DocumentSymbol];

    fn open(script: &str) -> (Session, String) {
        let session = ready(script);
        let uri = "file:///fx/a.rs".to_string();
        session.open_document(&uri, "rust", "fn a() {}\n").unwrap();
        (session, uri)
    }
    fn params(kind: ProviderKind) -> Value {
        let mut p = json!({ "position": { "line": 0, "character": 3 } });
        if kind == ProviderKind::References { p["context"] = json!({ "includeDeclaration": true }); }
        p
    }

    #[test]
    fn every_kind_round_trips_with_the_documents_epoch() {
        let (session, uri) = open("");
        for kind in KINDS {
            let (request, epoch) = session.begin_provider(kind, &uri, params(kind)).unwrap();
            assert_eq!(epoch, 1);
            let Outcome::Result(value) = request.wait(WAIT) else { panic!("{kind:?}") };
            assert_eq!(value["method"], kind.method());
            assert_eq!(value["params"]["textDocument"]["uri"], uri, "the uri is set by the backend, not the caller");
            if kind != ProviderKind::DocumentSymbol { assert_eq!(value["params"]["position"]["character"], 3); }
            if kind == ProviderKind::References { assert_eq!(value["params"]["context"]["includeDeclaration"], true); }
        }
        session.stop();
    }

    #[test]
    fn a_kind_the_server_did_not_negotiate_is_never_requested() {
        let (session, uri) = open("no_providers");
        for kind in KINDS {
            assert!(matches!(session.begin_provider(kind, &uri, params(kind)), Err(ProviderError::Disabled)), "{kind:?}");
        }
        session.stop();
    }

    #[test]
    fn an_unopened_document_is_not_synced() {
        let session = ready("");
        assert!(matches!(session.begin_provider(ProviderKind::Hover, "file:///fx/none.rs", params(ProviderKind::Hover)), Err(ProviderError::NotSynced)));
        session.stop();
    }

    #[test]
    fn a_newer_request_supersedes_the_older_one_and_the_late_reply_is_dropped() {
        let (session, uri) = open("provider_slow=300");
        let (first, _) = session.begin_provider(ProviderKind::Hover, &uri, params(ProviderKind::Hover)).unwrap();
        let began = Instant::now();
        let (second, _) = session.begin_provider(ProviderKind::Hover, &uri, params(ProviderKind::Hover)).unwrap();
        assert_eq!(first.wait(WAIT), Outcome::NoResult, "the superseded request resolves to no result at once");
        assert!(began.elapsed() < Duration::from_millis(250), "it did not wait for the server");
        assert!(matches!(second.wait(WAIT), Outcome::Result(_)));
        // A different kind on the same document is independent.
        let (other, _) = session.begin_provider(ProviderKind::DocumentSymbol, &uri, json!({})).unwrap();
        assert!(matches!(other.wait(WAIT), Outcome::Result(_)));
        session.stop();
    }

    #[test]
    fn cancel_wakes_the_caller_without_waiting_for_the_server() {
        let (session, uri) = open("provider_never");
        let (request, _) = session.begin_provider(ProviderKind::Definition, &uri, params(ProviderKind::Definition)).unwrap();
        session.cancel_provider(&uri, ProviderKind::Definition);
        assert_eq!(request.wait(WAIT), Outcome::NoResult);
        session.stop();
    }

    #[test]
    fn one_kind_cannot_take_the_whole_pending_table() {
        let session = ready("provider_never");
        let mut uris = vec![];
        for n in 0..4 {
            let uri = format!("file:///fx/r{n}.rs");
            session.open_document(&uri, "rust", "x").unwrap();
            uris.push(uri);
        }
        let share = ProviderKind::References.share();
        let held: Vec<_> = uris.iter().take(share).map(|u| session.begin_provider(ProviderKind::References, u, params(ProviderKind::References)).unwrap()).collect();
        assert!(matches!(session.begin_provider(ProviderKind::References, &uris[share], params(ProviderKind::References)), Err(ProviderError::Busy)));
        // Another kind still gets room, and a repeat for a document already in flight supersedes rather than counts.
        assert!(session.begin_provider(ProviderKind::Hover, &uris[share], params(ProviderKind::Hover)).is_ok());
        assert!(session.begin_provider(ProviderKind::References, &uris[0], params(ProviderKind::References)).is_ok());
        drop(held);
        session.stop();
    }

    #[test]
    fn a_dead_session_resolves_every_awaiting_request() {
        let (session, uri) = open("provider_never");
        let (request, _) = session.begin_provider(ProviderKind::Hover, &uri, params(ProviderKind::Hover)).unwrap();
        session.stop();
        assert_eq!(request.wait(WAIT), Outcome::NoResult);
    }

    #[test]
    fn content_modified_and_server_cancelled_are_no_result_and_other_errors_are_errors() {
        let uri = || "file:///x".to_string();
        for code in [-32801, -32802] {
            assert_eq!(reply_for(Outcome::Error { code, message: "m".into() }, 4, uri()), ProviderReply::NoResult { epoch: 4, uri: uri() });
        }
        assert_eq!(reply_for(Outcome::Error { code: -32603, message: "boom".into() }, 4, uri()), ProviderReply::Error { code: -32603, message: "boom".into() });
        assert_eq!(reply_for(Outcome::Retrigger, 1, uri()), ProviderReply::NoResult { epoch: 1, uri: uri() });
        let (session, u) = open("provider_modified");
        let (request, epoch) = session.begin_provider(ProviderKind::Hover, &u, params(ProviderKind::Hover)).unwrap();
        assert_eq!(reply_for(request.wait(WAIT), epoch, u.clone()), ProviderReply::NoResult { epoch: 1, uri: u });
        session.stop();
    }

    #[test]
    fn an_unowned_target_is_readable_only_after_this_session_returned_it() {
        let dir = std::env::temp_dir().join(format!("craidd-ret-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (named, unnamed) = (dir.join("named.rs"), dir.join("unnamed.rs"));
        std::fs::write(&named, "pub fn named() {}\n").unwrap();
        std::fs::write(&unnamed, "pub fn unnamed() {}\n").unwrap();
        let (session, uri) = open(&format!("provider_uri={}", crate::lsp::adapter::file_uri(&named)));
        assert!(session.read_target(&named).is_err(), "nothing was returned yet");
        let (request, _) = session.begin_provider(ProviderKind::Definition, &uri, params(ProviderKind::Definition)).unwrap();
        let outcome = request.wait(WAIT);
        let Outcome::Result(value) = &outcome else { panic!("{outcome:?}") };
        session.record_returned(value);
        assert_eq!(session.read_target(&named).unwrap().1, "pub fn named() {}\n");
        assert!(session.read_target(&unnamed).unwrap_err().contains("not returned"));
        session.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn completion_carries_its_context_and_resolve_sends_the_item_unchanged() {
        let (session, uri) = open("");
        let params = json!({ "position": { "line": 0, "character": 3 }, "context": { "triggerKind": 2, "triggerCharacter": ":" } });
        let (request, _) = session.begin_provider(ProviderKind::Completion, &uri, params).unwrap();
        let Outcome::Result(list) = request.wait(WAIT) else { panic!() };
        assert_eq!(list["isIncomplete"], true);
        assert_eq!(list["items"][0]["context"], json!({ "triggerKind": 2, "triggerCharacter": ":" }));
        let item = list["items"][0].clone();
        let (resolve, _) = session.begin_provider(ProviderKind::CompletionResolve, &uri, item.clone()).unwrap();
        let Outcome::Result(resolved) = resolve.wait(WAIT) else { panic!() };
        assert_eq!(resolved["data"], item["data"], "the opaque data went out and came back byte-identical");
        assert!(resolved.get("textDocument").is_none(), "resolve names no document: the item is the whole payload");
        let (merged, ignored) = crate::lsp::caps::merge_resolved(&item, &resolved, true);
        assert_eq!(merged["label"], "HashMap", "a label the server changed is ignored");
        assert!(ignored.contains(&"label".to_string()));
        assert_eq!(merged["detail"], "resolved detail");
        assert_eq!(merged["additionalTextEdits"][0]["newText"], "use std::collections::HashMap;\n");
        session.stop();
    }

    #[test]
    fn completion_resolve_is_gated_on_the_servers_resolve_provider() {
        use crate::lsp::caps::{Completion, NegotiatedCaps};
        let (session, uri) = open("no_providers");
        let _ = &session;
        let mut caps = session.caps().unwrap();
        for (completion, completion_ok, resolve_ok) in [
            (None, false, false),
            (Some(Completion { trigger_characters: vec![], resolve: false }), true, false),
            (Some(Completion { trigger_characters: vec![], resolve: true }), true, true),
        ] {
            caps.completion = completion;
            assert_eq!((ProviderKind::Completion.enabled(&caps), ProviderKind::CompletionResolve.enabled(&caps)), (completion_ok, resolve_ok));
        }
        let _: Option<NegotiatedCaps> = None;
        let _ = uri;
        session.stop();
    }

    /// U26 (G4 with providers active): the consumer is stalled while a flood of replaceable state arrives AND provider
    /// requests are in flight. Provider replies are class R, delivered to the awaiting command and never to the stalled
    /// Channel, so they must all complete; the server must not stall; memory stays bounded; the stalled consumer then
    /// drains in bounded batches and the final clearing set still arrives.
    #[test]
    fn a_stalled_consumer_with_providers_active_loses_no_reply_and_stalls_nothing() {
        let session = ready("flood=3000");
        let uri = "file:///fx/a.rs".to_string();
        session.open_document(&uri, "rust", "fn a() {}\n").unwrap();
        assert!(eventually(|| session.snapshot_keys() > 0), "the flood is undelivered: the consumer really is stalled");
        let started = Instant::now();
        let mut answered = 0;
        for round in 0..20 {
            for kind in KINDS {
                let (request, _) = session.begin_provider(kind, &uri, params(kind)).unwrap();
                match request.wait(WAIT) {
                    Outcome::Result(value) => { assert_eq!(value["method"], kind.method(), "round {round}"); answered += 1; }
                    other => panic!("a provider reply was lost while the consumer was stalled: {other:?}"),
                }
            }
        }
        assert_eq!(answered, 80, "every provider reply reached its awaiting command");
        assert!(started.elapsed() < Duration::from_secs(10), "the server was never stalled by the missing consumer");
        assert!(session.snapshot_keys() <= 800, "undelivered state stays bounded by the distinct keys, however many provider calls ran");
        let mut drained = 0;
        while let Some(batch) = session.next_batch(256, 1 << 20, 1000) { assert!(batch.events.len() <= 256, "bounded batches"); drained += batch.events.len(); session.ack_batch(); }
        assert!(drained > 0);
        assert_eq!(session.snapshot_keys(), 0, "everything replaceable was delivered once");
        session.stop();
    }

    #[test]
    fn reply_json_keys_are_the_ones_the_frontend_reads() {
        let v = serde_json::to_value(ProviderReply::Result { epoch: 2, uri: "u".into(), value: json!(1) }).unwrap();
        assert_eq!(v, json!({"kind": "result", "epoch": 2, "uri": "u", "value": 1}));
        assert_eq!(serde_json::to_value(ProviderReply::NoResult { epoch: 2, uri: "u".into() }).unwrap(), json!({"kind": "noResult", "epoch": 2, "uri": "u"}));
        for (reply, kind) in [(ProviderReply::Busy, "busy"), (ProviderReply::NotSynced, "notSynced"), (ProviderReply::Disabled, "disabled")] {
            assert_eq!(serde_json::to_value(reply).unwrap(), json!({ "kind": kind }));
        }
    }
}

/// Stage 1c end to end through the backend (opt-in, real rust-analyzer): the adapter's own launch spec
/// (lazy additional edits declared, F3), `begin_provider` for completion and for resolve, and the merge rule.
/// The HashMap auto-import must arrive without its `use` edit and gain it from the resolve; `data` must come back byte-identical.
#[test]
#[ignore]
fn real_rust_analyzer_hashmap_completion_end_to_end() {
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::providers::ProviderKind;
    use super::rust_adapter::RustAdapter;
    let which = |name: &str| std::process::Command::new("which").arg(name).output().ok()
        .filter(|o| o.status.success()).map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    let (Some(server), Some(cargo)) = (which("rust-analyzer"), which("cargo")) else { eprintln!("rust-analyzer or cargo absent: skipped"); return; };
    let version = String::from_utf8_lossy(&std::process::Command::new(&server).arg("--version").output().unwrap().stdout).trim().to_string();
    let dir = std::env::temp_dir().join(format!("craidd-ra-1c-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("Cargo.toml"), "[package]\nname = \"e2e\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
    let main = "fn main() {\n    let _m = HashMap\n}\n";
    std::fs::write(dir.join("src/main.rs"), main).unwrap();
    let uri = super::adapter::file_uri(&dir.join("src/main.rs"));
    let tool = (server.clone(), version.clone());
    let adapter = RustAdapter::with(move || Ok(ToolRef { path: tool.0.clone(), version: tool.1.clone() }), move || Ok(cargo.clone()), Duration::from_secs(10));
    let project = ProjectRef { id: "e2e".into(), name: "e2e".into(), language: "rust".into(), folder: dir.clone(), solution_root: dir.clone(), build_dir: None, build_root: None, build_refused: None };
    let context = adapter.resolve(&project).unwrap();
    let spec = context.launch_spec(adapter.configuration_section());
    assert!(spec.lazy_additional_edits, "the adapter declares lazy additionalTextEdits (F3)");
    let long = Duration::from_secs(120);
    let session = Session::start(spec, Limits::default(), 1);
    assert!(session.wait_until(long, |s| s.phase == Phase::Ready || s.phase.is_terminal()));
    session.open_document(&uri, "rust", main).unwrap();
    assert!(session.wait_until(long, |s| s.workspace_ready == Some(true) || s.ready_fallback));
    let negotiated = session.caps().unwrap().completion.unwrap();
    eprintln!("[1c-e2e] negotiated: resolve={} trigger characters={:?}", negotiated.resolve, negotiated.trigger_characters);
    assert!(negotiated.resolve);
    let params = json!({ "position": { "line": 1, "character": 20 }, "context": { "triggerKind": 1 } });
    let started = Instant::now();
    let mut found = None;
    while found.is_none() && started.elapsed() < Duration::from_secs(60) {
        let (request, epoch) = session.begin_provider(ProviderKind::Completion, &uri, params.clone()).unwrap();
        if let Outcome::Result(list) = request.wait(long) {
            found = list["items"].as_array().and_then(|items| items.iter().find(|i| i["label"].as_str().is_some_and(|l| l.starts_with("HashMap"))).cloned()).map(|i| (i, epoch));
        }
        if found.is_none() { std::thread::sleep(Duration::from_millis(300)); }
    }
    let (item, epoch) = found.expect("no HashMap completion");
    assert_eq!(epoch, 1);
    assert!(item.get("additionalTextEdits").is_none(), "lazy declared: the list carries no edits");
    assert!(item.get("data").is_some(), "the opaque data is present, so the item is resolvable (the F3 rule)");
    let (resolve, _) = session.begin_provider(ProviderKind::CompletionResolve, &uri, item.clone()).unwrap();
    let Outcome::Result(resolved) = resolve.wait(long) else { panic!("resolve gave no result") };
    let (merged, ignored) = super::caps::merge_resolved(&item, &resolved, true);
    eprintln!("[1c-e2e] resolve ignored fields: {ignored:?}; edits: {}", merged["additionalTextEdits"]);
    assert_eq!(merged["data"], item["data"], "data is byte-identical");
    assert_eq!(merged["label"], item["label"]);
    assert!(merged["additionalTextEdits"][0]["newText"].as_str().unwrap().contains("use std::collections::HashMap;"));
    session.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

// ---- A solution closed with a parked window (lifecycle probe case 4) ----

#[test]
fn a_solution_close_stops_each_of_its_window_labels_and_leaves_other_windows_running() {
    // A parked window has no webview: nothing but the backend's solution close reaches its label.
    let manager = super::commands::LspManager::default();
    let root = std::env::temp_dir().to_string_lossy().into_owned();
    let start = |label: &str| {
        let LaunchDecision::Launch(session) = manager.window(label).registry.revalidate_and_ensure(Ok(context("child", &root))) else { panic!() };
        assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
        assert!(eventually(|| log_text(&session, "child ").is_some()));
        let child: i32 = log_text(&session, "child ").unwrap().trim_start_matches("child ").parse().unwrap();
        (session, child)
    };
    let (visible, visible_child) = start("A");
    let (parked, parked_child) = start("B");
    let (other, other_child) = start("C");   // another solution's window
    // Parking is not a close: the parked window's server keeps running.
    assert_eq!(parked.status().phase, Phase::Ready);
    for label in ["A", "B"] { manager.close_window_solution(label); }
    assert_clean_end(&visible, Phase::Exited, "stop");
    assert_clean_end(&parked, Phase::Exited, "stop");
    assert!(eventually(|| !alive(visible_child) && !alive(parked_child)), "a descendant survived the solution close");
    assert_eq!(other.status().phase, Phase::Ready, "another solution's server is untouched");
    assert!(alive(other_child));
    manager.close_window_solution("C");
    assert_clean_end(&other, Phase::Exited, "stop");
}

/// Stage 2: a clangd-shaped context (its own section, no reload or status hook) beside Rust's.
fn clangd_context(root: &str) -> ServerContext {
    let mut c = context("child", root);
    c.section = "clangd";
    c.lsp_language_id = "cpp";
    c.experimental = Value::Null;
    c.env.push(("CRAIDD_FAKE_AS".into(), "clangd".into()));
    c.launch_lines = vec!["[clangd] compilation database: /x/build/compile_commands.json".into()];
    c
}

#[test]
fn stage_2_each_window_runs_its_own_clangd_beside_rust_and_both_close_paths_stop_it() {
    let manager = super::commands::LspManager::default();
    let root = std::env::temp_dir().to_string_lossy().into_owned();
    let launch = |label: &str, context: ServerContext| {
        let LaunchDecision::Launch(session) = manager.window(label).registry.revalidate_and_ensure(Ok(context)) else { panic!("expected a new server") };
        assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
        assert!(eventually(|| log_text(&session, "child ").is_some()));
        let child: i32 = log_text(&session, "child ").unwrap().trim_start_matches("child ").parse().unwrap();
        (session, child)
    };
    let (rust, _) = launch("A", context("child", &root));
    let (clangd_a, clangd_a_child) = launch("A", clangd_context(&root));
    assert_ne!(rust.pid(), clangd_a.pid(), "one server per identity, per adapter");
    // S2-14: the same project in a second (for example parked) window gets its own clangd; nothing is shared.
    let (clangd_b, clangd_b_child) = launch("B", clangd_context(&root));
    assert_ne!(clangd_a.pid(), clangd_b.pid());
    let (clangd_c, clangd_c_child) = launch("C", clangd_context(&root));
    // Solution close (the parked-window path) and window drop both stop clangd and its descendants.
    manager.close_window_solution("A");
    assert_clean_end(&rust, Phase::Exited, "stop");
    assert_clean_end(&clangd_a, Phase::Exited, "stop");
    assert!(eventually(|| !alive(clangd_a_child)));
    assert_eq!(clangd_b.status().phase, Phase::Ready, "another window's clangd is untouched");
    manager.close_window_solution("B");
    assert_clean_end(&clangd_b, Phase::Exited, "stop");
    assert!(eventually(|| !alive(clangd_b_child)));
    assert_eq!(clangd_c.status().phase, Phase::Ready);
    manager.close_window_solution("C");
    assert_clean_end(&clangd_c, Phase::Exited, "stop");
    assert!(eventually(|| !alive(clangd_c_child)));
}

#[test]
fn stage_2_a_server_with_no_reload_or_status_hook_never_receives_one() {
    let context = clangd_context(&std::env::temp_dir().to_string_lossy());
    let spec = context.own_launch_spec();
    assert_eq!(spec.configuration, json!({ "clangd": {} }), "its own workspace/configuration section");
    assert_eq!(spec.reload_method, None);
    let caps = super::caps::client_capabilities(spec.lazy_additional_edits, spec.edits_code, &spec.experimental);
    assert!(caps.get("experimental").is_none(), "no serverStatus request is offered");
    let session = Session::start(spec, limits(), 1);
    assert!(session.wait_until(WAIT, |s| s.phase == Phase::Ready));
    assert!(!session.reload_workspace("a manifest changed"), "no reload request exists to send");
    assert!(session.status().health.is_none());
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stop");
}

/// Opt-in, against the user's own clangd, cmake and ninja (skipped when absent):
/// `cargo test --lib real_clangd -- --ignored --nocapture`. A CMake + Ninja tree
/// with the export on; prints what it measured for the Stage 2 record.
#[test]
#[ignore]
fn real_clangd_smoke() {
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::clangd_adapter::ClangdAdapter;
    use super::providers::ProviderKind;
    let which = |name: &str| std::process::Command::new("which").arg(name).output().ok()
        .filter(|o| o.status.success()).map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()));
    let (Some(server), Some(cmake), Some(_)) = (which("clangd"), which("cmake"), which("ninja")) else { eprintln!("clangd, cmake or ninja absent: skipped"); return; };
    let version = String::from_utf8_lossy(&std::process::Command::new(&server).arg("--version").output().unwrap().stdout).lines().next().unwrap_or("").trim().to_string();
    let dir = std::env::temp_dir().join(format!("craidd-clangd-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("CMakeLists.txt"), "cmake_minimum_required(VERSION 3.16)\nproject(smoke CXX)\nadd_executable(smoke src/main.cpp)\n").unwrap();
    std::fs::write(dir.join("src/util.h"), "#pragma once\n#include <string>\ninline int add(int a, int b) { return a + b; }\n").unwrap();
    let main = "#include \"util.h\"\nint main() {\n  std::string s = \"x\";\n  return add(1);\n}\n";
    std::fs::write(dir.join("src/main.cpp"), main).unwrap();
    // The fixture's own configure (the test writes the database, as the user's export would; Craidd never does).
    let configured = std::process::Command::new(&cmake).args(["-S", ".", "-B", "build", "-G", "Ninja", "-DCMAKE_EXPORT_COMPILE_COMMANDS=ON"])
        .current_dir(&dir).output().unwrap();
    assert!(configured.status.success(), "{}", String::from_utf8_lossy(&configured.stderr));
    let build = dir.join("build").canonicalize().unwrap();
    let dir = dir.canonicalize().unwrap();
    let tool = (server.clone(), version.clone());
    let adapter = ClangdAdapter::with(move || Ok(ToolRef { path: tool.0.clone(), version: tool.1.clone() }));
    let project = ProjectRef { id: "smoke".into(), name: "smoke".into(), language: "cpp".into(), folder: dir.clone(), solution_root: dir.clone(), build_dir: Some(build.clone()), build_root: Some(dir.clone()), build_refused: None };
    let context = adapter.resolve(&project).unwrap();
    assert_eq!(context.root, dir, "root from CMAKE_HOME_DIRECTORY");
    let started = Instant::now();
    let session = Session::start(context.own_launch_spec(), Limits::default(), 1);
    let long = Duration::from_secs(60);
    assert!(session.wait_until(long, |s| s.phase == Phase::Ready || s.phase.is_terminal()));
    assert_eq!(session.status().phase, Phase::Ready, "{:?}", session.status().terminal_reason);
    let ready_ms = started.elapsed().as_millis();
    let caps = session.caps().unwrap();
    assert!(caps.pull.is_none(), "clangd advertises no diagnosticProvider on this version: push only");
    let uri = super::adapter::file_uri(&dir.join("src/main.cpp"));
    session.open_document(&uri, super::clangd_adapter::language_id_for(&dir.join("src/main.cpp")), main).unwrap();
    let opened = Instant::now();
    let mut pushed = None;
    while pushed.is_none() && opened.elapsed() < long {
        if let Some(batch) = session.next_batch(256, 1 << 20, 1000) {
            for event in batch.events {
                if let Delivered::Diagnostics { uri: u, diagnostics, .. } = event {
                    if u == uri && !diagnostics.is_empty() { pushed = Some((opened.elapsed().as_millis(), diagnostics.iter().map(|d| d["message"].to_string()).collect::<Vec<_>>())); }
                }
            }
            session.ack_batch();
        } else { session.wait_for_delivery(Duration::from_millis(200)); }
    }
    let (push_ms, messages) = pushed.clone().expect("clangd pushed diagnostics for the opened file");
    assert!(messages.iter().any(|m| m.contains("matching function for call to")), "the argument-count error: {messages:?}");
    assert!(!messages.iter().any(|m| m.contains("'string' file not found")), "standard headers resolve: {messages:?}");
    let ask = |kind: ProviderKind, line: u32, character: u32| {
        let (request, _) = session.begin_provider(kind, &uri, json!({ "position": { "line": line, "character": character } })).unwrap();
        request.wait(long)
    };
    let hover = ask(ProviderKind::Hover, 3, 10);
    let definition = ask(ProviderKind::Definition, 3, 10);
    let signature = ask(ProviderKind::SignatureHelp, 3, 13);
    let (completion, _) = session.begin_provider(ProviderKind::Completion, &uri, json!({ "position": { "line": 2, "character": 17 }, "context": { "triggerKind": 1 } })).unwrap();
    let completion = completion.wait(long);
    let Outcome::Result(hover) = hover else { panic!("hover: {hover:?}") };
    let Outcome::Result(definition) = definition else { panic!("definition: {definition:?}") };
    let Outcome::Result(signature) = signature else { panic!("signature help: {signature:?}") };
    let Outcome::Result(completion) = completion else { panic!("completion: {completion:?}") };
    assert!(hover.to_string().contains("add"), "{hover}");
    assert!(definition.to_string().contains("util.h"), "go-to-definition reaches the header: {definition}");
    assert!(signature["signatures"][0]["label"].as_str().is_some_and(|l| l.contains("int a")), "{signature}");
    let items = completion["items"].as_array().or_else(|| completion.as_array()).map(Vec::len).unwrap_or(0);
    eprintln!("[clangd smoke] server: {version}");
    eprintln!("[clangd smoke] args: {:?}", context.args);
    eprintln!("[clangd smoke] Output lines: {:?}", context.launch_lines);
    eprintln!("[clangd smoke] ready after {ready_ms} ms; first push {push_ms} ms after didOpen: {messages:?}");
    eprintln!("[clangd smoke] caps: {}", caps.summary_line());
    eprintln!("[clangd smoke] hover, definition ({}), signature help ({}), completion ({items} items) answered",
        definition.to_string().chars().take(120).collect::<String>(), signature["signatures"][0]["label"]);
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    // Craidd wrote nothing beside the fixture: no compile_flags.txt, no .clangd, no database in the source tree.
    for absent in ["compile_flags.txt", ".clangd", "compile_commands.json", "src/compile_commands.json"] { assert!(!dir.join(absent).exists(), "{absent}"); }
    let _ = std::fs::remove_dir_all(&dir);
}

/// Opt-in, against a real TypeScript 7 (`CRAIDD_TS7` names its `tsc`; skipped when unset):
/// `CRAIDD_TS7=… cargo test --lib real_typescript -- --ignored --nocapture`.
#[test]
#[ignore]
fn real_typescript_smoke() {
    use super::adapter::{LanguageAdapter, ProjectRef};
    use super::providers::ProviderKind;
    use super::typescript_adapter::TypeScriptAdapter;
    use super::watcher::WatchHub;
    let Some(tsc) = std::env::var_os("CRAIDD_TS7").map(PathBuf::from) else { eprintln!("CRAIDD_TS7 unset: skipped"); return; };
    let dir = std::env::temp_dir().join(format!("craidd-ts-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let dir = dir.canonicalize().unwrap();
    std::fs::write(dir.join("tsconfig.json"), r#"{"compilerOptions":{"strict":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler"},"include":["src"]}"#).unwrap();
    std::fs::write(dir.join("src/util.ts"), "export function add(a: number, b: number): number { return a + b; }\n").unwrap();
    let main = "import { add } from './util';\nconst total: string = add(1, 2);\nadd(\ntotal.\n";
    std::fs::write(dir.join("src/main.ts"), main).unwrap();
    let adapter = TypeScriptAdapter::with("typescript", move |_| Ok(tsc.clone()), crate::commands::toolchain::version_line);
    let project = ProjectRef { id: "ts".into(), name: "ts".into(), language: "typescript".into(), folder: dir.clone(), solution_root: dir.clone(),
        build_dir: None, build_root: None, build_refused: None };
    let context = adapter.resolve(&project).unwrap();
    let started = Instant::now();
    let session = Session::start(context.own_launch_spec(), Limits::default(), 1);
    let long = Duration::from_secs(20);
    assert!(session.wait_until(long, |s| s.phase == Phase::Ready || s.phase.is_terminal()));
    assert_eq!(session.status().phase, Phase::Ready, "{:?}", session.status().terminal_reason);
    let ready_ms = started.elapsed().as_millis();
    let hub = WatchHub::default();
    hub.subscribe(&dir, context.watch.unwrap(), Box::new(session.clone()));
    assert!(session.wait_until(long, |s| s.file_watching.is_some()));
    let uri = super::adapter::file_uri(&dir.join("src/main.ts"));
    session.open_document(&uri, "typescript", main).unwrap();
    let ask = |kind: ProviderKind, line: u32, character: u32| {
        let (request, _) = session.begin_provider(kind, &uri, json!({ "position": { "line": line, "character": character }, "context": { "triggerKind": 1, "isRetrigger": false } })).unwrap();
        match request.wait(long) { Outcome::Result(value) => value.to_string(), other => panic!("{kind:?}: {other:?}") }
    };
    assert!(ask(ProviderKind::Hover, 1, 23).contains("function add"));
    assert!(ask(ProviderKind::Definition, 1, 23).contains("util.ts"));
    assert!(ask(ProviderKind::SignatureHelp, 2, 4).contains("a: number"));
    assert!(ask(ProviderKind::Completion, 3, 6).contains("toUpperCase"));
    let codes = || {
        let request = session.begin_pull(&uri, None).unwrap();
        let id = request.id;
        let outcome = request.wait(long);
        session.finish_pull(&uri, id);
        match outcome { Outcome::Result(report) => report["items"].as_array().unwrap().iter().map(|d| d["code"].to_string()).collect::<Vec<_>>(), other => panic!("{other:?}") }
    };
    assert!(codes().contains(&"2322".to_string()), "{:?}", codes());
    // Quick fixes come with their edits, all in this file, and no command to run.
    let range = json!({ "start": { "line": 0, "character": 6 }, "end": { "line": 0, "character": 11 } });
    let missing = "class Shape implements Area {}\ninterface Area { size: number }\nexport {};\n";
    let fixable = super::adapter::file_uri(&dir.join("src/fix.ts"));
    session.open_document(&fixable, "typescript", missing).unwrap();
    let (request, _) = session.begin_provider(ProviderKind::CodeAction, &fixable, json!({ "range": range,
        "context": { "diagnostics": [{ "range": range, "code": 2420, "message": "" }], "only": ["quickfix"], "triggerKind": 1 } })).unwrap();
    let Outcome::Result(fixes) = request.wait(long) else { panic!("no fixes for {range}") };
    let fix = fixes.as_array().and_then(|f| f.iter().find(|f| f["title"] == "Implement interface 'Area'")).unwrap_or_else(|| panic!("{fixes}"));
    assert!(fix["edit"]["changes"][&fixable].as_array().is_some_and(|e| !e.is_empty()) && fix.get("command").is_none(), "{fix}");
    // Rename reaches the unopened file; a built-in is refused with the reason.
    let rename = |kind: ProviderKind, line: u32, character: u32| {
        let (request, _) = session.begin_provider(kind, &uri, json!({ "position": { "line": line, "character": character }, "newName": "sum" })).unwrap();
        request.wait(long)
    };
    assert!(matches!(rename(ProviderKind::PrepareRename, 1, 23), Outcome::Result(v) if v["placeholder"] == "add"));
    let Outcome::Result(answer) = rename(ProviderKind::Rename, 1, 23) else { panic!("no rename") };
    assert!(super::rename::only_aliases(&answer, "add", "sum"), "asked at a use, the server stops at the import: {answer}");
    let answer = super::commands::from_declaration(&session, answer, &uri, (1, 23), "add", "sum", &dir).unwrap();
    let (files, changes) = super::rename::plan(&answer, "add", "sum", &dir, &[dir.join("src/main.ts").display().to_string()]).unwrap();
    assert_eq!(files.iter().map(|f| (f.name.as_str(), f.count, f.tab.is_some())).collect::<Vec<_>>(), [("src/main.ts", 3, true), ("src/util.ts", 1, false)]);
    assert!(String::from_utf8_lossy(&changes[0].to).starts_with("export function sum(a: number"));
    session.change_document(&uri, session.document(&uri).unwrap().epoch, vec![json!({ "text": "const n = [1].map(String);\n" })]).unwrap();
    assert!(matches!(rename(ProviderKind::PrepareRename, 0, 15), Outcome::Error { message, .. } if message.contains("standard TypeScript library")));
    session.change_document(&uri, session.document(&uri).unwrap().epoch, vec![json!({ "text": main })]).unwrap();
    // Another program changes an unopened file; only the watcher can tell the server.
    let refreshes = session.status().refresh;
    std::fs::write(dir.join("src/util.ts"), "export function add(a: number, b: number): string { return String(a + b); }\n").unwrap();
    let changed = Instant::now();
    assert!(session.wait_until(long, |s| s.refresh > refreshes), "the server never asked for new diagnostics");
    assert!(!codes().contains(&"2322".to_string()), "still the old answer: {:?}", codes());
    eprintln!("[typescript smoke] {} ready after {ready_ms} ms; outside change shown after {} ms", context.implementation.version, changed.elapsed().as_millis());
    assert_eq!(session.counters().capability_gaps, 0, "the settings registration is accepted");
    let stopping = Instant::now();
    session.stop();
    assert_clean_end(&session, Phase::Exited, "stopped");
    assert!(stopping.elapsed() < Duration::from_millis(1900), "shutdown and exit were understood: {:?}", stopping.elapsed());
    eprintln!("[typescript smoke] stopped in {} ms", stopping.elapsed().as_millis());
    let names: std::collections::BTreeSet<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names.into_iter().collect::<Vec<_>>(), ["src", "tsconfig.json"], "nothing was written beside the project");
    let _ = std::fs::remove_dir_all(&dir);
}

/// What the server gets wrong around `{ name }` and CommonJS exports (opt-in, as above).
#[test]
#[ignore]
fn real_typescript_rename_of_shorthands_and_commonjs() {
    use super::adapter::{file_uri, LanguageAdapter, ProjectRef};
    use super::providers::ProviderKind;
    use super::typescript_adapter::TypeScriptAdapter;
    let Some(tsc) = std::env::var_os("CRAIDD_TS7").map(PathBuf::from) else { eprintln!("CRAIDD_TS7 unset: skipped"); return; };
    const LIB: &str = "function area(n) { return n; }\nmodule.exports = { area };\n";
    const USE: &str = "const lib = require('./lib.cjs');\nlib.area(1);\nconst { area } = lib;\narea(2);\n";
    // Files, the file and place asked from, and every file afterwards; None is a refusal.
    type Files = &'static [(&'static str, &'static str)];
    let cases: &[(&str, Files, (usize, u32, u32), Option<&[&str]>)] = &[
        ("a use", &[("lib.cjs", LIB), ("use.cjs", USE)], (1, 1, 4),
            Some(&["function area(n) { return n; }\nmodule.exports = { zone: area };\n", "const lib = require('./lib.cjs');\nlib.zone(1);\nconst { zone: area } = lib;\narea(2);\n"])),
        ("the function", &[("lib.cjs", LIB), ("use.cjs", USE)], (0, 0, 9), Some(&["function zone(n) { return n; }\nmodule.exports = { area: zone };\n", USE])),
        ("the shorthand", &[("lib.cjs", LIB), ("use.cjs", USE)], (0, 1, 19), Some(&["function zone(n) { return n; }\nmodule.exports = { area: zone };\n", USE])),
        ("a destructured use", &[("lib.cjs", LIB), ("use.cjs", USE)], (1, 3, 0),
            Some(&[LIB, "const lib = require('./lib.cjs');\nlib.area(1);\nconst { area: zone } = lib;\nzone(2);\n"])),
        ("a use of a name passed on", &[("lib.cjs", LIB), ("mid.cjs", "const { area } = require('./lib.cjs');\narea(1);\nmodule.exports = { area };\n"), ("use.cjs", "require('./mid.cjs').area(1);\n")], (2, 0, 21),
            Some(&[LIB, "const { area } = require('./lib.cjs');\narea(1);\nmodule.exports = { zone: area };\n", "require('./mid.cjs').zone(1);\n"])),
        ("a use of exports.name", &[("lib.cjs", "function area(n) { return n; }\nexports.area = area;\n"), ("use.cjs", "const lib = require('./lib.cjs');\nlib.area(1);\n")], (1, 1, 4), None),
        ("a TypeScript use", &[("lib.ts", "function area(n: number) { return n; }\nexport const lib = { area };\n"), ("use.ts", "import { lib } from './lib';\nlib.area(1);\n")], (1, 1, 4),
            Some(&["function area(n: number) { return n; }\nexport const lib = { zone: area };\n", "import { lib } from './lib';\nlib.zone(1);\n"])),
        ("a shorthand of an import", &[("lib.ts", "export function area(n: number) { return n; }\n"), ("use.ts", "import { area } from './lib';\nexport const box = { area };\narea(1);\n")], (1, 1, 21),
            Some(&["export function zone(n: number) { return n; }\n", "import { zone } from './lib';\nexport const box = { area: zone };\nzone(1);\n"])),
    ];
    for (number, (what, files, (asked, line, character), wanted)) in cases.iter().enumerate() {
        let dir = std::env::temp_dir().join(format!("craidd-ts-cjs-{}-{number}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        std::fs::write(dir.join("tsconfig.json"), r#"{"compilerOptions":{"allowJs":true,"checkJs":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler"},"include":["*"]}"#).unwrap();
        for (name, text) in files.iter() { std::fs::write(dir.join(name), text).unwrap(); }
        let own = tsc.clone();
        let adapter = TypeScriptAdapter::with("typescript", move |_| Ok(own.clone()), crate::commands::toolchain::version_line);
        let context = adapter.resolve(&ProjectRef { id: "ts".into(), name: "ts".into(), language: "typescript".into(), folder: dir.clone(), solution_root: dir.clone(),
            build_dir: None, build_root: None, build_refused: None }).unwrap();
        let session = Session::start(context.own_launch_spec(), Limits::default(), 1);
        let long = Duration::from_secs(20);
        assert!(session.wait_until(long, |s| s.phase == Phase::Ready || s.phase.is_terminal()));
        for (name, text) in files.iter() { session.open_document(&file_uri(&dir.join(name)), if name.ends_with(".ts") { "typescript" } else { "javascript" }, text).unwrap(); }
        let uri = file_uri(&dir.join(files[*asked].0));
        let (request, _) = session.begin_provider(ProviderKind::Rename, &uri, json!({ "position": { "line": line, "character": character }, "newName": "zone" })).unwrap();
        let Outcome::Result(answer) = request.wait(long) else { panic!("{what}: no rename") };
        let answer = super::commands::from_declaration(&session, answer, &uri, (*line, *character), "area", "zone", &dir)
            .and_then(|answer| super::commands::correct_shorthand(&session, answer, &uri, (*line, *character), "area", "zone"));
        match (answer, wanted) {
            (Err(why), None) => assert!(why.contains("would break this use"), "{what}: {why}"),
            (Ok(answer), Some(wanted)) => {
                let (_, changes) = super::rename::plan(&answer, "area", "zone", &dir, &[]).unwrap();
                for ((name, before), wanted) in files.iter().zip(wanted.iter()) {
                    let after = changes.iter().find(|c| c.path == dir.join(name)).map_or(before.to_string(), |c| String::from_utf8(c.to.clone()).unwrap());
                    assert_eq!(after, *wanted, "{what}: {name}");
                }
            }
            (answer, _) => panic!("{what}: {answer:?}"),
        }
        session.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
