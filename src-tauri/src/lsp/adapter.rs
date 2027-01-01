//! Per-language adapters turn a project into a `ServerContext`, and a
//! context into a `ServerIdentity`. Many projects may share one server;
//! which project owns a file is decided elsewhere (`crate::ownership`).
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::session::LaunchSpec;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProjectRef {
    pub id: String, pub name: String, pub language: String, pub folder: PathBuf,
    /// The open solution's folder: no root is looked for above it, and no
    /// server program inside it is run.
    pub solution_root: PathBuf,
    /// The selected configuration's build directory, already contained within
    /// its slot (S2-12); `None` when the project has none. Adapters that do
    /// not use a build tree ignore it.
    pub build_dir: Option<PathBuf>,
    /// The canonical folder the build directory was contained in (the slot's
    /// working directory); the same bound applies to the CMake source root.
    pub build_root: Option<PathBuf>,
    /// Why the selected slot was refused (it escapes its project), so the
    /// adapter can say so instead of "no build directory is selected".
    pub build_refused: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ToolRef { pub path: PathBuf, pub version: String }

/// `index`: the folder whose `.cache/clangd/index` the server may write.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Confined { pub index: Option<PathBuf> }

#[derive(Clone, Debug)]
pub(crate) struct ServerContext {
    pub implementation: ToolRef,
    pub args: Vec<String>,
    /// Server root; may be wider than the project (a Cargo workspace).
    pub root: PathBuf,
    pub projects: Vec<ProjectRef>,
    pub init_options: Value,
    /// Answers to `workspace/configuration` by section, for a server whose
    /// settings are not its init options. `None` answers `section` with the
    /// init options, as rust-analyzer and clangd need.
    pub settings: Option<Value>,
    pub env: Vec<(String, String)>,
    /// Set for a server that may run no other program and change no files but
    /// its own (`confine`).
    pub confined: Option<Confined>,
    /// The `didOpen` language id when the adapter has no per-file rule.
    pub lsp_language_id: &'static str,
    /// The `workspace/configuration` section the server asks for.
    pub section: &'static str,
    /// Client `experimental` capabilities this adapter's server understands.
    pub experimental: Value,
    /// A request asking the server to reload its workspace, if it has one.
    pub reload_method: Option<&'static str>,
    /// Manifests that belong to the resolved workspace; `None` when they
    /// could not be resolved (for example a broken manifest).
    pub manifests: Option<Vec<PathBuf>>,
    /// Non-fatal notes, for example a fallback root (shown in the status chip).
    pub notes: Vec<String>,
    /// Lines written to Output when this context launches a server.
    pub launch_lines: Vec<String>,
    /// Set when the server runs without the project information it needs,
    /// so its diagnostics are guesses (clangd without a compilation
    /// database). Not part of the identity.
    pub provisional: Option<Provisional>,
    /// The field of a completion item's `data` that says accepting it can
    /// still gain edits from a resolve, so Craidd applies it as one set.
    /// `None`: any item with `data` can.
    pub owned_accept_key: Option<&'static str>,
    /// Offer this server's quick fixes and its rename.
    pub edits_code: bool,
    /// Text added to this server's diagnostics, by code.
    pub diagnostic_notes: Vec<DiagnosticNote>,
    /// The files Craidd watches for a server that does not watch them itself.
    pub watch: Option<WatchRules>,
}

/// Added to a diagnostic whose code is listed and whose message has `contains`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiagnosticNote {
    pub codes: &'static [&'static str], pub contains: &'static str,
    /// Appended to the message; may be empty.
    pub append: String,
    /// Shown on the chip while the session lasts.
    pub chip: Option<String>,
}

/// What a server must hear about through `workspace/didChangeWatchedFiles`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct WatchRules {
    pub extensions: &'static [&'static str],
    /// Folder names never entered.
    pub skip: &'static [&'static str],
    /// The installed-packages folder: never entered, and reported as created
    /// when one of its markers changes (an install finished).
    pub packages: &'static str,
    pub package_markers: &'static [&'static str],
    /// Files whose change can alter the project's server or its notes.
    pub project_file: fn(&Path) -> bool,
}

