//! Files changed outside the editor (Stage 4, S4-5).
//!
//! A server that does not watch files itself is told through
//! `workspace/didChangeWatchedFiles`. One thread per server root, for the
//! whole app, watches folders with inotify and passes each change to every
//! subscribed session (one per window). When the folders are too many, or
//! Linux refuses, it compares timestamps when asked instead: on window focus
//! and after a terminal command or a build.
//!
//! An event only names a path to look at. What is reported is decided when the
//! batch is sent, from the file on disk against the last snapshot, so a burst,
//! a save by rename and a queue overflow all end in the right answer.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ffi::{CString, OsStr};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::adapter::{file_uri, WatchRules};
use super::session::{SendError, Session};

/// ◇ Changes are sent together after this much quiet…
const QUIET: Duration = Duration::from_millis(150);
/// ◇ …or after this long, so a program that never stops writing cannot hold them back.
const LONGEST: Duration = Duration::from_secs(2);
/// ◇ Quiet time for packages appearing one by one with no marker file.
const PACKAGES_QUIET: Duration = Duration::from_secs(1);
/// ◇ Folders watched per root.
const FOLDER_LIMIT: usize = 8192;
/// ◇ Folders listed per root when comparing timestamps.
const SCAN_LIMIT: usize = 65_536;
/// ◇ How often an idle watcher looks for sessions that ended, and how soon it retries an unsent batch.
const IDLE: Duration = Duration::from_secs(5);
const RETRY: Duration = Duration::from_millis(250);
/// ◇ Changes per notification.
const CHUNK: usize = 4096;
/// ◇ How long Git may take to list ignored folders.
const GIT_WAIT: Duration = Duration::from_secs(10);

const CREATED: u8 = 1;
const CHANGED: u8 = 2;
const DELETED: u8 = 3;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> { mutex.lock().unwrap_or_else(|p| p.into_inner()) }

/// Who hears about changes: a session, or a recorder in tests.
pub(crate) trait Listener: Send + Sync {
    fn alive(&self) -> bool;
    /// `false`: not now (still starting, or its queue is full); the change is kept and offered again.
    fn send(&self, changes: &[(PathBuf, u8)]) -> bool;
    /// A project file changed, or packages were installed.
    fn project_changed(&self);
    /// How files are watched, for the chip. `limited`: timestamps are compared instead.
    fn watching(&self, how: &str, limited: bool);
}

impl Listener for Session {
    fn alive(&self) -> bool { !self.status().phase.is_terminal() }
    fn send(&self, changes: &[(PathBuf, u8)]) -> bool {
        changes.chunks(CHUNK).all(|part| {
            let part: Vec<Value> = part.iter().map(|(path, kind)| json!({ "uri": file_uri(path), "type": kind })).collect();
            // A closed session is gone: nothing is left to offer again.
            !matches!(self.notify("workspace/didChangeWatchedFiles", json!({ "changes": part })), Err(SendError::NotReady | SendError::Full))
        })
    }
    fn project_changed(&self) { self.touch_status(|status| status.project_changed += 1); }
    fn watching(&self, how: &str, limited: bool) {
        self.note(&format!("[lsp] {how}"));
        self.touch_status(|status| { status.file_watching = Some(how.into()); status.file_checks = limited; });
    }
}

struct Subscriber { listener: Box<dyn Listener>, unsent: BTreeMap<PathBuf, u8>, project: bool, told: bool }

#[derive(Default)]
struct Requests { check: bool, touched: Vec<PathBuf>, joining: Vec<Box<dyn Listener>> }

struct Root { requests: Mutex<Requests>, wake: OwnedFd }

impl Root {
    fn ask(&self, change: impl FnOnce(&mut Requests)) {
        change(&mut lock(&self.requests));
        let one = 1u64;
        unsafe { libc::write(self.wake.as_raw_fd(), (&one as *const u64).cast(), 8); }
    }
}

#[derive(Clone)]
pub(crate) struct WatchHub { roots: Arc<Mutex<HashMap<PathBuf, Arc<Root>>>>, limit: usize }

impl Default for WatchHub { fn default() -> Self { Self::with_limit(FOLDER_LIMIT) } }

impl WatchHub {
    pub(crate) fn with_limit(limit: usize) -> Self { Self { roots: Arc::default(), limit } }

