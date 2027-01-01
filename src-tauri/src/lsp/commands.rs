//! Tauri surface for the language-server client. One registry per window
//! solution session; nothing is shared across windows. No command holds a
//! lock or blocks the async runtime across a server round trip: waits run
//! on blocking threads and are bounded.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{Manager, State, WebviewWindow};

use crate::ownership::{DiskProbe, LanguageFiles};
use crate::types::CraiddSolution;
use super::adapter::{file_uri, LanguageAdapter, ServerIdentity};
use super::delivery::StatusRecord;
use super::documents::{DocError, DocView};
use super::protocol::{LogLine, Outcome};
use super::registry::{LaunchDecision, LspRegistry};
use super::router::{project_ref, route_attach, AttachRoute, NotRouted, Route, SYMLINK_REASON};
use super::rust_adapter::RustAdapter;
use super::clangd_adapter::{contained_build_dir, ClangdAdapter};
use super::typescript_adapter::TypeScriptAdapter;
use super::providers::ProviderKind;
use super::session::{Batch, Limits, ProviderError, PullError, RequestError, Session};

/// ◇ Delivery batch bounds. The design sets them from G3 measurements,
/// which are not recorded yet; these are provisional safety values.
const BATCH_COUNT: usize = 256;
const BATCH_BYTES: usize = 1 << 20;
const BATCH_LOGS: usize = 500;
/// ◇ How long a delivery thread sleeps when nothing signals it.
const DELIVERY_IDLE: Duration = Duration::from_millis(250);
/// ◇ A pull that the server never answers resolves to no result.
const PULL_TIMEOUT: Duration = Duration::from_secs(30);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> { mutex.lock().unwrap_or_else(|p| p.into_inner()) }

/// `CRAIDD_LSP=0` disables the subsystem so G1 has a baseline on the same build.
fn enabled() -> bool { std::env::var("CRAIDD_LSP").map_or(true, |v| v != "0") }

struct Tracked {
    session: Session, identity: ServerIdentity, project_folder: PathBuf,
    /// The session root, the project it was resolved for, and the
    /// workspace's manifests (`None` when unknown) for decision 21.
    root: PathBuf,
    project: super::adapter::ProjectRef,
    /// The adapter's family: `typescript` for JavaScript projects too.
    language: String,
    members: Option<Vec<PathBuf>>,
    /// Content hash of each manifest when its last reload was sent.
    reloaded_against: HashMap<PathBuf, u64>,
    /// Every project whose documents attached to this session. A project
    /// whose identity changes moves to the new session (IDE run N9).
    projects: std::collections::HashSet<String>,
}

impl WindowLsp {
    /// Record that `project` attached to `generation` (creating the entry with
    /// `make` if needed), then supersede every other session of the same
    /// language that served this project: its identity no longer matches the
    /// project's (for clangd, another build directory; for any adapter, a
    /// changed toolchain). A session left serving no project is retired
    /// through the normal stop path. Returns the retired generations, whose
    /// documents the frontend reattaches.
    fn adopt(&self, generation: u64, project: &str, language: &str, make: impl FnOnce() -> Tracked) -> Vec<u64> {
        let retiring: Vec<(u64, Tracked)> = {
            let mut sessions = lock(&self.sessions);
            sessions.entry(generation).or_insert_with(make).projects.insert(project.to_string());
            let stale: Vec<u64> = sessions.iter()
                .filter(|(g, t)| **g != generation && t.language == language && t.projects.contains(project))
                .map(|(g, _)| *g).collect();
            let mut retiring = vec![];
            for old in stale {
                let tracked = sessions.get_mut(&old).expect("listed");
                tracked.projects.remove(project);
                if tracked.projects.is_empty() { retiring.push((old, sessions.remove(&old).expect("listed"))); }
            }
            retiring
        };
        let mut retired = vec![];
        for (old, tracked) in retiring {
            tracked.session.note(&format!("[lsp] superseded by session {generation}: the project's server configuration changed; its documents move there"));
            self.retire(old, tracked);
            retired.push(old);
        }
        retired
    }

    /// Stop a tracked session through the normal path, keeping it findable
    /// while it stops (the delivery of its terminal status needs acknowledgements).
    fn retire(&self, generation: u64, tracked: Tracked) {
        {
            let mut retired = lock(&self.retired);
            retired.retain(|_, old| !old.status().phase.is_terminal());
            retired.insert(generation, tracked.session.clone());
        }
        if let Some(adapter) = self.adapters.iter().find(|a| a.language() == tracked.language) { adapter.forget(&tracked.project_folder); }
        self.registry.retire(&tracked.identity);
        // A session that already ended is no longer in the registry: stopping it again changes nothing.
        tracked.session.stop();
    }
}

pub(super) struct WindowLsp {
    pub(super) registry: LspRegistry,
    adapters: Vec<Box<dyn LanguageAdapter>>,
    sessions: Mutex<HashMap<u64, Tracked>>,
    /// Sessions a restart took out of `sessions` that are still stopping. Their delivery thread keeps sending until the
    /// terminal status, and each batch needs its acknowledgement, so `lsp_ack` must still find them.
    retired: Mutex<HashMap<u64, Session>>,
}

/// The live session if there is one, else a retired one that is still stopping.
fn find_session<T: Clone>(live: &HashMap<u64, T>, retired: &HashMap<u64, T>, generation: u64) -> Option<T> {
    live.get(&generation).or_else(|| retired.get(&generation)).cloned()
}

pub(crate) struct LspManager {
    windows: Mutex<HashMap<String, Arc<WindowLsp>>>,
    channels: Arc<Mutex<HashMap<String, Channel<LspEvent>>>>,
    rust: Arc<RustAdapter>,
    clangd: Arc<ClangdAdapter>,
    typescript: Arc<TypeScriptAdapter>,
    /// One file watcher per server root for the whole app; it feeds each window's own server.
    watch: super::watcher::WatchHub,
    javascript: Arc<TypeScriptAdapter>,
    renames: Arc<super::rename::Renames>,
}

impl Default for LspManager {
    fn default() -> Self {
        Self { windows: Mutex::default(), channels: Arc::default(), rust: Arc::new(RustAdapter::new()), clangd: Arc::new(ClangdAdapter::new()),
            typescript: Arc::new(TypeScriptAdapter::new("typescript")), javascript: Arc::new(TypeScriptAdapter::new("javascript")), watch: Default::default(), renames: Default::default() }
    }
}

/// Adapters are shared across windows so their discovery caches (for Rust,
/// `cargo metadata`) survive a solution reopen. Sessions are never shared:
/// each window's registry starts its own servers (S2-14).
struct Shared<A: LanguageAdapter>(Arc<A>);
impl<A: LanguageAdapter> LanguageAdapter for Shared<A> {
    fn language(&self) -> &'static str { self.0.language() }
    fn document_extensions(&self) -> &'static [&'static str] { self.0.document_extensions() }
    fn resolve(&self, project: &super::adapter::ProjectRef) -> Result<super::adapter::ServerContext, super::adapter::ResolveNote> { self.0.resolve(project) }
    fn configuration_section(&self) -> &'static str { self.0.configuration_section() }
    fn workspace_layout(&self, project: &super::adapter::ProjectRef) -> Option<(PathBuf, Vec<PathBuf>)> { self.0.workspace_layout(project) }
    fn language_id(&self, path: &Path) -> Option<&'static str> { self.0.language_id(path) }
    fn is_manifest(&self, path: &Path) -> bool { self.0.is_manifest(path) }
    fn manifests_recheck(&self) -> bool { self.0.manifests_recheck() }
    fn family(&self) -> &'static str { self.0.family() }
    fn target_language_id(&self, path: &Path) -> Option<&'static str> { self.0.target_language_id(path) }
    fn forget(&self, folder: &Path) { self.0.forget(folder) }
}