/// What is missing, what that means for the diagnostics, and how to fix it;
/// shown on the chip, in Problems and on each marker's source.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Provisional { pub missing: String, pub consequence: String, pub fix: String }

/// Non-fatal: the file opens, it just has no intelligence, and the reason
/// is shown in the language-server status.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResolveNote(pub String);

pub(crate) trait LanguageAdapter: Send + Sync {
    fn language(&self) -> &'static str;
    /// Which documents of this language's projects the server is given.
    /// Membership comes from the project; this only keeps manifests such
    /// as `Cargo.toml` and explicitly included non-source files out.
    fn document_extensions(&self) -> &'static [&'static str];
    fn resolve(&self, project: &ProjectRef) -> Result<ServerContext, ResolveNote>;
    /// The `workspace/configuration` section the server asks for.
    fn configuration_section(&self) -> &'static str;
    /// The workspace root and its manifests as resolved now (cached by the
    /// adapter); `None` when they cannot be resolved (a broken manifest).
    fn workspace_layout(&self, _project: &ProjectRef) -> Option<(PathBuf, Vec<PathBuf>)> { None }
    /// The `didOpen` language id for one document; `None` uses the context's.
    fn language_id(&self, _path: &Path) -> Option<&'static str> { None }
    /// Whether saving `path` is a workspace-manifest change this adapter's
    /// server must hear about (decision 21). Optional: most adapters have none.
    fn is_manifest(&self, _path: &Path) -> bool { false }
    /// Whether such a change means "resolve this project again" instead of a
    /// workspace reload.
    fn manifests_recheck(&self) -> bool { false }
    /// Languages served by one kind of server name one family, so a project of
    /// either is moved off a session its identity no longer matches.
    fn family(&self) -> &'static str { self.language() }
    /// The `didOpen` id for a file opened by navigation, outside every
    /// project; `None` keeps the originating document's.
    fn target_language_id(&self, _path: &Path) -> Option<&'static str> { None }
    /// A user restart: drop any cached discovery for this folder.
    fn forget(&self, _folder: &Path) {}
}

/// `( implementation id, resolved root, configuration identity )`.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct ServerIdentity {
    pub program: PathBuf,
    pub version: String,
    pub root: PathBuf,
    pub configuration: u64,
}

/// Stable across runs: FNV-1a over canonical JSON (serde_json maps are
/// sorted), the command-line arguments in order, and the sorted environment
/// overrides.
pub(crate) fn configuration_identity(init_options: &Value, args: &[String], env: &[(String, String)]) -> u64 {
    let mut env = env.to_vec();
    env.sort();
    let text = format!("{init_options}\u{0}{args:?}\u{0}{env:?}");
    text.bytes().fold(0xcbf29ce484222325, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x100000001b3))
}

pub(crate) fn file_uri(path: &Path) -> String {
    let mut uri = String::from("file://");
    for byte in path.to_string_lossy().bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => uri.push(byte as char),
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri
}

impl ServerContext {
    pub(crate) fn identity(&self) -> ServerIdentity {
        ServerIdentity {
            program: self.implementation.path.clone(),
            version: self.implementation.version.clone(),
            root: self.root.clone(),
            configuration: match &self.settings {
                None => configuration_identity(&self.init_options, &self.args, &self.env),
                Some(settings) => configuration_identity(&serde_json::json!([self.init_options, settings]), &self.args, &self.env),
            },
        }
    }

    /// `section` answers `workspace/configuration` (for rust-analyzer, "rust-analyzer").
    pub(crate) fn launch_spec(&self, section: &str) -> LaunchSpec {
        self.spec_for(section)
    }

    /// The launch spec with this context's own section.
    pub(crate) fn own_launch_spec(&self) -> LaunchSpec { self.spec_for(self.section) }