    /// Returns at once; listing the folders happens on the watcher's thread.
    pub(crate) fn subscribe(&self, path: &Path, rules: WatchRules, listener: Box<dyn Listener>) {
        let mut roots = lock(&self.roots);
        if let Some(root) = roots.get(path) { root.ask(|r| r.joining.push(listener)); return; }
        let wake = unsafe { libc::eventfd(0, libc::EFD_CLOEXEC | libc::EFD_NONBLOCK) };
        if wake < 0 { listener.watching("Files changed outside Craidd are not noticed: Linux allows no more open files", true); return; }
        let root = Arc::new(Root { requests: Mutex::new(Requests { joining: vec![listener], ..Default::default() }), wake: unsafe { OwnedFd::from_raw_fd(wake) } });
        let (hub, path, own) = (self.clone(), path.to_path_buf(), root.clone());
        roots.insert(path.clone(), root);
        let started = std::thread::Builder::new().name("lsp files".into())
            .spawn({ let path = path.clone(); move || { crate::commands::containment::guard("lsp files", || Watcher::new(path.clone(), rules, hub.limit).run(&hub, &own)); lock(&hub.roots).remove(&path); } });
        if started.is_err() { roots.remove(&path); }
    }

    /// Focus, or the end of a terminal command or build. Only a root that compares timestamps does anything.
    pub(crate) fn check(&self, path: &Path) { if let Some(root) = lock(&self.roots).get(path).cloned() { root.ask(|r| r.check = true); } }

    /// A file Craidd itself wrote, so a root that compares timestamps need not wait for a check.
    pub(crate) fn touched(&self, file: &Path) {
        for (path, root) in lock(&self.roots).iter() { if file.starts_with(path) { root.ask(|r| r.touched.push(file.into())); } }
    }

    #[cfg(test)]
    pub(crate) fn roots(&self) -> usize { lock(&self.roots).len() }
}

/// Modification time, size and inode: a file replaced by one of the same size and time still differs.
type Stamp = (i64, i64, u64, u64);
fn stamp(path: &Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.mtime(), meta.mtime_nsec(), meta.len(), meta.ino()))
}

/// The native half: an inotify queue and the folders it watches.
struct Queue { fd: OwnedFd, folders: HashMap<i32, PathBuf> }

const EVENTS: u32 = libc::IN_CLOSE_WRITE | libc::IN_MOVED_FROM | libc::IN_MOVED_TO | libc::IN_CREATE | libc::IN_DELETE | libc::IN_EXCL_UNLINK | libc::IN_ONLYDIR;

impl Queue {
    fn new() -> Result<Self, String> {
        let fd = unsafe { libc::inotify_init1(libc::IN_CLOEXEC | libc::IN_NONBLOCK) };
        if fd < 0 { return Err(refusal()); }
        Ok(Self { fd: unsafe { OwnedFd::from_raw_fd(fd) }, folders: HashMap::new() })
    }

    /// `Ok(false)`: the folder is gone or unreadable, which is not the watcher's problem.
    fn add(&mut self, folder: &Path) -> Result<bool, String> {
        let Ok(name) = CString::new(folder.as_os_str().as_bytes()) else { return Ok(false) };
        let id = unsafe { libc::inotify_add_watch(self.fd.as_raw_fd(), name.as_ptr(), EVENTS) };
        if id < 0 {
            return match std::io::Error::last_os_error().raw_os_error() {
                Some(libc::ENOSPC | libc::ENOMEM) => Err(refusal()),
                _ => Ok(false),
            };
        }
        self.folders.insert(id, folder.into());
        Ok(true)
    }

    /// A folder moved away keeps its watches under a path that is no longer true.
    fn drop_below(&mut self, folder: &Path) {
        let gone: Vec<i32> = self.folders.iter().filter(|(_, path)| path.starts_with(folder)).map(|(id, _)| *id).collect();
        for id in gone { unsafe { libc::inotify_rm_watch(self.fd.as_raw_fd(), id); } self.folders.remove(&id); }
    }

    /// Everything queued: `(folder id, mask, name)`.
    fn read(&self) -> Vec<(i32, u32, Vec<u8>)> {
        let mut events = vec![];
        let mut buffer = vec![0u8; 256 * 1024];
        loop {
            let count = unsafe { libc::read(self.fd.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len()) };
            if count <= 0 { return events; }
            let mut at = 0;
            while at + 16 <= count as usize {
                let word = |offset: usize| u32::from_ne_bytes(buffer[at + offset..at + offset + 4].try_into().unwrap());
                let (id, mask, length) = (word(0) as i32, word(4), word(12) as usize);
                let name = buffer[at + 16..at + 16 + length].split(|b| *b == 0).next().unwrap_or_default().to_vec();
                events.push((id, mask, name));
                at += 16 + length;
            }
        }
    }
}

fn refusal() -> String { "Linux allows no more file watches (fs.inotify.max_user_watches or max_user_instances)".into() }