/// The selected configuration's CMake slot for one project, from the
/// frontend (S2-12): `target` is the project's `.craidd` path, `cwd` and
/// `args` the resolved slot. The backend only validates containment.
#[derive(Clone, Debug, serde::Deserialize)]
pub(crate) struct BuildSlot { pub target: String, pub cwd: String, pub args: Vec<String> }

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LspEvent { session: u64, batch: Batch }

impl LspManager {
    pub(super) fn window(&self, label: &str) -> Arc<WindowLsp> {
        lock(&self.windows).entry(label.into()).or_insert_with(|| Arc::new(WindowLsp {
            registry: LspRegistry::new(Limits::default()),
            adapters: vec![Box::new(Shared(self.rust.clone())), Box::new(Shared(self.clangd.clone())),
                Box::new(Shared(self.typescript.clone())), Box::new(Shared(self.javascript.clone()))],
            sessions: Mutex::default(),
            retired: Mutex::default(),
        })).clone()
    }

    fn session(&self, label: &str, generation: u64) -> Result<Session, String> {
        let window = lock(&self.windows).get(label).cloned().ok_or("no language-server session for this window")?;
        let live: HashMap<u64, Session> = lock(&window.sessions).iter().map(|(g, t)| (*g, t.session.clone())).collect();
        let retired = lock(&window.retired);
        find_session(&live, &retired, generation).ok_or_else(|| format!("language-server session {generation} is gone"))
    }

    /// Solution or window close: every session stops through the normal
    /// stop path, on background threads. Never waits for a server.
    pub(crate) fn close_window_solution(&self, label: &str) {
        self.renames.forget(label);
        if let Some(window) = lock(&self.windows).remove(label) { window.registry.stop_all(); }
    }

    fn start_delivery(&self, label: &str, window: &Arc<WindowLsp>, session: Session) {
        let channels = self.channels.clone();
        let (label, window) = (label.to_string(), Arc::downgrade(window));
        // Not a session-tracked thread: teardown must never wait on the frontend.
        let _ = std::thread::Builder::new().name("lsp delivery".into()).spawn(move || deliver(&label, &window, &channels, &session));
    }
}

fn deliver(label: &str, window: &Weak<WindowLsp>, channels: &Mutex<HashMap<String, Channel<LspEvent>>>, session: &Session) {
    let generation = session.status().generation;
    loop {
        // The window's solution closed: nobody is listening for this session any more.
        if window.upgrade().is_none() { return; }
        if let Some(batch) = session.next_batch(BATCH_COUNT, BATCH_BYTES, BATCH_LOGS) {
            let terminal = batch.status.as_ref().is_some_and(|s| s.phase.is_terminal());
            let channel = lock(channels).get(label).cloned();
            match channel {
                Some(channel) => { if channel.send(LspEvent { session: generation, batch }).is_err() { session.ack_batch(); } }
                // No subscriber yet: the state stays pullable; release the gate.
                None => session.ack_batch(),
            }
            if terminal { return; }
        }
        session.wait_for_delivery(DELIVERY_IDLE);
    }
}

#[tauri::command]
pub(crate) fn lsp_enabled() -> bool { enabled() }

/// The window's delivery channel. A page subscribes once, before it attaches
/// anything. A reload, or showing a hidden window, is a new page: every live
/// session drops the old page's documents, then re-sends its status and its
/// acknowledgement gate opens.
#[tauri::command]
pub(crate) fn lsp_subscribe(window: WebviewWindow, state: State<'_, LspManager>, channel: Channel<LspEvent>) {
    lock(&state.channels).insert(window.label().into(), channel);
    state.renames.forget(window.label());
    if let Some(lsp) = lock(&state.windows).get(window.label()).cloned() {
        for tracked in lock(&lsp.sessions).values() { tracked.session.take_over(); tracked.session.reset_delivery(); }
    }
}

/// `rename_all` on an enum renames only the variants; `rename_all_fields`
/// is what camel-cases the struct variants' keys that bridge.ts reads.
#[derive(Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub(crate) enum AttachReply {
    Routed {
        session: u64, uri: String, canonical: String, language_id: String,
        project_id: String, project_name: String, launched: bool,
        server: String, version: String, root: String, notes: Vec<String>, status: StatusRecord,
        /// The presented path is unowned only because a symlink is in it; the registration is by its owned canonical path (decision 52).
        via_symlink: bool,
        /// Present when the session's diagnostics are guesses (IDE run N1).
        provisional: Option<super::adapter::Provisional>,
        /// Sessions this attach retired because the project's identity changed (IDE run N9).
        superseded: Vec<u64>,
        /// Which completion items need Craidd's safe accept (`None`: every item with `data`).
        owned_accept_key: Option<&'static str>,
        /// Text the frontend adds to this server's diagnostics.
        diagnostic_notes: Vec<super::adapter::DiagnosticNote>,
    },
    /// Unowned because of a symlink, and the real file is not project-owned either (decision 52, Option A).
    Symlinked { reason: String },
    /// Not an error and no warning: this file has no language server.
    NotRouted { reason: String },
    /// Revalidation failed or the solution is closing; simply no launch.
    Skipped { reason: String },
    /// The project routes but the server cannot be resolved (not installed, …).
    Unavailable { reason: String },
    Disabled,
}

fn not_routed(reason: NotRouted) -> String {
    match reason {
        NotRouted::NoOwner => "no owning project".into(),
        NotRouted::Ambiguous(names) => format!("owned by more than one project: {}", names.join(", ")),
        NotRouted::ConfigFacet => "a project configuration file".into(),
        NotRouted::NoLanguage => "the owning project declares no language".into(),
        NotRouted::NoAdapter(language) => format!("no language server for {}", crate::commands::toolchain::language_name(&language)),
        NotRouted::NotADocument => "not a source document for this language".into(),
    }
}