    fn spec_for(&self, section: &str) -> LaunchSpec {
        LaunchSpec {
            program: self.implementation.path.clone(),
            args: self.args.clone(),
            cwd: self.root.clone(),
            env: self.env.clone(),
            confined: self.confined.clone(),
            root_uri: file_uri(&self.root),
            workspace_name: self.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            configuration: self.settings.clone().unwrap_or_else(|| serde_json::json!({ section: self.init_options })),
            init_options: self.init_options.clone(),
            // F3 (DA-15): Craidd owns completion acceptance, so lazy additionalTextEdits are declared and resolved by Craidd.
            lazy_additional_edits: true,
            edits_code: self.edits_code,
            experimental: self.experimental.clone(),
            reload_method: self.reload_method.map(String::from),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn context(path: &str, version: &str, root: &str, options: Value) -> ServerContext {
        ServerContext { implementation: ToolRef { path: path.into(), version: version.into() }, args: vec![], root: root.into(),
            projects: vec![], init_options: options, settings: None, env: vec![], confined: None, lsp_language_id: "rust", section: "rust-analyzer", experimental: Value::Null, reload_method: None, manifests: None, notes: vec![], launch_lines: vec![], provisional: None, owned_accept_key: None, edits_code: false, diagnostic_notes: vec![], watch: None }
    }

    #[test]
    fn identity_changes_with_binary_version_root_or_configuration() {
        let base = context("/bin/ra", "1", "/ws", json!({"a": 1, "b": 2}));
        assert_eq!(base.identity(), context("/bin/ra", "1", "/ws", json!({"b": 2, "a": 1})).identity(), "key order is irrelevant");
        assert_ne!(base.identity(), context("/other/ra", "1", "/ws", json!({"a": 1, "b": 2})).identity());
        assert_ne!(base.identity(), context("/bin/ra", "2", "/ws", json!({"a": 1, "b": 2})).identity());
        assert_ne!(base.identity(), context("/bin/ra", "1", "/ws/x", json!({"a": 1, "b": 2})).identity());
        assert_ne!(base.identity(), context("/bin/ra", "1", "/ws", json!({"a": 1, "b": 3})).identity());
        let mut env = base.clone();
        env.env = vec![("RA_LOG".into(), "info".into())];
        assert_ne!(base.identity(), env.identity());
        // Stage 2: the argument list (for clangd, the database directory) is configuration.
        let mut args = base.clone();
        args.args = vec!["--compile-commands-dir=/ws/build".into()];
        assert_ne!(base.identity(), args.identity());
        let mut other_dir = base.clone();
        other_dir.args = vec!["--compile-commands-dir=/ws/release".into()];
        assert_ne!(args.identity(), other_dir.identity());
        let mut notes = args.clone();
        notes.notes = vec!["unrelated".into()];
        notes.launch_lines = vec!["unrelated".into()];
        assert_eq!(args.identity(), notes.identity(), "notes and Output lines are not configuration");
    }

    #[test]
    fn settings_replace_the_single_section_and_are_part_of_the_identity() {
        let base = context("/bin/s", "1", "/ws", json!({"a": 1}));
        assert_eq!(base.own_launch_spec().configuration.to_string(), r#"{"rust-analyzer":{"a":1}}"#);
        let mut split = base.clone();
        split.settings = Some(json!({"js/ts": {"x": 1}, "editor": {}}));
        assert_eq!(split.own_launch_spec().configuration, json!({"js/ts": {"x": 1}, "editor": {}}));
        assert_eq!(split.own_launch_spec().init_options, json!({"a": 1}), "init options stay apart");
        assert_ne!(base.identity(), split.identity());
        let mut other = split.clone();
        other.settings = Some(json!({"js/ts": {"x": 2}, "editor": {}}));
        assert_ne!(split.identity(), other.identity());
    }

    #[test]
    fn file_uris_percent_encode_non_safe_bytes() {
        assert_eq!(file_uri(Path::new("/home/a b/λ.rs")), "file:///home/a%20b/%CE%BB.rs");
    }
}