/// Folders Git ignores under `root`. The repository's own settings may name a
/// program to run for `core.fsmonitor`; that is switched off.
fn git_ignored(root: &Path) -> HashSet<PathBuf> {
    let git = crate::commands::toolchain::find_executable("git").filter(|git| !crate::open_solutions::leads_inside(git, root));
    let Some(git) = git else { return HashSet::new() };
    let mut command = std::process::Command::new(git);
    command.args(["-c", "core.fsmonitor=false", "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])
        .current_dir(root).env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    let Ok(mut child) = command.spawn() else { return HashSet::new() };
    let Some(mut stdout) = child.stdout.take() else { return HashSet::new() };
    let reader = std::thread::spawn(move || { let mut bytes = vec![]; let _ = std::io::Read::read_to_end(&mut stdout, &mut bytes); bytes });
    let deadline = Instant::now() + GIT_WAIT;
    while child.try_wait().ok().flatten().is_none() {
        if Instant::now() >= deadline { let _ = child.kill(); let _ = child.wait(); return HashSet::new(); }
        std::thread::sleep(Duration::from_millis(10));
    }
    reader.join().unwrap_or_default().split(|b| *b == 0).filter_map(|name| name.strip_suffix(b"/"))
        .map(|name| root.join(OsStr::from_bytes(name))).collect()
}

/// One listing of the root.
#[derive(Default)]
struct Listing { folders: Vec<PathBuf>, packages: Vec<PathBuf>, files: BTreeMap<PathBuf, Stamp>, over: bool }

struct Watcher {
    root: PathBuf,
    rules: WatchRules,
    limit: usize,
    queue: Option<Queue>,
    ignored: HashSet<PathBuf>,
    /// Every file that matters, and each packages folder, as last reported.
    snapshot: BTreeMap<PathBuf, Stamp>,
    /// Paths to look at when the batch is sent.
    pending: BTreeSet<PathBuf>,
    first: Option<Instant>,
    last: Instant,
    /// Packages folders whose entries are still changing.
    settling: HashMap<PathBuf, Instant>,
    subscribers: Vec<Subscriber>,
    how: String,
}

impl Watcher {
    fn new(root: PathBuf, rules: WatchRules, limit: usize) -> Self {
        Self { root, rules, limit, queue: None, ignored: HashSet::new(), snapshot: BTreeMap::new(), pending: BTreeSet::new(),
            first: None, last: Instant::now(), settling: HashMap::new(), subscribers: vec![], how: String::new() }
    }

    fn matters(&self, path: &Path) -> bool {
        path.extension().and_then(OsStr::to_str).is_some_and(|e| self.rules.extensions.iter().any(|x| x.eq_ignore_ascii_case(e))) || (self.rules.project_file)(path)
    }
    fn is_packages(&self, path: &Path) -> bool { path.file_name() == Some(OsStr::new(self.rules.packages)) }
    fn skipped(&self, path: &Path) -> bool {
        path.file_name().and_then(OsStr::to_str).is_some_and(|name| self.rules.skip.contains(&name)) || self.ignored.contains(path)
    }

    /// The newest marker, or the folder itself for a package manager that leaves none.
    fn packages_stamp(&self, folder: &Path) -> Option<Stamp> {
        let own = stamp(folder)?;
        Some(self.rules.package_markers.iter().filter_map(|name| stamp(&folder.join(name))).max().unwrap_or(own))
    }

    fn list(&self, from: &Path, limit: usize) -> Listing {
        let mut found = Listing::default();
        let mut queue = std::collections::VecDeque::from([from.to_path_buf()]);
        while let Some(folder) = queue.pop_front() {
            if found.folders.len() >= limit { found.over = true; return found; }
            let Ok(entries) = std::fs::read_dir(&folder) else { continue };
            found.folders.push(folder);
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(kind) = entry.file_type() else { continue };
                if self.is_packages(&path) && path.is_dir() { found.packages.push(path); }
                else if kind.is_dir() { if !self.skipped(&path) { queue.push_back(path); } }
                else if self.matters(&path) { if let Some(stamp) = stamp(&path) { found.files.insert(path, stamp); } }
            }
        }
        found
    }

    /// Watch a new or existing folder and everything below it. The watch is
    /// placed before the folder is listed, so a file written in between is
    /// seen by one or the other. `new`: files found are changes.
    fn enter(&mut self, folder: &Path, new: bool) -> Result<(), String> {
        let mut folders = vec![folder.to_path_buf()];
        while let Some(folder) = folders.pop() {
            let limit = self.limit;
            let Some(queue) = &mut self.queue else { return Ok(()) };
            if queue.folders.len() >= limit { return Err(format!("more than {limit} folders")); }
            if !queue.add(&folder)? { continue; }
            let Ok(entries) = std::fs::read_dir(&folder) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(kind) = entry.file_type() else { continue };
                if self.is_packages(&path) && path.is_dir() { self.enter_packages(&path, new)?; }
                else if kind.is_dir() { if !self.skipped(&path) { folders.push(path); } }
                else if self.matters(&path) {
                    if new { self.look_at(path); } else if let Some(stamp) = stamp(&path) { self.snapshot.insert(path, stamp); }
                }
            }
        }
        Ok(())
    }

    fn enter_packages(&mut self, folder: &Path, new: bool) -> Result<(), String> {
        if let Some(queue) = &mut self.queue { queue.add(folder)?; }
        if new { self.look_at(folder.into()); } else if let Some(stamp) = self.packages_stamp(folder) { self.snapshot.insert(folder.into(), stamp); }
        Ok(())
    }

    /// Watch the whole root. Over the limit, folders Git ignores are left out
    /// first. Fills the snapshot with what it finds.
    fn place(&mut self) -> Result<(), String> {
        let root = self.root.clone();
        let mut again = false;
        loop {
            self.snapshot.clear();
            self.queue = Some(Queue::new()?);
            let result = self.enter(&root, false);
            let over = self.queue.as_ref().is_some_and(|q| q.folders.len() >= self.limit);
            if result.is_err() && over && !again {
                again = true;
                self.ignored = git_ignored(&root);
                if !self.ignored.is_empty() { continue; }
            }
            result?;
            let folders = self.queue.as_ref().map_or(0, |q| q.folders.len());
            self.say(format!("File watching: Craidd watches {folders} folders{}", if self.ignored.is_empty() { "" } else { ", without those Git ignores" }));
            return Ok(());
        }
    }

    fn say(&mut self, how: String) {
        self.how = how;
        for subscriber in &mut self.subscribers { subscriber.told = false; }
    }

    fn start(&mut self) {
        if let Err(why) = self.place() {
            // A partial listing is no baseline: the first full scan is.
            self.snapshot.clear();
            self.fall_back(&why);
            self.snapshot = self.scan();
        }
    }

    /// Compare timestamps from now on. What was already pending stays pending.
    fn fall_back(&mut self, why: &str) {
        self.queue = None;
        self.settling.clear();
        let because = if why.starts_with("Linux") { format!("because {why}") } else { format!("because there are {why}") };
        self.say(format!("File watching: limited. Files are checked when Craidd's window is focused and after a terminal command or build, {because}"));
    }

    fn scan(&self) -> BTreeMap<PathBuf, Stamp> {
        let mut listing = self.list(&self.root, SCAN_LIMIT);
        for folder in std::mem::take(&mut listing.packages) { if let Some(stamp) = self.packages_stamp(&folder) { listing.files.insert(folder, stamp); } }
        listing.files
    }

    /// Every path whose stamp differs from the snapshot becomes pending.
    fn compare(&mut self) {
        let now = self.scan();
        let changed: Vec<PathBuf> = now.iter().filter(|(path, stamp)| self.snapshot.get(*path) != Some(stamp)).map(|(path, _)| path.clone())
            .chain(self.snapshot.keys().filter(|path| !now.contains_key(*path)).cloned()).collect();
        for path in changed { self.look_at(path); }
    }

    fn look_at(&mut self, path: PathBuf) {
        self.pending.insert(path);
        self.last = Instant::now();
        self.first.get_or_insert(self.last);
    }

    fn on_events(&mut self) {
        let Some(queue) = &self.queue else { return };
        for (id, mask, name) in queue.read() {
            if mask & libc::IN_Q_OVERFLOW != 0 { self.recover(); return; }
            let Some(queue) = &mut self.queue else { return };
            if mask & libc::IN_IGNORED != 0 { queue.folders.remove(&id); continue; }
            let Some(folder) = queue.folders.get(&id).cloned() else { continue };
            if name.is_empty() { continue; }
            let path = folder.join(OsStr::from_bytes(&name));
            let arrived = mask & (libc::IN_CREATE | libc::IN_MOVED_TO) != 0;
            if self.is_packages(&folder) {
                let name = String::from_utf8_lossy(&name);
                if self.rules.package_markers.contains(&name.as_ref()) {
                    // The install finished: one report covers the packages seen arriving.
                    self.settling.remove(&folder);
                    self.look_at(folder);
                }
                // Some package managers leave no marker; dot folders are caches.
                else if !name.starts_with('.') { self.settling.insert(folder, Instant::now()); }
                continue;
            }
            // A symlink to a packages folder is not flagged as a folder.
            let packages = self.is_packages(&path);
            if mask & libc::IN_ISDIR != 0 || packages {
                if arrived {
                    if !packages && self.skipped(&path) { continue; }
                    let entered = if packages { self.enter_packages(&path, true) } else { self.enter(&path, true) };
                    if entered.is_err() { self.recover(); return; }
                } else {
                    queue_drop(&mut self.queue, &path);
                    let below: Vec<PathBuf> = self.snapshot.range(path.clone()..).map(|(p, _)| p).take_while(|p| p.starts_with(&path)).cloned().collect();
                    for gone in below { self.look_at(gone); }
                }
            } else if self.matters(&path) { self.look_at(path); }
        }
    }

    /// Events were lost, or the folders passed the limit: list everything
    /// again and compare it with what was last reported.
    fn recover(&mut self) {
        let known = std::mem::take(&mut self.snapshot);
        let placed = self.place();
        self.snapshot = known;
        if let Err(why) = placed { self.fall_back(&why); }
        self.compare();
    }

    /// The batch, from the disk as it is now.
    fn take(&mut self) -> Vec<(PathBuf, u8)> {
        self.first = None;
        let mut changes = vec![];
        for path in std::mem::take(&mut self.pending) {
            let packages = self.is_packages(&path);
            let now = if packages { self.packages_stamp(&path) } else { stamp(&path) };
            let kind = match (now, self.snapshot.contains_key(&path)) {
                (Some(_), known) => if packages || !known { CREATED } else { CHANGED },
                (None, true) => DELETED,
                (None, false) => continue,
            };
            match now { Some(now) => { self.snapshot.insert(path.clone(), now); } None => { self.snapshot.remove(&path); } }
            changes.push((path, kind));
        }
        changes
    }

    fn deliver(&mut self, changes: &[(PathBuf, u8)]) {
        let project = changes.iter().any(|(path, _)| self.is_packages(path) || (self.rules.project_file)(path));
        for subscriber in &mut self.subscribers {
            for (path, kind) in changes {
                // Created and then changed, before it was ever told: still created.
                let kind = if *kind == CHANGED && subscriber.unsent.get(path) == Some(&CREATED) { CREATED } else { *kind };
                subscriber.unsent.insert(path.clone(), kind);
            }
            subscriber.project |= project;
        }
        self.offer();
    }

    fn offer(&mut self) {
        for subscriber in &mut self.subscribers {
            if !subscriber.told { subscriber.told = true; subscriber.listener.watching(&self.how, self.queue.is_none()); }
            if subscriber.unsent.is_empty() { continue; }
            let changes: Vec<(PathBuf, u8)> = subscriber.unsent.iter().map(|(p, k)| (p.clone(), *k)).collect();
            if !subscriber.listener.send(&changes) { continue; }
            subscriber.unsent.clear();
            // After the server knows, so what the frontend resolves again is what the server sees.
            if std::mem::take(&mut subscriber.project) { subscriber.listener.project_changed(); }
        }
    }

    fn due(&self) -> Option<Instant> {
        let batch = self.first.map(|first| (self.last + QUIET).min(first + LONGEST));
        let packages = self.settling.values().map(|at| *at + PACKAGES_QUIET).min();
        let retry = self.subscribers.iter().any(|s| !s.unsent.is_empty()).then(|| Instant::now() + RETRY);
        [batch, packages, retry].into_iter().flatten().min()
    }

    fn run(&mut self, hub: &WatchHub, root: &Arc<Root>) {
        self.start();
        loop {
            let asked = std::mem::take(&mut *lock(&root.requests));
            self.subscribers.extend(asked.joining.into_iter().map(|listener| Subscriber { listener, unsent: BTreeMap::new(), project: false, told: false }));
            self.subscribers.retain(|s| s.listener.alive());
            if self.subscribers.is_empty() {
                // Under the lock a new subscriber would need, so none is lost.
                let mut roots = lock(&hub.roots);
                if lock(&root.requests).joining.is_empty() { roots.remove(&self.root); return; }
                continue;
            }
            for path in asked.touched { if self.matters(&path) && !path.strip_prefix(&self.root).is_ok_and(|p| p.iter().any(|part| part == self.rules.packages)) { self.look_at(path); } }
            if asked.check && self.queue.is_none() { self.compare(); }
            let now = Instant::now();
            let settled: Vec<PathBuf> = self.settling.iter().filter(|(_, at)| **at + PACKAGES_QUIET <= now).map(|(p, _)| p.clone()).collect();
            for folder in settled { self.settling.remove(&folder); self.look_at(folder); self.last = now - QUIET; }
            if self.first.is_some_and(|first| (self.last + QUIET).min(first + LONGEST) <= now) {
                let changes = self.take();
                self.deliver(&changes);
            } else { self.offer(); }
            self.wait(root);
        }
    }

    fn wait(&mut self, root: &Root) {
        let timeout = self.due().map_or(IDLE, |at| at.saturating_duration_since(Instant::now())).min(IDLE);
        let poll = |fd: i32| libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
        let mut fds = [poll(root.wake.as_raw_fd()), poll(self.queue.as_ref().map_or(-1, |q| q.fd.as_raw_fd()))];
        unsafe { libc::poll(fds.as_mut_ptr(), 2, timeout.as_millis() as i32 + 1); }
        if fds[0].revents != 0 { let mut count = 0u64; unsafe { libc::read(root.wake.as_raw_fd(), (&mut count as *mut u64).cast(), 8); } }
        if fds[1].revents != 0 { self.on_events(); }
    }
}