/// Route a file and get or start its session (the deferred launch's
/// backend half). The frontend has already revalidated what it owns:
/// solution open, document visible and active, startup finished.
#[tauri::command]
pub(crate) async fn lsp_attach(window: WebviewWindow, state: State<'_, LspManager>, file: String,
    solution: CraiddSolution, languages: HashMap<String, LanguageFiles>, reason: String,
    builds: Option<Vec<BuildSlot>>) -> Result<AttachReply, String> {
    if !enabled() { return Ok(AttachReply::Disabled); }
    let label = window.label().to_string();
    crate::open_solutions::note(&label, Path::new(&solution.root));
    let lsp = state.window(&label);
    let worker = lsp.clone();
    let hub = state.watch.clone();
    let started = Instant::now();
    let reply = tauri::async_runtime::spawn_blocking(move || -> Result<(AttachReply, Option<(Session, Vec<String>)>), String> {
        let path = PathBuf::from(&file);
        let lookup = |language: &str| languages.get(language).cloned();
        let canonicalize = |p: &Path| std::fs::canonicalize(p).ok();
        let (project, adapter, via_symlink, path) = match route_attach(&path, &solution, &lookup, &DiskProbe, &worker.adapters, &canonicalize) {
            AttachRoute::Plain(Route::NotRouted(reason)) => return Ok((AttachReply::NotRouted { reason: not_routed(reason) }, None)),
            AttachRoute::Plain(Route::Routed { project, adapter }) => (project, adapter, false, path),
            AttachRoute::Alias { canonical, project, adapter } => (project, adapter, true, canonical),
            AttachRoute::SymlinkUnowned => return Ok((AttachReply::Symlinked { reason: SYMLINK_REASON.into() }, None)),
        };
        let mut reference = project_ref(&solution, project);
        let (build, refused) = build_dir_for(&project.path, builds.as_deref().unwrap_or_default());
        (reference.build_dir, reference.build_root) = build.map_or((None, None), |(dir, root)| (Some(dir), Some(root)));
        // The adapter words a refusal itself, so its notes never contradict it (IDE run N5).
        reference.build_refused = refused;
        let context = adapter.resolve(&reference);
        let (notes, server, version, root, language_id, launch_lines, provisional, owned_accept_key, diagnostic_notes) = match &context {
            Ok(c) => (c.notes.clone(), c.implementation.path.display().to_string(), c.implementation.version.clone(),
                c.root.display().to_string(), adapter.language_id(&path).unwrap_or(c.lsp_language_id).to_string(), c.launch_lines.clone(),
                c.provisional.clone(), c.owned_accept_key, c.diagnostic_notes.clone()),
            Err(note) => return Ok((AttachReply::Unavailable { reason: note.0.clone() }, None)),
        };
        let identity = context.as_ref().ok().map(|c| c.identity());
        let session_root = context.as_ref().map(|c| c.root.clone()).unwrap_or_default();
        let members = context.as_ref().ok().and_then(|c| c.manifests.clone());
        let watch = context.as_ref().ok().and_then(|c| c.watch);
        let (session, launched) = match worker.registry.revalidate_and_ensure(context) {
            LaunchDecision::Skip(reason) => return Ok((AttachReply::Skipped { reason: reason.into() }, None)),
            LaunchDecision::Attach(session) => (session, false),
            LaunchDecision::Launch(session) => (session, true),
        };
        let generation = session.status().generation;
        let superseded = worker.adopt(generation, &reference.id, adapter.family(), || Tracked {
            session: session.clone(), identity: identity.expect("resolved"), project_folder: reference.folder.clone(), root: session_root.clone(),
            project: reference.clone(), language: adapter.family().into(), members, reloaded_against: HashMap::new(),
            projects: Default::default() });
        if let (true, Some(rules)) = (launched, watch) { hub.subscribe(&session_root, rules, Box::new(session.clone())); }
        let canonical = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone()).display().to_string();
        Ok((AttachReply::Routed {
            session: generation, uri: file_uri(&path), canonical, language_id,
            project_id: project.id.clone(), project_name: project.name.clone(), launched,
            server, version, root, notes, status: session.status(), via_symlink, provisional, superseded,
            owned_accept_key, diagnostic_notes,
        }, launched.then_some((session, launch_lines))))
    }).await.map_err(|e| e.to_string())??;
    if let (AttachReply::Routed { session: generation, launched: true, .. }, Some((session, launch_lines))) = &reply {
        // One log for G1: why the launch fired and how long resolution took.
        session.note(&format!("[lsp] launch {generation} ({reason}) after {} ms of resolution", started.elapsed().as_millis()));
        for line in launch_lines { session.note(line); }
        state.start_delivery(&label, &lsp, session.clone());
    }
    Ok(reply.0)
}

/// The contained build directory of the project's selected slot and the
/// folder it is contained in, or why a slot was refused. No slot is `None`.
pub(crate) fn build_dir_for(project_path: &str, builds: &[BuildSlot]) -> (Option<(PathBuf, PathBuf)>, Option<String>) {
    let Some(slot) = builds.iter().find(|slot| slot.target == project_path) else { return (None, None) };
    match contained_build_dir(Path::new(&slot.cwd), &slot.args) {
        Ok(found) => (Some(found), None),
        Err(why) => (None, Some(why)),
    }
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Attribution { path: String, project_id: Option<String>, project_name: Option<String>, ambiguous: Vec<String> }

/// Project attribution through the single ownership resolver (the one the
/// Explorer uses): explicit includes, config-facet files and ambiguity
/// included. Not owned means external.
pub(crate) fn attribute(paths: &[String], solution: &CraiddSolution, languages: &HashMap<String, LanguageFiles>,
    probe: &dyn crate::ownership::TreeProbe) -> Vec<Attribution> {
    let lookup = |language: &str| languages.get(language).cloned();
    paths.iter().map(|path| match crate::ownership::owning_project(solution, std::path::Path::new(path), &lookup, probe) {
        crate::ownership::Ownership::Owned { project, .. } =>
            Attribution { path: path.clone(), project_id: Some(project.id.clone()), project_name: Some(project.name.clone()), ambiguous: vec![] },
        crate::ownership::Ownership::NotOwned => Attribution { path: path.clone(), project_id: None, project_name: None, ambiguous: vec![] },
        crate::ownership::Ownership::Ambiguous(found) =>
            Attribution { path: path.clone(), project_id: None, project_name: None, ambiguous: found.iter().map(|p| p.name.clone()).collect() },
    }).collect()
}

#[tauri::command]
pub(crate) async fn lsp_attribute(paths: Vec<String>, solution: CraiddSolution, languages: HashMap<String, LanguageFiles>) -> Result<Vec<Attribution>, String> {
    tauri::async_runtime::spawn_blocking(move || attribute(&paths, &solution, &languages, &DiskProbe)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn lsp_open(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String,
    language_id: String, text: String) -> Result<DocView, DocError> {
    let session = state.session(window.label(), session).map_err(|_| DocError::Closed)?;
    session.open_document(&uri, &language_id, &text)
}

#[tauri::command]
pub(crate) fn lsp_change(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String,
    epoch: u64, changes: Vec<Value>) -> Result<DocView, DocError> {
    let session = state.session(window.label(), session).map_err(|_| DocError::Closed)?;
    session.change_document(&uri, epoch, changes)
}

#[tauri::command]
pub(crate) fn lsp_mark_desynced(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String,
    reason: String) -> Result<DocView, DocError> {
    let session = state.session(window.label(), session).map_err(|_| DocError::Closed)?;
    session.mark_desynced(&uri, &reason)
}

#[tauri::command]
pub(crate) fn lsp_resync(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String,
    text: String) -> Result<DocView, DocError> {
    let session = state.session(window.label(), session).map_err(|_| DocError::Closed)?;
    session.resync_document(&uri, &text)
}

#[tauri::command]
pub(crate) fn lsp_save(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String,
    text: String) -> Result<DocView, DocError> {
    let session = state.session(window.label(), session).map_err(|_| DocError::Closed)?;
    session.save_document(&uri, &text)
}

#[tauri::command]
pub(crate) fn lsp_close(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String) -> Result<(), DocError> {
    let session = state.session(window.label(), session).map_err(|_| DocError::Closed)?;
    session.close_document(&uri)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub(crate) enum PullReply {
    /// The report as the server sent it (`full` or `unchanged`).
    Report { report: Value },
    /// Cancelled, content modified, timed out or the session ended.
    NoResult,
    /// The server asked for the pull to be sent again later.
    Retrigger,
    /// Not admitted (writer reserve or pending cap): flag pull-needed.
    Busy,
    /// Not open or desynced: nothing to pull until it is synced.
    NotSynced,
    /// The workspace has not reported ready; the first pull waits (decision 20).
    NotReady,
    Disabled,
    Error { code: i64, message: String },
}

#[tauri::command]
pub(crate) async fn lsp_pull(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String,
    previous_result_id: Option<String>) -> Result<PullReply, String> {
    let session = state.session(window.label(), session)?;
    let request = match session.begin_pull(&uri, previous_result_id.as_deref()) {
        Ok(request) => request,
        Err(PullError::Disabled) => return Ok(PullReply::Disabled),
        Err(PullError::NotReady) => return Ok(PullReply::NotReady),
        Err(PullError::NotSynced) => return Ok(PullReply::NotSynced),
        Err(PullError::Request(RequestError::Busy)) => return Ok(PullReply::Busy),
        Err(PullError::Request(_)) => return Ok(PullReply::NoResult),
    };
    let id = request.id;
    let canceller = session.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let outcome = request.wait(PULL_TIMEOUT);
        if outcome == Outcome::NoResult { canceller.cancel(id); }
        canceller.finish_pull(&uri, id);
        outcome
    }).await.map_err(|e| e.to_string())?;
    Ok(match outcome {
        Outcome::Result(report) => PullReply::Report { report },
        Outcome::NoResult => PullReply::NoResult,
        Outcome::Retrigger => PullReply::Retrigger,
        Outcome::Error { code, message } => PullReply::Error { code, message },
    })
}

/// A provider reply (Stage 1c, decision 40): the document's epoch and uri are echoed so the
/// frontend can reject it against the epoch and `versionId` it captured at request time.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub(crate) enum ProviderReply {
    Result { epoch: u64, uri: String, value: Value },
    /// Cancelled, superseded, timed out, `ContentModified`, `ServerCancelled` or the session ended.
    NoResult { epoch: u64, uri: String },
    Busy,
    NotSynced,
    Disabled,
    Error { code: i64, message: String },
}

const CONTENT_MODIFIED: i64 = -32801;
const SERVER_CANCELLED: i64 = -32802;

/// Shared by the typed commands below: begin, wait off the async thread, cancel on no result.
async fn run_provider(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, kind: ProviderKind, params: Value)
    -> Result<ProviderReply, String> {
    let session = state.session(window.label(), session)?;
    let original = params.clone();
    let (request, epoch) = match session.begin_provider(kind, &uri, params) {
        Ok(started) => started,
        Err(ProviderError::Disabled) => return Ok(ProviderReply::Disabled),
        Err(ProviderError::NotSynced) => return Ok(ProviderReply::NotSynced),
        Err(ProviderError::Busy) | Err(ProviderError::Request(RequestError::Busy)) => return Ok(ProviderReply::Busy),
        Err(ProviderError::Request(_)) => return Ok(ProviderReply::NoResult { epoch: 0, uri }),
    };
    let id = request.id;
    let canceller = session.clone();
    let finished = uri.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let outcome = request.wait(kind.timeout());
        if outcome == Outcome::NoResult { canceller.cancel(id); }
        if matches!(kind, ProviderKind::Definition | ProviderKind::References) {
            if let Outcome::Result(value) = &outcome { canceller.record_returned(value); }
        }
        canceller.finish_provider(&finished, kind, id);
        outcome
    }).await.map_err(|e| e.to_string())?;
    // Resolve: only the lazily declared properties are taken; anything else the server changed is ignored and logged.
    if kind == ProviderKind::CompletionResolve {
        if let Outcome::Result(resolved) = &outcome {
            let (merged, ignored) = super::caps::merge_resolved(&original, resolved, true);
            if !ignored.is_empty() { session.note(&format!("[lsp] completion resolve changed {} (ignored)", ignored.join(", "))); }
            return Ok(reply_for(Outcome::Result(merged), epoch, uri));
        }
    }
    Ok(reply_for(outcome, epoch, uri))
}

/// `ContentModified` and `ServerCancelled` are "no result", never errors.
pub(crate) fn reply_for(outcome: Outcome, epoch: u64, uri: String) -> ProviderReply {
    match outcome {
        Outcome::Result(value) => ProviderReply::Result { epoch, uri, value },
        Outcome::NoResult | Outcome::Retrigger => ProviderReply::NoResult { epoch, uri },
        Outcome::Error { code, .. } if code == CONTENT_MODIFIED || code == SERVER_CANCELLED => ProviderReply::NoResult { epoch, uri },
        Outcome::Error { code, message } => ProviderReply::Error { code, message },
    }
}

fn at(line: u32, character: u32) -> Value { json!({ "position": { "line": line, "character": character } }) }

#[tauri::command]
pub(crate) async fn lsp_hover(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32)
    -> Result<ProviderReply, String> {
    run_provider(window, state, session, uri, ProviderKind::Hover, at(line, character)).await
}

#[tauri::command]
pub(crate) async fn lsp_definition(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32)
    -> Result<ProviderReply, String> {
    run_provider(window, state, session, uri, ProviderKind::Definition, at(line, character)).await
}

#[tauri::command]
pub(crate) async fn lsp_references(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32,
    include_declaration: bool) -> Result<ProviderReply, String> {
    let mut params = at(line, character);
    params["context"] = json!({ "includeDeclaration": include_declaration });
    run_provider(window, state, session, uri, ProviderKind::References, params).await
}

/// `trigger_kind` is the LSP value (1 invoked, 2 trigger character, 3 content change); `active` is the
/// signature help Monaco is showing, echoed back on a re-trigger.
#[tauri::command]
pub(crate) async fn lsp_signature_help(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32,
    trigger_kind: u8, trigger_character: Option<String>, is_retrigger: bool, active: Option<Value>) -> Result<ProviderReply, String> {
    let mut params = at(line, character);
    params["context"] = json!({ "triggerKind": trigger_kind, "isRetrigger": is_retrigger });
    if let (2, Some(ch)) = (trigger_kind, trigger_character) { params["context"]["triggerCharacter"] = Value::String(ch); }
    if let Some(active) = active.filter(Value::is_object) { params["context"]["activeSignatureHelp"] = active; }
    run_provider(window, state, session, uri, ProviderKind::SignatureHelp, params).await
}

/// Quick fixes only, for the diagnostics the frontend shows in `range`.
#[tauri::command]
pub(crate) async fn lsp_code_action(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, range: Value, diagnostics: Value,
    trigger_kind: u8) -> Result<ProviderReply, String> {
    let params = json!({ "range": range, "context": { "diagnostics": diagnostics, "only": ["quickfix"], "triggerKind": trigger_kind } });
    run_provider(window, state, session, uri, ProviderKind::CodeAction, params).await
}

#[tauri::command]
pub(crate) async fn lsp_prepare_rename(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32)
    -> Result<ProviderReply, String> {
    run_provider(window, state, session, uri, ProviderKind::PrepareRename, at(line, character)).await
}

const NO_ANSWER: &str = "The language server gave no answer. Nothing was changed.";

/// A rename asked for at a use of an import, asked again at the declaration,
/// so it reaches the whole project. The first answer stands where the name is
/// not the declared one, or renaming the declaration would not reach that use.
/// A name declared outside the solution is refused, not given a local alias.
/// Asked at a shorthand `{ name }`, the server renames an import of that name
/// without its export, so there the question is asked at the import instead.
pub(super) fn from_declaration(session: &Session, answer: Value, uri: &str, asked: (u32, u32), old: &str, new: &str, root: &Path) -> Result<Value, String> {
    let (mut answer, (mut line, mut character)) = (answer, asked);
    let place = super::rename::Position { line, character };
    let file = super::providers::uri_path(uri);
    if super::rename::kept_properties(&answer, old, new).iter().any(|(path, e)| Some(path) == file.as_ref() && e.range.start <= place && place <= e.range.end) {
        let mut here = at(line, character);
        here["textDocument"] = json!({ "uri": uri });
        let found = session.follow_up(ProviderKind::Definition, here).ok_or(NO_ANSWER)?;
        let local = found.as_array().into_iter().flatten().find(|place| place["uri"].as_str().and_then(super::providers::uri_path) == file);
        if let Some(start) = local.and_then(|place| serde_json::from_value::<super::rename::Position>(place["range"]["start"].clone()).ok()) {
            let there = json!({ "textDocument": { "uri": uri }, "position": start, "newName": new });
            answer = session.follow_up(ProviderKind::Rename, there).ok_or(NO_ANSWER)?;
            (line, character) = (start.line, start.character);
        }
    }
    if !super::rename::only_aliases(&answer, old, new) { return Ok(answer); }
    let mut here = at(line, character);
    here["textDocument"] = json!({ "uri": uri });
    let found = session.follow_up(ProviderKind::Definition, here).unwrap_or_default();
    for place in found.as_array().into_iter().flatten() {
        let mut there = json!({ "textDocument": { "uri": place["uri"] }, "position": place["range"]["start"] });
        if session.follow_up(ProviderKind::PrepareRename, there.clone()).is_none_or(|v| v["placeholder"] != old) { continue; }
        there["newName"] = json!(new);
        if let Some(whole) = session.follow_up(ProviderKind::Rename, there).filter(|whole| super::rename::reaches(whole, uri, line, character)) { return Ok(whole); }
    }
    let outside: Vec<Option<String>> = found.as_array().into_iter().flatten().map(|place| super::rename::declared_outside(place["uri"].as_str()?, root)).collect();
    match outside.first() {
        Some(Some(why)) if outside.iter().all(Option::is_some) => Err(format!("\"{old}\" is not declared in the solution's own code: {why}.")),
        _ => Ok(answer),
    }
}