fn queue_drop(queue: &mut Option<Queue>, folder: &Path) { if let Some(queue) = queue { queue.drop_below(folder); } }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::typescript_adapter::WATCH;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

    struct Dir(PathBuf);
    impl Drop for Dir { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    impl Dir {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("craidd-watch-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
        fn write(&self, name: &str, text: &str) { let path = self.0.join(name); std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, text).unwrap(); }
    }

    #[derive(Default)]
    struct Seen { batches: Mutex<Vec<Vec<(PathBuf, u8)>>>, project: AtomicU32, how: Mutex<Vec<(String, bool)>>, ended: AtomicBool, busy: AtomicBool }
    struct Recorder(Arc<Seen>);
    impl Listener for Recorder {
        fn alive(&self) -> bool { !self.0.ended.load(Ordering::Relaxed) }
        fn send(&self, changes: &[(PathBuf, u8)]) -> bool {
            if self.0.busy.load(Ordering::Relaxed) { return false; }
            lock(&self.0.batches).push(changes.to_vec());
            true
        }
        fn project_changed(&self) { self.0.project.fetch_add(1, Ordering::Relaxed); }
        fn watching(&self, how: &str, limited: bool) { lock(&self.0.how).push((how.into(), limited)); }
    }

    fn until(mut condition: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline { if condition() { return true; } std::thread::sleep(Duration::from_millis(10)); }
        false
    }

    struct Lab { hub: WatchHub, dir: Dir, seen: Arc<Seen> }
    impl Lab {
        fn new(dir: Dir, limit: usize) -> Self {
            let lab = Self { hub: WatchHub::with_limit(limit), dir, seen: Arc::default() };
            lab.join(&lab.seen);
            lab
        }
        fn join(&self, seen: &Arc<Seen>) {
            self.hub.subscribe(&self.dir.0, WATCH, Box::new(Recorder(seen.clone())));
            assert!(until(|| !lock(&seen.how).is_empty()), "the watcher never said how it watches");
        }
        fn how(&self) -> (String, bool) { lock(&self.seen.how).last().unwrap().clone() }
        /// Everything reported once all of `expected` has arrived, then a pause to catch anything extra.
        fn expect(&self, expected: &[(&str, u8)]) {
            let expected: BTreeMap<PathBuf, u8> = expected.iter().map(|(name, kind)| (self.dir.0.join(name), *kind)).collect();
            let got = || lock(&self.seen.batches).iter().flatten().cloned().collect::<BTreeMap<PathBuf, u8>>();
            until(|| expected.keys().all(|path| got().contains_key(path)));
            std::thread::sleep(QUIET * 2);
            assert_eq!(got(), expected);
            lock(&self.seen.batches).clear();
        }
    }
    impl Drop for Lab { fn drop(&mut self) { self.seen.ended.store(true, Ordering::Relaxed); } }

    #[test]
    fn files_created_changed_replaced_and_deleted_are_reported_and_others_are_not() {
        let dir = Dir::new("basic");
        for name in ["src/a.ts", "src/b.tsx", "dist/out.js", ".git/x.json", "node_modules/dep/index.d.ts"] { dir.write(name, "1"); }
        let lab = Lab::new(dir, 100);
        assert_eq!(lab.how(), ("File watching: Craidd watches 3 folders".into(), false), "the root, src and node_modules itself");
        lab.dir.write("src/a.ts", "22");
        lab.dir.write("src/new.ts", "1");
        for quiet in ["src/notes.txt", "dist/out.js", ".git/x.json", "node_modules/dep/index.d.ts"] { lab.dir.write(quiet, "22"); }
        lab.expect(&[("src/a.ts", CHANGED), ("src/new.ts", CREATED)]);
        // As editors save: write beside, then rename over. The temporary file is not a source file.
        lab.dir.write("src/b.tsx.tmp", "3");
        std::fs::rename(lab.dir.0.join("src/b.tsx.tmp"), lab.dir.0.join("src/b.tsx")).unwrap();
        std::fs::remove_file(lab.dir.0.join("src/a.ts")).unwrap();
        // Made and removed within one batch: nothing happened.
        lab.dir.write("src/brief.ts", "1");
        std::fs::remove_file(lab.dir.0.join("src/brief.ts")).unwrap();
        lab.expect(&[("src/b.tsx", CHANGED), ("src/a.ts", DELETED)]);
        assert_eq!(lab.seen.project.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn new_moved_and_deleted_folders_are_followed() {
        let dir = Dir::new("folders");
        dir.write("src/keep.ts", "1");
        let lab = Lab::new(dir, 100);
        for n in 0..50 { lab.dir.write(&format!("gen/deep/er/f{n}.ts"), "1"); }
        let all: Vec<String> = (0..50).map(|n| format!("gen/deep/er/f{n}.ts")).collect();
        lab.expect(&all.iter().map(|name| (name.as_str(), CREATED)).collect::<Vec<_>>());
        std::fs::rename(lab.dir.0.join("gen"), lab.dir.0.join("made")).unwrap();
        let moved: Vec<String> = all.iter().map(|name| name.replace("gen/", "made/")).collect();
        lab.expect(&all.iter().map(|n| (n.as_str(), DELETED)).chain(moved.iter().map(|n| (n.as_str(), CREATED))).collect::<Vec<_>>());
        // The moved folder is watched under its new path.
        lab.dir.write("made/deep/er/f0.ts", "22");
        lab.expect(&[("made/deep/er/f0.ts", CHANGED)]);
        std::fs::remove_dir_all(lab.dir.0.join("made")).unwrap();
        lab.expect(&moved.iter().map(|n| (n.as_str(), DELETED)).collect::<Vec<_>>());
    }

    #[test]
    fn an_install_is_reported_as_the_packages_folder_created_and_rechecks_the_project() {
        let dir = Dir::new("install");
        dir.write("package.json", "{}");
        let lab = Lab::new(dir, 100);
        lab.dir.write("node_modules/dep/index.d.ts", "1");
        lab.dir.write("node_modules/.package-lock.json", "{}");
        lab.expect(&[("node_modules", CREATED)]);
        assert!(until(|| lab.seen.project.load(Ordering::Relaxed) >= 1));
        // Updated in place: only the marker moves.
        lab.dir.write("node_modules/dep/index.d.ts", "22");
        lab.dir.write("node_modules/.package-lock.json", "{ }");
        lab.expect(&[("node_modules", CREATED)]);
        // A package manager with no marker, and a tool's cache folder.
        std::fs::create_dir(lab.dir.0.join("node_modules/.vite")).unwrap();
        lab.expect(&[]);
        std::fs::create_dir(lab.dir.0.join("node_modules/other")).unwrap();
        lab.expect(&[("node_modules", CREATED)]);
        let before = lab.seen.project.load(Ordering::Relaxed);
        lab.dir.write("tsconfig.json", "{}");
        lab.expect(&[("tsconfig.json", CREATED)]);
        assert!(until(|| lab.seen.project.load(Ordering::Relaxed) == before + 1));
        std::fs::remove_dir_all(lab.dir.0.join("node_modules")).unwrap();
        lab.expect(&[("node_modules", DELETED)]);
    }

    #[test]
    fn over_the_folder_limit_git_ignored_folders_are_left_out_first() {
        let dir = Dir::new("ignored");
        for n in 0..20 { dir.write(&format!("results/r{n}/x.json"), "1"); }
        dir.write("src/a.ts", "1");
        dir.write(".gitignore", "results/\n");
        let git = std::process::Command::new("git").args(["init", "-q"]).current_dir(&dir.0).status();
        if !git.is_ok_and(|s| s.success()) { eprintln!("git absent: skipped"); return; }
        let lab = Lab::new(dir, 10);
        assert_eq!(lab.how(), ("File watching: Craidd watches 2 folders, without those Git ignores".into(), false));
        lab.dir.write("results/r1/x.json", "22");
        lab.dir.write("src/a.ts", "22");
        lab.expect(&[("src/a.ts", CHANGED)]);
    }

    #[test]
    fn over_the_limit_it_compares_timestamps_when_asked_and_says_so() {
        let dir = Dir::new("limited");
        for n in 0..12 { dir.write(&format!("d{n}/f.ts"), "1"); }
        dir.write("node_modules/.package-lock.json", "1");
        let lab = Lab::new(dir, 5);
        let (how, limited) = lab.how();
        assert!(limited && how.contains("limited") && how.contains("more than 5 folders"), "{how}");
        lab.dir.write("d1/f.ts", "22");
        lab.dir.write("d2/new.ts", "1");
        std::fs::remove_file(lab.dir.0.join("d3/f.ts")).unwrap();
        lab.dir.write("node_modules/.package-lock.json", "22");
        lab.expect(&[]);
        lab.hub.check(&lab.dir.0);
        lab.expect(&[("d1/f.ts", CHANGED), ("d2/new.ts", CREATED), ("d3/f.ts", DELETED), ("node_modules", CREATED)]);
        lab.hub.check(&lab.dir.0);
        lab.expect(&[]);
        // What Craidd itself saved needs no check.
        lab.dir.write("d4/f.ts", "22");
        lab.hub.touched(&lab.dir.0.join("d4/f.ts"));
        lab.expect(&[("d4/f.ts", CHANGED)]);
    }

    #[test]
    fn passing_the_limit_while_running_loses_nothing() {
        let dir = Dir::new("growing");
        dir.write("a/f.ts", "1");
        let lab = Lab::new(dir, 6);
        assert!(!lab.how().1);
        for n in 0..12 { lab.dir.write(&format!("new{n}/f.ts"), "1"); }
        assert!(until(|| lab.how().1), "it never fell back");
        lab.hub.check(&lab.dir.0);
        let all: Vec<String> = (0..12).map(|n| format!("new{n}/f.ts")).collect();
        lab.expect(&all.iter().map(|name| (name.as_str(), CREATED)).collect::<Vec<_>>());
    }

    #[test]
    fn an_overflowed_queue_is_recovered_by_listing_again() {
        let dir = Dir::new("overflow");
        dir.write("src/a.ts", "1");
        dir.write("src/gone.ts", "1");
        let mut watcher = Watcher::new(dir.0.clone(), WATCH, 100);
        watcher.start();
        dir.write("src/a.ts", "22");
        dir.write("late/b.ts", "1");
        std::fs::remove_file(dir.0.join("src/gone.ts")).unwrap();
        // The kernel dropped those events: throw them away, then report the overflow.
        watcher.queue.as_ref().unwrap().read();
        watcher.recover();
        assert_eq!(watcher.take(), [(dir.0.join("late/b.ts"), CREATED), (dir.0.join("src/a.ts"), CHANGED), (dir.0.join("src/gone.ts"), DELETED)]);
        // New folders are watched again.
        dir.write("late/c.ts", "1");
        watcher.on_events();
        assert_eq!(watcher.take(), [(dir.0.join("late/c.ts"), CREATED)]);
    }

    #[test]
    fn one_watcher_feeds_every_window_and_ends_with_the_last() {
        let dir = Dir::new("shared");
        dir.write("a.ts", "1");
        let lab = Lab::new(dir, 100);
        let second: Arc<Seen> = Arc::default();
        lab.join(&second);
        assert_eq!(lab.hub.roots(), 1);
        // The second window's server is still starting: its changes wait for it.
        second.busy.store(true, Ordering::Relaxed);
        lab.dir.write("a.ts", "22");
        lab.dir.write("b.ts", "1");
        lab.expect(&[("a.ts", CHANGED), ("b.ts", CREATED)]);
        lab.dir.write("b.ts", "22");
        lab.expect(&[("b.ts", CHANGED)]);
        assert!(lock(&second.batches).is_empty());
        second.busy.store(false, Ordering::Relaxed);
        assert!(until(|| !lock(&second.batches).is_empty()));
        assert_eq!(lock(&second.batches)[0], [(lab.dir.0.join("a.ts"), CHANGED), (lab.dir.0.join("b.ts"), CREATED)]);
        // One window closes; the other is still told.
        second.ended.store(true, Ordering::Relaxed);
        lab.dir.write("c.ts", "1");
        lab.expect(&[("c.ts", CREATED)]);
        assert_eq!((lock(&second.batches).len(), lab.hub.roots()), (1, 1));
        lab.seen.ended.store(true, Ordering::Relaxed);
        lab.hub.check(&lab.dir.0);
        assert!(until(|| lab.hub.roots() == 0), "the last window's end stops the watcher");
    }

    #[test]
    fn a_large_branch_switch_arrives_whole() {
        let dir = Dir::new("switch");
        for n in 0..2000 { dir.write(&format!("src/d{}/f{n}.ts", n % 40), "1"); }
        let lab = Lab::new(dir, FOLDER_LIMIT);
        for n in 0..2000 { lab.dir.write(&format!("src/d{}/f{n}.ts", n % 40), "22"); }
        let all: Vec<String> = (0..2000).map(|n| format!("src/d{}/f{n}.ts", n % 40)).collect();
        lab.expect(&all.iter().map(|name| (name.as_str(), CHANGED)).collect::<Vec<_>>());
    }
}