/// Correct or refuse what the server gets wrong for CommonJS. It writes
/// `{ old: new }` in `module.exports = { old }` whichever of the two was
/// renamed, the property or the function it holds. Asked at that very place it
/// means the function, so if those edits are not in the answer, only the
/// property was renamed and `{ new: old }` is right.
pub(super) fn correct_shorthand(session: &Session, mut answer: Value, uri: &str, (line, character): (u32, u32), old: &str, new: &str) -> Result<Value, String> {
    let (mut settled, mut wrong) = (vec![], vec![]);
    for (path, edit) in super::rename::kept_properties(&answer, old, new) {
        if settled.contains(&(path.clone(), edit.range.clone())) { continue; }
        let there = json!({ "textDocument": { "uri": super::adapter::file_uri(&path) }, "position": edit.range.start, "newName": new });
        let own = session.follow_up(ProviderKind::Rename, there)
            .ok_or_else(|| format!("The language server did not say what \"{old}\" is in {}. Nothing was changed.", path.display()))?;
        if super::rename::includes(&answer, &own, &path) { settled.extend(super::rename::kept_properties(&own, old, new).into_iter().map(|(p, e)| (p, e.range))); }
        else { wrong.push((path, edit)); }
    }
    super::rename::turn_round(&mut answer, &wrong, old, new);
    if !super::rename::reaches(&answer, uri, line, character) {
        return Err(format!("The language server would rename \"{old}\" where it is declared but not here, which would break this use. It does this for names exported with \"exports.{old} = …\"."));
    }
    Ok(answer)
}

/// Ask for a rename and check every file it would change. Writes nothing: the
/// reply is what to show the user, and a ticket for `lsp_rename_write`.
/// `tabs` are the files this window has open.
#[tauri::command]
pub(crate) async fn lsp_rename(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32,
    old_name: String, new_name: String, tabs: Vec<String>) -> Result<ProviderReply, String> {
    let label = window.label().to_string();
    let app = window.app_handle().clone();
    let root = crate::open_solutions::root_of(&label).ok_or("No solution is open")?;
    let server = state.session(&label, session)?;
    let mut params = at(line, character);
    params["newName"] = json!(new_name);
    let (epoch, uri, answer) = match run_provider(window, state.clone(), session, uri, ProviderKind::Rename, params).await? {
        ProviderReply::Result { epoch, uri, value } => (epoch, uri, value),
        other => return Ok(other),
    };
    let refused = |message: String| Ok(ProviderReply::Error { code: 0, message });
    let own = label.clone();
    let asked = uri.clone();
    let planned = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let answer = from_declaration(&server, answer, &asked, (line, character), &old_name, &new_name, &root)?;
        let answer = correct_shorthand(&server, answer, &asked, (line, character), &old_name, &new_name)?;
        let (files, changes) = super::rename::plan(&answer, &old_name, &new_name, &root, &tabs)?;
        let notes = super::rename::notes(&answer, &old_name, &new_name);
        let paths: Vec<PathBuf> = files.iter().map(|f| PathBuf::from(&f.path)).collect();
        match crate::commands::linked_windows::unsaved_elsewhere(&app, &own, &paths) { Some(why) => Err(why), None => Ok((files, changes, notes)) }
    }).await.map_err(|e| e.to_string())?;
    match planned {
        Err(why) => refused(why),
        Ok((files, changes, notes)) => {
            let ticket = state.renames.planned(&label, changes);
            Ok(ProviderReply::Result { epoch, uri, value: serde_json::to_value(super::rename::Plan { ticket, files, notes }).map_err(|e| e.to_string())? })
        }
    }
}

/// Write a plan's unopened files, or put an applied rename's back: all or none.
#[tauri::command]
pub(crate) async fn lsp_rename_write(window: WebviewWindow, state: State<'_, LspManager>, ticket: u64, revert: bool) -> Result<(), String> {
    let label = window.label().to_string();
    let root = crate::open_solutions::root_of(&label).ok_or("No solution is open")?;
    let (renames, watch) = (state.renames.clone(), state.watch.clone());
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(why) = crate::commands::linked_windows::unsaved_elsewhere(&app, &label, &renames.paths(&label, ticket, revert)) { return Err(why); }
        for path in renames.write(&label, ticket, revert, &root)? { watch.touched(&path); }
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

/// `trigger_kind` is the LSP value (1 invoked, 2 trigger character, 3 re-trigger for an incomplete list).
#[tauri::command]
pub(crate) async fn lsp_completion(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, line: u32, character: u32,
    trigger_kind: u8, trigger_character: Option<String>) -> Result<ProviderReply, String> {
    let mut params = at(line, character);
    params["context"] = json!({ "triggerKind": trigger_kind });
    if let (2, Some(ch)) = (trigger_kind, trigger_character) { params["context"]["triggerCharacter"] = Value::String(ch); }
    run_provider(window, state, session, uri, ProviderKind::Completion, params).await
}

/// Resolve one completion item. The original server item goes back untouched (its `data` byte-identical).
#[tauri::command]
pub(crate) async fn lsp_completion_resolve(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, item: Value)
    -> Result<ProviderReply, String> {
    if !item.is_object() { return Ok(ProviderReply::NoResult { epoch: 0, uri }); }
    run_provider(window, state, session, uri, ProviderKind::CompletionResolve, item).await
}

#[tauri::command]
pub(crate) async fn lsp_document_symbol(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String)
    -> Result<ProviderReply, String> {
    run_provider(window, state, session, uri, ProviderKind::DocumentSymbol, json!({})).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TargetFile {
    path: String, text: String,
    /// The id to open it with; `None` keeps the originating document's.
    language_id: Option<&'static str>,
}

/// Read an unowned navigation target (decision 49): only a path this session returned, text only, size-capped, never written.
#[tauri::command]
pub(crate) async fn lsp_read_target(window: WebviewWindow, state: State<'_, LspManager>, session: u64, path: String) -> Result<TargetFile, String> {
    let generation = session;
    let session = state.session(window.label(), generation)?;
    let lsp = state.window(window.label());
    tauri::async_runtime::spawn_blocking(move || session.read_target(Path::new(&path)).map(|(path, text)| {
        let family = lock(&lsp.sessions).get(&generation).map(|t| t.language.clone());
        let language_id = lsp.adapters.iter().find(|a| Some(a.language()) == family.as_deref()).and_then(|a| a.target_language_id(Path::new(&path)));
        TargetFile { path, text, language_id }
    }))
        .await.map_err(|e| e.to_string())?
}

/// Monaco's cancellation token fired: cancel this kind's in-flight request for the document.
#[tauri::command]
pub(crate) fn lsp_cancel_provider(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String, kind: ProviderKind)
    -> Result<(), String> {
    state.session(window.label(), session)?.cancel_provider(&uri, kind);
    Ok(())
}

/// A change restarted the document's debounce: its in-flight pull is cancelled.
#[tauri::command]
pub(crate) fn lsp_cancel_pull(window: WebviewWindow, state: State<'_, LspManager>, session: u64, uri: String) -> Result<(), String> {
    state.session(window.label(), session)?.cancel_pull(&uri);
    Ok(())
}

/// Only manifests can trigger anything; `Cargo.lock` and other files never do.
pub(crate) fn is_manifest(path: &Path) -> bool { path.file_name().and_then(|n| n.to_str()) == Some("Cargo.toml") }

/// Decision 33: affected means actual workspace membership: the root
/// manifest the session was started with, or a package manifest listed by a
/// successful `cargo metadata` result (`known`: the last one kept by the
/// session, and the fresh one if the change left the workspace resolvable).
/// A nested separate crate, a manifest under `target/` or in a vendored
/// directory is not a member. If metadata never succeeded, membership is
/// unknown beyond the root manifest: a broken member is not recognised and
/// recovery is the manual restart.
pub(crate) fn manifest_affects(path: &Path, root: &Path, known: &[&[PathBuf]]) -> bool {
    let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let path = canon(path);
    path == canon(&root.join("Cargo.toml")) || known.iter().any(|members| members.iter().any(|p| canon(p) == path))
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ManifestAction { Nothing, Reload, Restart }

/// Decision 21/33 bounds. A change that moved the workspace root is a new
/// server identity: a clean restart (A1), never a reload. Otherwise a reload
/// only for a Ready session whose health is not `ok` (a healthy server reloads
/// by itself, measured) and whose manifest content differs from the last reload.
pub(crate) fn manifest_action(affected: bool, root_changed: bool, ready: bool, healthy: bool, same_as_last_reload: bool) -> ManifestAction {
    if !affected { ManifestAction::Nothing }
    else if root_changed { ManifestAction::Restart }
    else if ready && !healthy && !same_as_last_reload { ManifestAction::Reload }
    else { ManifestAction::Nothing }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestReply {
    reloaded: Vec<u64>, restarted: Vec<u64>,
    /// The project must be resolved again: its root, notes or provisional state can have changed.
    recheck: bool,
}

/// Craidd saved, or reloaded from disk, the manifest at `path`. A manifest
/// changed by another program is not detected here (the accepted
/// external-change limitation); the manual restart stays.
#[tauri::command]
pub(crate) async fn lsp_manifest_changed(window: WebviewWindow, state: State<'_, LspManager>, path: String) -> Result<ManifestReply, String> {
    let Some(lsp) = lock(&state.windows).get(window.label()).cloned() else { return Ok(ManifestReply::default()); };
    let path = PathBuf::from(path);
    state.watch.touched(&path);
    // Optional adapter hook (decision 21): only an adapter that has manifests reacts; clangd has none.
    if !lsp.adapters.iter().any(|a| a.is_manifest(&path)) { return Ok(ManifestReply::default()); }
    tauri::async_runtime::spawn_blocking(move || {
        let content = std::fs::read(&path).ok().map(|bytes| super::adapter::configuration_identity(&Value::String(String::from_utf8_lossy(&bytes).into()), &[], &[]));
        let watches = |language: &str| lsp.adapters.iter().any(|a| a.language() == language && !a.manifests_recheck() && a.is_manifest(&path));
        let recheck = lsp.adapters.iter().any(|a| a.manifests_recheck() && a.is_manifest(&path));
        let candidates: Vec<(u64, super::adapter::ProjectRef, String)> = lock(&lsp.sessions).iter()
            .filter(|(_, t)| watches(&t.language))
            .map(|(generation, t)| (*generation, t.project.clone(), t.language.clone())).collect();
        let mut reply = ManifestReply { recheck, ..Default::default() };
        for (generation, project, language) in candidates {
            // Fresh layout through the adapter's stamp-keyed cache (bounded `cargo metadata`).
            let fresh = lsp.adapters.iter().find(|a| a.language() == language).and_then(|a| a.workspace_layout(&project));
            let mut sessions = lock(&lsp.sessions);
            let Some(tracked) = sessions.get_mut(&generation) else { continue; };
            let mut known: Vec<&[PathBuf]> = vec![];
            if let Some(members) = &tracked.members { known.push(members); }
            if let Some((_, members)) = &fresh { known.push(members); }
            let affected = manifest_affects(&path, &tracked.root, &known);
            let canon = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
            let root_changed = fresh.as_ref().is_some_and(|(root, _)| canon(root) != canon(&tracked.root));
            if let Some((_, members)) = &fresh { if !root_changed { tracked.members = Some(members.clone()); } }
            let status = tracked.session.status();
            let same = content.is_some() && tracked.reloaded_against.get(&path) == content.as_ref();
            let healthy = status.health.is_some_and(|h| h.health == "ok");
            match manifest_action(affected, root_changed, status.phase == super::delivery::Phase::Ready, healthy, same) {
                ManifestAction::Nothing => {}
                ManifestAction::Reload => {
                    if tracked.session.reload_workspace(&format!("{} changed", path.display())) {
                        if let Some(hash) = content { tracked.reloaded_against.insert(path.clone(), hash); }
                        reply.reloaded.push(generation);
                    }
                }
                ManifestAction::Restart => {
                    let tracked = sessions.remove(&generation).expect("present");
                    drop(sessions);
                    tracked.session.note(&format!("[lsp] {} changed the workspace root; restarting with the new identity", path.display()));
                    if let Some(adapter) = lsp.adapters.iter().find(|a| a.language() == tracked.language) { adapter.forget(&tracked.project_folder); }
                    lsp.registry.retire(&tracked.identity);
                    tracked.session.stop();
                    reply.restarted.push(generation);
                }
            }
        }
        reply
    }).await.map_err(|e| e.to_string())
}

/// The window was focused, or a terminal command or build ended. Only a root whose
/// file watching is limited compares timestamps, on the watcher's own thread.
#[tauri::command]
pub(crate) fn lsp_check_files(window: WebviewWindow, state: State<'_, LspManager>) {
    let Some(lsp) = lock(&state.windows).get(window.label()).cloned() else { return };
    let roots: Vec<PathBuf> = lock(&lsp.sessions).values().filter(|t| t.session.status().file_checks).map(|t| t.root.clone()).collect();
    for root in roots { state.watch.check(&root); }
}

#[tauri::command]
pub(crate) fn lsp_ack(window: WebviewWindow, state: State<'_, LspManager>, session: u64) -> Result<(), String> {
    state.session(window.label(), session)?.ack_batch();
    Ok(())
}

/// The status record by pull, so a reload or a missed batch loses nothing.
#[tauri::command]
pub(crate) fn lsp_status(window: WebviewWindow, state: State<'_, LspManager>, session: u64) -> Option<StatusRecord> {
    state.session(window.label(), session).ok().map(|s| s.status())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Logs { lines: Vec<LogLine>, dropped: u64 }

/// The whole bounded log ring; kept after the session ends, for the post-mortem.
#[tauri::command]
pub(crate) fn lsp_logs(window: WebviewWindow, state: State<'_, LspManager>, session: u64) -> Result<Logs, String> {
    let (lines, dropped) = state.session(window.label(), session)?.logs();
    Ok(Logs { lines, dropped })
}

/// The user's restart action. The old session stops; the next attach of
/// the active document starts a fresh one (no automatic restart).
#[tauri::command]
pub(crate) fn lsp_restart(window: WebviewWindow, state: State<'_, LspManager>, session: u64) -> Result<(), String> {
    let lsp = lock(&state.windows).get(window.label()).cloned().ok_or("no language-server session for this window")?;
    let tracked = lock(&lsp.sessions).remove(&session).ok_or("that session is gone")?;
    lsp.retire(session, tracked);
    Ok(())
}

#[tauri::command]
pub(crate) fn lsp_close_solution(window: WebviewWindow, state: State<'_, LspManager>) {
    state.close_window_solution(window.label());
}

/// The solution closed in the backend (Exit → This Solution) for a window that may be parked, with no webview to
/// call `lsp_close_solution`: stop its sessions through the normal stop path. The window's channel is kept, as a
/// visible window stays subscribed. Never waits for a server.
pub(crate) fn stop_window_sessions(app: &tauri::AppHandle, label: &str) {
    app.state::<LspManager>().close_window_solution(label);
}

/// Window close hook (native event loop), and any path that destroys a window without `CloseRequested`: never
/// waits for a server.
pub(crate) fn close_window(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<LspManager>();
    state.close_window_solution(label);
    lock(&state.channels).remove(label);
    crate::open_solutions::closed(label);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ownership::tests::{languages, project, solution, Scripted};

    #[test]
    fn a_session_a_restart_retired_is_still_found_until_it_is_forgotten() {
        let (mut live, mut retired) = (HashMap::new(), HashMap::new());
        live.insert(2u64, "new");
        retired.insert(1u64, "old");
        assert_eq!(find_session(&live, &retired, 2), Some("new"));
        assert_eq!(find_session(&live, &retired, 1), Some("old"), "the ack for the old session's last batch still reaches it");
        assert_eq!(find_session(&live, &retired, 9), None);
        retired.clear();
        assert_eq!(find_session(&live, &retired, 1), None);
    }

    #[test]
    fn attach_reply_keys_are_the_ones_the_frontend_reads() {
        // The frontend (bridge.ts `bind`) reads exactly these keys; a snake_case key reads as undefined.
        let keys = |reply: AttachReply| {
            let value = serde_json::to_value(reply).unwrap();
            let mut keys: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
            keys.sort();
            keys
        };
        let routed = AttachReply::Routed {
            session: 1, uri: "u".into(), canonical: "c".into(), language_id: "rust".into(), project_id: "p".into(),
            project_name: "n".into(), launched: true, server: "s".into(), version: "v".into(), root: "r".into(),
            notes: vec![], status: StatusRecord::new(1), via_symlink: false,
            provisional: Some(super::super::adapter::Provisional { missing: "m".into(), consequence: "c".into(), fix: "f".into() }),
            superseded: vec![7], owned_accept_key: Some("autoImport"),
            diagnostic_notes: vec![super::super::adapter::DiagnosticNote { codes: &["1"], contains: "x", append: "a".into(), chip: None }],
        };
        let provisional = serde_json::to_value(&routed).unwrap()["provisional"].clone();
        assert_eq!(provisional, serde_json::json!({"missing": "m", "consequence": "c", "fix": "f"}));
        assert_eq!(serde_json::to_value(&routed).unwrap()["diagnosticNotes"], serde_json::json!([{"codes": ["1"], "contains": "x", "append": "a", "chip": null}]));
        assert_eq!(keys(routed), ["canonical", "diagnosticNotes", "kind", "languageId", "launched", "notes", "ownedAcceptKey", "projectId", "projectName",
            "provisional", "root", "server", "session", "status", "superseded", "uri", "version", "viaSymlink"]);
        assert_eq!(keys(AttachReply::Symlinked { reason: "r".into() }), ["kind", "reason"]);
        let value = serde_json::to_value(AttachReply::NotRouted { reason: "r".into() }).unwrap();
        assert_eq!(value, serde_json::json!({"kind": "notRouted", "reason": "r"}));
        assert_eq!(keys(AttachReply::Skipped { reason: "r".into() }), ["kind", "reason"]);
        assert_eq!(keys(AttachReply::Unavailable { reason: "r".into() }), ["kind", "reason"]);
        assert_eq!(serde_json::to_value(AttachReply::Disabled).unwrap(), serde_json::json!({"kind": "disabled"}));
    }

    #[test]
    fn decision_33_only_workspace_manifests_are_affected() {
        let root = Path::new("/ws");
        let members = vec![PathBuf::from("/ws/Cargo.toml"), PathBuf::from("/ws/a/Cargo.toml")];
        let known: &[&[PathBuf]] = &[&members];
        assert!(manifest_affects(Path::new("/ws/a/Cargo.toml"), root, known));
        assert!(manifest_affects(Path::new("/ws/Cargo.toml"), root, known));
        for outside in ["/ws/tools/gen/Cargo.toml", "/ws/target/debug/build/x/out/Cargo.toml", "/ws/vendor/serde/Cargo.toml", "/elsewhere/Cargo.toml"] {
            assert!(!manifest_affects(Path::new(outside), root, known), "{outside} is not a member");
        }
        // Metadata never succeeded (broken from the start): the root manifest only.
        assert!(manifest_affects(Path::new("/ws/Cargo.toml"), root, &[]));
        for unknown in ["/ws/a/Cargo.toml", "/ws/tools/gen/Cargo.toml", "/ws/target/x/Cargo.toml", "/ws/vendor/serde/Cargo.toml"] {
            assert!(!manifest_affects(Path::new(unknown), root, &[]), "{unknown}: membership is unknown beyond the root manifest");
        }
        // The last successful result is kept; a fresh one adds a new member.
        let added = vec![PathBuf::from("/ws/Cargo.toml"), PathBuf::from("/ws/a/Cargo.toml"), PathBuf::from("/ws/b/Cargo.toml")];
        assert!(manifest_affects(Path::new("/ws/b/Cargo.toml"), root, &[&members, &added]));
    }

    #[test]
    fn stage_2_each_window_offers_rust_and_clangd_and_only_rust_has_manifests() {
        let manager = LspManager::default();
        let window = manager.window("stage2");
        let languages: Vec<&str> = window.adapters.iter().map(|a| a.language()).collect();
        assert_eq!(languages, ["rust", "cpp", "typescript", "javascript"]);
        let families: Vec<&str> = window.adapters.iter().map(|a| a.family()).collect();
        assert_eq!(families, ["rust", "cpp", "typescript", "typescript"], "a JavaScript project is served by the same kind of server");
        let cpp = window.adapters.iter().find(|a| a.language() == "cpp").unwrap();
        assert_eq!(cpp.configuration_section(), "clangd");
        assert_eq!(cpp.language_id(Path::new("/p/a.c")), Some("c"), "the per-file id passes through the shared wrapper");
        assert_eq!(cpp.language_id(Path::new("/p/a.hpp")), Some("cpp"));
        for path in ["/p/CMakeLists.txt", "/p/compile_commands.json", "/p/Cargo.toml"] { assert!(!cpp.is_manifest(Path::new(path)), "{path}"); }
        let rust = window.adapters.iter().find(|a| a.language() == "rust").unwrap();
        assert!(rust.is_manifest(Path::new("/p/Cargo.toml")) && !rust.is_manifest(Path::new("/p/Cargo.lock")));
        assert_eq!(rust.language_id(Path::new("/p/a.rs")), None, "Rust keeps the context's id");
        manager.close_window_solution("stage2");
    }

    /// A fake-server context whose arguments stand for clangd's database directory.
    fn configured(database: &str) -> super::super::adapter::ServerContext {
        let (program, mut args, env) = super::super::fake_server::command("");
        args.push(format!("--compile-commands-dir={database}"));
        super::super::adapter::ServerContext { implementation: super::super::adapter::ToolRef { path: program, version: "fake".into() }, args,
            root: std::env::temp_dir(), projects: vec![], init_options: json!({}), settings: None, env, runs_nothing_else: false, lsp_language_id: "cpp", section: "clangd",
            experimental: Value::Null, reload_method: None, manifests: None, notes: vec![], launch_lines: vec![], provisional: None, owned_accept_key: None, edits_code: false, diagnostic_notes: vec![], watch: None }
    }

    fn attach(window: &WindowLsp, project: &str, context: super::super::adapter::ServerContext) -> (u64, Vec<u64>) {
        let identity = context.identity();
        let session = match window.registry.revalidate_and_ensure(Ok(context)) {
            LaunchDecision::Launch(s) | LaunchDecision::Attach(s) => s,
            LaunchDecision::Skip(why) => panic!("{why}"),
        };
        let generation = session.status().generation;
        let reference = super::super::adapter::ProjectRef { id: project.into(), name: project.into(), language: "cpp".into(),
            folder: std::env::temp_dir(), solution_root: std::env::temp_dir(), build_dir: None, build_root: None, build_refused: None };
        let superseded = window.adopt(generation, project, "cpp", || Tracked { session: session.clone(), identity, project_folder: reference.folder.clone(),
            root: std::env::temp_dir(), project: reference.clone(), language: "cpp".into(), members: None, reloaded_against: HashMap::new(), projects: Default::default() });
        (generation, superseded)
    }

    #[test]
    fn n9_a_changed_configuration_retires_the_old_server_instead_of_splitting_the_project() {
        let manager = LspManager::default();
        let window = manager.window("n9");
        let ended = |generation: u64| {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let live = lock(&window.sessions).contains_key(&generation);
                let phase = lock(&window.retired).get(&generation).map(|s| s.status().phase);
                if !live && phase.is_some_and(|p| p.is_terminal()) { return true; }
                if Instant::now() > deadline { return false; }
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let (debug, none) = attach(&window, "app", configured("/p/build"));
        assert!(none.is_empty());
        let (same, none) = attach(&window, "app", configured("/p/build"));
        assert_eq!((same, none), (debug, vec![]), "an unchanged identity attaches to the same server");
        // Another project shares the Debug server (one build folder, N7), then app switches to Release.
        let (shared, _) = attach(&window, "lib", configured("/p/build"));
        assert_eq!(shared, debug);
        let (release, superseded) = attach(&window, "app", configured("/p/build-rel"));
        assert_ne!(release, debug);
        assert!(superseded.is_empty(), "the Debug server still serves lib, so it stays");
        assert!(lock(&window.sessions)[&debug].projects.contains("lib") && !lock(&window.sessions)[&debug].projects.contains("app"));
        // lib switches too: the Debug server serves nobody and is retired, never left running beside the new one.
        let (lib_release, superseded) = attach(&window, "lib", configured("/p/build-rel"));
        assert_eq!(lib_release, release);
        assert_eq!(superseded, vec![debug]);
        assert!(ended(debug), "the superseded server stopped through the normal path and stays findable while it does");
        assert_eq!(window.registry.len(), 1, "one server for the project, not two");
        // Back to Debug (configure after opening is the same case): Release is retired in turn.
        let (back, superseded) = attach(&window, "app", configured("/p/build"));
        assert!(superseded.is_empty(), "lib is still on Release");
        let (_, superseded) = attach(&window, "lib", configured("/p/build"));
        assert_eq!(superseded, vec![release]);
        assert!(ended(release));
        assert_eq!(lock(&window.sessions).keys().copied().collect::<Vec<_>>(), vec![back]);
        manager.close_window_solution("n9");
    }

    #[test]
    fn stage_2_the_build_slot_for_a_project_is_contained_or_refused_with_a_note() {
        let root = std::env::temp_dir().join(format!("craidd-slot-{}", std::process::id()));
        std::fs::create_dir_all(root.join("build")).unwrap();
        let root = root.canonicalize().unwrap();
        let slot = |target: &str, dir: &str| BuildSlot { target: target.into(), cwd: root.display().to_string(), args: vec!["--build".into(), dir.into()] };
        let builds = vec![slot("app/app.craidd", "build"), slot("bad/bad.craidd", "../escape")];
        assert_eq!(build_dir_for("app/app.craidd", &builds), (Some((root.join("build"), root.clone())), None));
        let (dir, note) = build_dir_for("bad/bad.craidd", &builds);
        assert!(dir.is_none() && note.unwrap().contains("must stay within its project"));
        assert_eq!(build_dir_for("other/other.craidd", &builds), (None, None), "no slot is no note");
        let slots: Vec<BuildSlot> = serde_json::from_value(json!([{ "target": "t", "cwd": "/c", "args": ["--build", "b"] }])).unwrap();
        assert_eq!(slots[0].args, ["--build", "b"], "the keys the frontend sends");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn decision_33_cargo_lock_and_other_files_never_trigger() {
        assert!(is_manifest(Path::new("/ws/Cargo.toml")));
        for other in ["/ws/Cargo.lock", "/ws/cargo.toml", "/ws/Cargo.toml.orig", "/ws/src/main.rs"] {
            assert!(!is_manifest(Path::new(other)), "{other}");
        }
    }

    #[test]
    fn decision_33_reloads_are_never_redundant_and_identity_changes_restart() {
        use ManifestAction::*;
        assert_eq!(manifest_action(true, false, true, false, false), Reload);
        assert_eq!(manifest_action(true, false, true, true, false), Nothing, "a healthy-state save sends nothing");
        assert_eq!(manifest_action(true, false, true, false, true), Nothing, "content equal to the last reload sends nothing");
        assert_eq!(manifest_action(false, false, true, false, false), Nothing, "a non-member manifest sends nothing");
        assert_eq!(manifest_action(false, true, true, false, false), Nothing, "a non-member cannot restart either");
        assert_eq!(manifest_action(true, false, false, false, false), Nothing, "not Ready sends nothing");
        assert_eq!(manifest_action(true, true, true, false, false), Restart, "a moved workspace root is a new identity: restart, not reload");
        assert_eq!(manifest_action(true, true, true, true, false), Restart, "even when healthy");
    }

    #[test]
    fn decision_30_explicit_includes_and_ambiguous_files_come_from_the_resolver() {
        let table: HashMap<String, LanguageFiles> = ["rust", "typescript"].iter().filter_map(|l| languages(l).map(|f| (l.to_string(), f))).collect();
        let mut app = project("app", "app/app.craidd", "rust");
        app.main_include = vec!["inner/src/lib.rs".into()];
        let s = solution(vec![app, project("inner", "app/inner/inner.craidd", "rust")]);
        let mut probe = Scripted::default();
        probe.markers.insert("/ws/app/inner".into());
        let got = attribute(&["/ws/app/inner/src/lib.rs".into(), "/ws/app/inner/src/other.rs".into()], &s, &table, &probe);
        assert_eq!(got[0].project_name.as_deref(), Some("app"), "an explicit include wins over the nested project");
        assert_eq!(got[1].project_name.as_deref(), Some("inner"));
        // Two projects in one folder claiming the same file: reported, never guessed.
        let s = solution(vec![project("a", "x/x.craidd", "typescript"), project("b", "x/x.ts.craidd", "typescript")]);
        let got = attribute(&["/ws/x/a.ts".into()], &s, &table, &Scripted::default());
        assert_eq!(got[0].project_id, None);
        assert_eq!(got[0].ambiguous, vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn tabless_diagnostics_are_attributed_by_the_ownership_resolver_not_by_folder() {
        let mut app = project("app", "app/app.craidd", "rust");
        app.config_enabled = true;
        // A nested project inside app's folder is a boundary: its files are not app's.
        let nested = project("inner", "app/inner/inner.craidd", "rust");
        let s = solution(vec![app, nested]);
        let table: HashMap<String, LanguageFiles> = ["rust", "config"].iter().filter_map(|l| languages(l).map(|f| (l.to_string(), f))).collect();
        let mut probe = Scripted::default();
        probe.markers.insert("/ws/app/inner".into());
        let got = attribute(&["/ws/app/src/main.rs".into(), "/ws/app/inner/src/lib.rs".into(), "/ws/app/settings.json".into(), "/ws/elsewhere/x.rs".into()],
            &s, &table, &probe);
        assert_eq!(got[0].project_name.as_deref(), Some("app"));
        assert_eq!(got[1].project_name.as_deref(), Some("inner"), "the deepest folder is not guessed; the boundary rule decides");
        assert_eq!(got[2].project_name.as_deref(), Some("app"), "config-facet files are the project's");
        assert_eq!((got[3].project_id.clone(), got[3].ambiguous.len()), (None, 0), "not owned is external");
    }
}
