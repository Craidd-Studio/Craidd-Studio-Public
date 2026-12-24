//! Project-wide rename (Stage 4, S4-7c): turn a server's answer into a checked
//! plan, and replace the files that are not open, all or none.
//!
//! The server sends no document versions and may have read a file before it
//! changed, so nothing it says is taken on trust: every edit must cover the old
//! name in the text Craidd reads, and every target must be one Craidd may write.
use std::collections::{BTreeMap, HashMap};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;

use super::providers::{is_navigation_target, uri_path, TARGET_MAX_BYTES};
use crate::commands::fs::stage_overwrite;

/// ◇ Most files one rename may touch.
const FILE_LIMIT: usize = 5_000;
/// Installed packages and Git's own files, wherever they are.
const NEVER: &[&str] = &["node_modules", ".git"];
/// Build output, where it sits at the top of a project. `src/build` is source.
const OUTPUT: &[&str] = &["target", "dist", "build", "out", ".cache", ".next", "coverage"];
const PROJECT_FILES: &[&str] = &["package.json", "tsconfig.json", "jsconfig.json", "Cargo.toml"];

/// Zero-based line and UTF-16 character, as in the protocol.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, serde::Deserialize)]
pub(crate) struct Position { pub line: u32, pub character: u32 }
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, serde::Deserialize)]
pub(crate) struct Range { pub start: Position, pub end: Position }
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Edit { pub range: Range, pub new_text: String }

/// One unopened file: what was read, and what will replace it.
#[derive(Clone)]
pub(crate) struct Change { pub path: PathBuf, pub from: Vec<u8>, pub to: Vec<u8> }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlanFile {
    pub path: String,
    /// Relative to the solution.
    pub name: String,
    pub count: usize,
    /// The tab that has it open: the editor makes these edits, not the disk.
    pub tab: Option<String>,
    pub edits: Vec<Edit>,
    /// Of what an unopened file holds and what would replace it.
    pub hash: String,
    /// The new name is already a word in an unopened file.
    pub has_new_name: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Plan { pub ticket: u64, pub files: Vec<PlanFile>, pub notes: Vec<String> }

/// The plan a window last asked for, and the rename it last applied, kept for Revert.
#[derive(Default)]
pub(crate) struct Slots { planned: Option<(u64, Vec<Change>)>, applied: Option<(u64, Vec<Change>)> }
#[derive(Default)]
pub(crate) struct Renames { windows: Mutex<(u64, HashMap<String, Slots>)>, writing: Mutex<()> }

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { mutex.lock().unwrap_or_else(|p| p.into_inner()) }

impl Renames {
    pub(crate) fn planned(&self, label: &str, changes: Vec<Change>) -> u64 {
        let mut all = lock(&self.windows);
        all.0 += 1;
        let ticket = all.0;
        all.1.entry(label.into()).or_default().planned = Some((ticket, changes));
        ticket
    }

    /// A new page, or a closed solution or window: an old page's plan can never be applied.
    pub(crate) fn forget(&self, label: &str) { lock(&self.windows).1.remove(label); }

    pub(crate) fn paths(&self, label: &str, ticket: u64, revert: bool) -> Vec<PathBuf> {
        lock(&self.windows).1.get(label).and_then(|s| if revert { s.applied.as_ref() } else { s.planned.as_ref() })
            .filter(|(t, _)| *t == ticket).map(|(_, c)| c.iter().map(|c| c.path.clone()).collect()).unwrap_or_default()
    }

    /// Write a plan, or put an applied one back. Used once: a second try needs a new plan.
    pub(crate) fn write(&self, label: &str, ticket: u64, revert: bool, root: &Path) -> Result<Vec<PathBuf>, String> {
        let _one_at_a_time = lock(&self.writing);
        let changes = {
            let all = lock(&self.windows);
            let slots = all.1.get(label);
            let slot = if revert { slots.and_then(|s| s.applied.clone()) } else { slots.and_then(|s| s.planned.clone()) };
            slot.filter(|(t, _)| *t == ticket).ok_or("This rename is no longer current. Start it again.")?.1
        };
        let wanted: Vec<Change> = if revert { changes.iter().map(|c| Change { path: c.path.clone(), from: c.to.clone(), to: c.from.clone() }).collect() } else { changes.clone() };
        for change in &wanted { may_write(&change.path, root)?; }
        replace_all(&wanted, &mut |from, to| std::fs::rename(from, to))?;
        let mut all = lock(&self.windows);
        let slots = all.1.entry(label.into()).or_default();
        if revert { slots.applied = None; } else { slots.planned = None; slots.applied = Some((ticket, changes)); }
        Ok(wanted.into_iter().map(|c| c.path).collect())
    }
}

/// Every edit by file. Anything but plain text edits to files refuses the rename.
fn edits_by_path(answer: &Value) -> Result<Vec<(PathBuf, Vec<Edit>)>, String> {
    let groups: Vec<(&str, &Value)> = match (answer.get("documentChanges"), answer.get("changes")) {
        (Some(Value::Array(changes)), _) => changes.iter().map(|c| Ok((c["textDocument"]["uri"].as_str().ok_or("The language server wants to create, move or delete files, which Craidd does not do.")?, &c["edits"])))
            .collect::<Result<_, String>>()?,
        (_, Some(Value::Object(changes))) => changes.iter().map(|(uri, edits)| (uri.as_str(), edits)).collect(),
        _ => vec![],
    };
    groups.into_iter().map(|(uri, edits)| {
        let path = uri_path(uri).ok_or_else(|| format!("{uri} is not a file on this computer"))?;
        let edits: Vec<Edit> = serde_json::from_value(edits.clone()).map_err(|_| format!("The language server's edits to {} could not be read", path.display()))?;
        Ok((path, edits))
    }).collect()
}

fn every_edit(answer: &Value) -> Vec<(PathBuf, Edit)> {
    edits_by_path(answer).unwrap_or_default().into_iter().flat_map(|(path, edits)| edits.into_iter().map(move |e| (path.clone(), e))).collect()
}

/// Started from a use of an import, the server renames that file's copy only
/// (`import { area as zone }`). The declaration is where to start instead.
pub(crate) fn only_aliases(answer: &Value, old: &str, new: &str) -> bool {
    every_edit(answer).iter().any(|(_, e)| e.new_text == format!("{old} as {new}"))
}

/// Whether the edits include the place the user asked from.
pub(crate) fn reaches(answer: &Value, uri: &str, line: u32, character: u32) -> bool {
    let at = Position { line, character };
    uri_path(uri).is_some_and(|path| every_edit(answer).iter().any(|(p, e)| *p == path && e.range.start <= at && at <= e.range.end))
}

/// The places written `{ old: new }`: a shorthand `{ old }` whose property keeps its name.
pub(crate) fn kept_properties(answer: &Value, old: &str, new: &str) -> Vec<(PathBuf, Edit)> {
    let kept = format!("{old}: {new}");
    every_edit(answer).into_iter().filter(|(_, e)| e.new_text == kept).collect()
}

/// Whether every edit `own` makes in `path` is also one of `answer`'s.
pub(crate) fn includes(answer: &Value, own: &Value, path: &Path) -> bool {
    let places = |v: &Value| -> Vec<Range> { every_edit(v).into_iter().filter(|(p, _)| p == path).map(|(_, e)| e.range).collect() };
    let (all, own) = (places(answer), places(own));
    !own.is_empty() && own.iter().all(|range| all.contains(range))
}

/// Write `{ new: old }` at these places instead.
pub(crate) fn turn_round(answer: &mut Value, places: &[(PathBuf, Edit)], old: &str, new: &str) {
    let right = |uri: &str, edits: &mut Value| {
        let Some(path) = uri_path(uri) else { return };
        for edit in edits.as_array_mut().into_iter().flatten() {
            let Ok(this) = serde_json::from_value::<Edit>(edit.clone()) else { continue };
            if places.iter().any(|(p, e)| *p == path && *e == this) { edit["newText"] = Value::String(format!("{new}: {old}")); }
        }
    };
    if let Some(changes) = answer.get_mut("documentChanges").and_then(Value::as_array_mut) {
        for change in changes { if let Some(uri) = change["textDocument"]["uri"].as_str().map(String::from) { right(&uri, &mut change["edits"]); } }
    } else if let Some(changes) = answer.get_mut("changes").and_then(Value::as_object_mut) {
        for (uri, edits) in changes { right(uri, edits); }
    }
}

/// What the server leaves under the old name, so the user is not surprised.
pub(crate) fn notes(answer: &Value, old: &str, new: &str) -> Vec<String> {
    let mut notes = vec![];
    if only_aliases(answer, old, new) {
        notes.push(format!("Only this file's import changes, to \"{old} as {new}\". The original name comes from a file that exports it again."));
    }
    let mut again: Vec<PathBuf> = every_edit(answer).into_iter().filter(|(_, e)| e.new_text == format!("{new} as {old}")).map(|(p, _)| p).collect();
    again.dedup();
    if !again.is_empty() {
        let names: Vec<String> = again.iter().take(3).map(|p| p.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect();
        let more = if again.len() > 3 { format!(" and {} more", again.len() - 3) } else { String::new() };
        notes.push(format!("{}{more} will still export it as \"{old}\", so files that import it from there keep that name.", names.join(", ")));
    }
    notes
}

fn writable(path: &Path) -> bool {
    std::ffi::CString::new(path.as_os_str().as_bytes()).is_ok_and(|p| unsafe { libc::access(p.as_ptr(), libc::W_OK) } == 0)
}

/// Why the file a name is declared in is not the solution's own; None when it is.
pub(crate) fn declared_outside(uri: &str, root: &Path) -> Option<String> { may_write(&uri_path(uri)?, root).err() }

/// Why Craidd may not write this file, checked for open and unopened files alike.
fn may_write(path: &Path, root: &Path) -> Result<PathBuf, String> {
    let shown = path.display();
    let real_root = root.canonicalize().map_err(|e| format!("The solution folder cannot be read: {e}"))?;
    let real = path.canonicalize().map_err(|e| format!("{shown} cannot be read: {e}"))?;
    let Ok(inside) = real.strip_prefix(&real_root) else {
        return Err(if path.starts_with(root) || path.starts_with(&real_root) { format!("{shown} is a link to a file outside the solution") } else { format!("{shown} is outside the solution") });
    };
    if is_navigation_target(&real) { return Err(format!("{shown} is external source, opened read-only")); }
    let mut folder = real_root.clone();
    for part in inside.parent().into_iter().flat_map(Path::components) {
        let name = part.as_os_str().to_string_lossy();
        if NEVER.contains(&name.as_ref()) || OUTPUT.contains(&name.as_ref()) && (folder == real_root || PROJECT_FILES.iter().any(|f| folder.join(f).is_file())) {
            return Err(format!("{shown} is in {name}, which holds installed or generated files"));
        }
        folder.push(part);
    }
    if !real.is_file() { return Err(format!("{shown} is not a file")); }
    if !writable(&real) || !writable(&folder) { return Err(format!("{shown} is read-only")); }
    Ok(real)
}

/// Byte offset of a protocol position; `None` past the end of its line.
fn offset(text: &str, lines: &[usize], at: &Position) -> Option<usize> {
    let start = *lines.get(at.line as usize)?;
    let end = lines.get(at.line as usize + 1).copied().unwrap_or(text.len());
    let mut units = 0;
    for (i, c) in text[start..end].char_indices() {
        if units == at.character { return Some(start + i); }
        units += c.len_utf16() as u32;
    }
    (units == at.character).then_some(end)
}

fn line_starts(text: &str) -> Vec<usize> {
    let bytes = text.as_bytes();
    std::iter::once(0).chain((0..bytes.len()).filter(|&i| bytes[i] == b'\n' || bytes[i] == b'\r' && bytes.get(i + 1) != Some(&b'\n')).map(|i| i + 1)).collect()
}

/// `edits` sorted. Every one must replace exactly the old name.
fn apply(text: &str, edits: &[Edit], old: &str) -> Option<String> {
    let lines = line_starts(text);
    let (mut out, mut done) = (String::with_capacity(text.len() + 64), 0);
    for edit in edits {
        let (start, end) = (offset(text, &lines, &edit.range.start)?, offset(text, &lines, &edit.range.end)?);
        if start < done || text.get(start..end)? != old { return None; }
        out.push_str(&text[done..start]);
        out.push_str(&edit.new_text);
        done = end;
    }
    out.push_str(&text[done..]);
    Some(out)
}

fn has_word(text: &str, word: &str) -> bool {
    let part = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    text.match_indices(word).any(|(i, _)| !text[..i].chars().next_back().is_some_and(part) && !text[i + word.len()..].chars().next().is_some_and(part))
}

/// The files a rename would change. `tabs` are the files this window has open.
/// One target that cannot be written refuses the whole rename, by name.
pub(crate) fn plan(answer: &Value, old: &str, new: &str, root: &Path, tabs: &[String]) -> Result<(Vec<PlanFile>, Vec<Change>), String> {
    let open: HashMap<PathBuf, &String> = tabs.iter().filter_map(|tab| Some((Path::new(tab).canonicalize().ok()?, tab))).collect();
    let mut targets: BTreeMap<PathBuf, Vec<Edit>> = BTreeMap::new();
    for (path, mut edits) in edits_by_path(answer)? {
        if edits.is_empty() { continue; }
        let real = may_write(&path, root)?;
        edits.sort();
        edits.dedup();
        // The same file under two names, through a link: the same edits, once.
        if targets.insert(real, edits.clone()).is_some_and(|before| before != edits) { return Err(format!("{} is in the project under two names, with different edits", path.display())); }
    }
    if targets.is_empty() { return Err("The language server found nothing to rename here.".into()); }
    if targets.len() > FILE_LIMIT { return Err(format!("This would change {} files; Craidd renames across at most {FILE_LIMIT}.", targets.len())); }
    let real_root = root.canonicalize().map_err(|e| e.to_string())?;
    let (mut files, mut changes) = (vec![], vec![]);
    for (path, edits) in targets {
        let name = path.strip_prefix(&real_root).unwrap_or(&path).display().to_string();
        let tab = open.get(&path).map(|t| t.to_string());
        let (mut hash, mut has_new_name) = (String::new(), false);
        if tab.is_none() {
            let size = std::fs::metadata(&path).map_err(|e| format!("{name} cannot be read: {e}"))?.len();
            if size > TARGET_MAX_BYTES { return Err(format!("{name} is larger than {} MiB", TARGET_MAX_BYTES / (1024 * 1024))); }
            let from = std::fs::read(&path).map_err(|e| format!("{name} cannot be read: {e}"))?;
            let text = std::str::from_utf8(&from).map_err(|_| format!("{name} is not UTF-8 text"))?;
            // The server does not count a byte-order mark.
            let (mark, body) = text.strip_prefix('\u{feff}').map_or(("", text), |body| ("\u{feff}", body));
            let to = apply(body, &edits, old).ok_or_else(|| format!("{name} has changed since the language server read it. Wait a moment and try again."))?;
            has_new_name = has_word(body, new);
            let to = format!("{mark}{to}").into_bytes();
            hash = { use std::hash::{DefaultHasher, Hash, Hasher}; let mut h = DefaultHasher::new(); (&from, &to).hash(&mut h); format!("{:x}", h.finish()) };
            changes.push(Change { path: path.clone(), from, to });
        }
        files.push(PlanFile { path: path.display().to_string(), name, count: edits.len(), edits: if tab.is_some() { edits } else { vec![] }, tab, hash, has_new_name });
    }
    Ok((files, changes))
}

/// Replace every file or none. New contents are all on disk beside their files
/// before the first is replaced; if one replacement fails, the earlier ones go back.
fn replace_all(changes: &[Change], replace: &mut dyn FnMut(&Path, &Path) -> std::io::Result<()>) -> Result<(), String> {
    let same = |c: &Change| std::fs::read(&c.path).is_ok_and(|now| now == c.from);
    let changed = |c: &Change| format!("{} has changed. No file was written.", c.path.display());
    let mut staged: Vec<PathBuf> = vec![];
    // A folder that has turned read-only keeps its temporary files: say so, since nothing else will.
    let discard = |staged: &[PathBuf]| -> String {
        let left: Vec<&PathBuf> = staged.iter().filter(|p| std::fs::remove_file(p).is_err_and(|e| e.kind() != std::io::ErrorKind::NotFound)).collect();
        let folders: std::collections::BTreeSet<String> = left.iter().filter_map(|p| Some(p.parent()?.display().to_string())).collect();
        if left.is_empty() { return String::new(); }
        format!(" Craidd could not remove its temporary files, {} named .craidd-save-…, from {}. You can delete them.", left.len(), folders.into_iter().collect::<Vec<_>>().join(", "))
    };
    for change in changes {
        let made = if same(change) { stage_overwrite(&change.path, &change.to).map_err(|e| format!("{} cannot be written: {e}. No file was changed.", change.path.display())) } else { Err(changed(change)) };
        match made { Ok(path) => staged.push(path), Err(why) => return Err(why + &discard(&staged)), }
    }
    if let Some(change) = changes.iter().find(|c| !same(c)) { return Err(changed(change) + &discard(&staged)); }
    for (at, change) in changes.iter().enumerate() {
        let failed = if same(change) { replace(&staged[at], &change.path).err().map(|e| e.to_string()) } else { Some("it has just changed".into()) };
        let Some(why) = failed else { continue };
        let mut left = staged[at..].to_vec();
        // Only what this rename wrote goes back; a file changed since is somebody else's.
        let stuck: Vec<String> = changes[..at].iter().filter(|c| {
            let ours = std::fs::read(&c.path).is_ok_and(|now| now == c.to);
            !ours || stage_overwrite(&c.path, &c.from).and_then(|t| std::fs::rename(&t, &c.path).inspect_err(|_| left.push(t))).is_err()
        }).map(|c| c.path.display().to_string()).collect();
        let outcome = if stuck.is_empty() { "Every file was put back as it was.".into() } else { format!("These could not be put back and need checking: {}", stuck.join(", ")) };
        return Err(format!("{} could not be written: {why}. {outcome}{}", change.path.display(), discard(&left)));
    }
    let mut folders: Vec<&Path> = changes.iter().filter_map(|c| c.path.parent()).collect();
    folders.dedup();
    for folder in folders { let _ = crate::commands::fs::sync_directory(folder); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    struct Dir(PathBuf);
    impl Drop for Dir { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    impl Dir {
        fn new(name: &str) -> Dir {
            let dir = std::env::temp_dir().join(format!("craidd-rename-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Dir(dir.canonicalize().unwrap())
        }
        fn file(&self, name: &str, text: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            path
        }
        fn text(&self, name: &str) -> String { fs::read_to_string(self.0.join(name)).unwrap() }
        fn names(&self) -> Vec<String> { let mut n: Vec<String> = fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect(); n.sort(); n }
    }
    fn at(line: u32, from: u32, to: u32, text: &str) -> Value { json!({"range": {"start": {"line": line, "character": from}, "end": {"line": line, "character": to}}, "newText": text}) }
    fn answer(files: &[(&Path, Value)]) -> Value { json!({"changes": files.iter().map(|(p, e)| (super::super::adapter::file_uri(p), e.clone())).collect::<serde_json::Map<_, _>>()}) }
    fn refused(answer: Value, root: &Path) -> String { plan(&answer, "area", "zone", root, &[]).err().expect("refused") }

    #[test]
    fn a_plan_edits_the_old_name_only_wherever_lines_and_characters_fall() {
        let dir = Dir::new("text");
        let a = dir.file("a.ts", "\u{feff}area;\r\n/* 😀é */ area(area);\rarea");
        let b = dir.file("b.ts", "export { area }; let zone;\n");
        let tab = dir.file("open.ts", "area");
        let all = answer(&[(&a, json!([at(2, 0, 4, "zone"), at(0, 0, 4, "zone"), at(1, 15, 19, "zone"), at(1, 10, 14, "zone"), at(1, 10, 14, "zone")])),
            (&b, json!([at(0, 9, 13, "zone as area")])), (&tab, json!([at(0, 0, 4, "zone")]))]);
        let (files, changes) = plan(&all, "area", "zone", &dir.0, &[tab.display().to_string()]).unwrap();
        assert_eq!(files.iter().map(|f| (f.name.as_str(), f.count, f.tab.is_some(), f.has_new_name)).collect::<Vec<_>>(),
            [("a.ts", 4, false, false), ("b.ts", 1, false, true), ("open.ts", 1, true, false)]);
        assert_eq!(files[2].edits.len(), 1, "the editor gets the open file's edits");
        assert_eq!(String::from_utf8(changes[0].to.clone()).unwrap(), "\u{feff}zone;\r\n/* 😀é */ zone(zone);\rzone");
        assert_eq!(String::from_utf8(changes[1].to.clone()).unwrap(), "export { zone as area }; let zone;\n");
        assert_eq!(changes.len(), 2, "an open file is never written");
        fs::write(&a, "// new\narea;\n").unwrap();
        assert!(refused(all, &dir.0).contains("a.ts has changed since the language server read it"));
        assert!(refused(json!({"changes": {}}), &dir.0).contains("nothing to rename"));
        assert!(refused(json!({"documentChanges": [{"kind": "rename", "oldUri": "a", "newUri": "b"}]}), &dir.0).contains("create, move or delete"));
    }

    #[test]
    fn an_import_that_only_gains_an_alias_is_recognised_and_what_keeps_the_old_name_is_said() {
        let (a, b) = (Path::new("/s/a.ts"), Path::new("/s/index.ts"));
        let local = answer(&[(a, json!([at(0, 9, 13, "area as zone"), at(1, 4, 8, "zone")]))]);
        assert!(only_aliases(&local, "area", "zone") && notes(&local, "area", "zone")[0].contains("Only this file's import"));
        let whole = answer(&[(a, json!([at(0, 16, 20, "zone")])), (b, json!([at(0, 9, 13, "zone as area")]))]);
        assert!(!only_aliases(&whole, "area", "zone"));
        assert_eq!(notes(&whole, "area", "zone"), ["index.ts will still export it as \"area\", so files that import it from there keep that name."]);
        assert!(reaches(&whole, "file:///s/a.ts", 0, 20) && !reaches(&whole, "file:///s/a.ts", 0, 21) && !reaches(&whole, "file:///s/b.ts", 0, 16));
        assert!(notes(&answer(&[(a, json!([at(0, 9, 13, "area: zone")]))]), "area", "zone").is_empty(), "a shorthand property keeps its name silently, as it should");
    }

    #[test]
    fn one_target_that_may_not_be_written_refuses_the_whole_rename_by_name() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let (dir, out) = (Dir::new("targets"), Dir::new("outside"));
        let good = dir.file("src/good.ts", "area");
        let one = json!([at(0, 0, 4, "zone")]);
        let with = |path: &Path| refused(answer(&[(&good, one.clone()), (path, one.clone())]), &dir.0);
        dir.file("app/package.json", "{}");
        for (path, why) in [("node_modules/x/a.ts", "node_modules"), ("src/node_modules/a.ts", "node_modules"), ("dist/a.js", "dist"), ("app/build/a.js", "build")] {
            assert!(with(&dir.file(path, "area")).contains(&format!("{path} is in {why}, which holds")), "{path}");
        }
        assert!(plan(&answer(&[(&dir.file("src/build/a.ts", "area"), one.clone())]), "area", "zone", &dir.0, &[]).is_ok(), "a source folder that happens to be called build");
        let away = out.file("away.ts", "area");
        assert!(with(&away).contains("is outside the solution"));
        symlink(&away, dir.0.join("src/link.ts")).unwrap();
        assert!(with(&dir.0.join("src/link.ts")).contains("link to a file outside"));
        symlink(&good, dir.0.join("src/same.ts")).unwrap();
        let (files, _) = plan(&answer(&[(&good, one.clone()), (&dir.0.join("src/same.ts"), one.clone())]), "area", "zone", &dir.0, &[]).unwrap();
        assert_eq!(files.len(), 1, "one file under two names is changed once");
        let locked = dir.file("src/locked.ts", "area");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o444)).unwrap();
        assert!(with(&locked).contains("locked.ts is read-only"));
        assert!(with(&dir.0.join("src/gone.ts")).contains("cannot be read"));
        assert_eq!(dir.text("src/good.ts"), "area");
    }

    #[test]
    fn unopened_files_are_replaced_all_or_none_and_can_be_put_back() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Dir::new("write");
        let names = ["a.ts", "b.ts", "c.ts"];
        let paths: Vec<PathBuf> = names.iter().map(|n| dir.file(n, "area")).collect();
        fs::set_permissions(&paths[0], fs::Permissions::from_mode(0o640)).unwrap();
        let one = json!([at(0, 0, 4, "zone")]);
        let all = answer(&paths.iter().map(|p| (p.as_path(), one.clone())).collect::<Vec<_>>());
        let changes = || plan(&all, "area", "zone", &dir.0, &[]).unwrap().1;
        let texts = || names.map(|n| dir.text(n));

        // The third replacement fails: the first two go back, and nothing is left behind.
        let mut calls = 0;
        let why = replace_all(&changes(), &mut |from, to| { calls += 1; if calls == 3 { Err(std::io::Error::other("disk gone")) } else { fs::rename(from, to) } }).unwrap_err();
        assert!(why.contains("c.ts could not be written: disk gone. Every file was put back"), "{why}");
        assert_eq!((texts(), dir.names()), (["area"; 3].map(String::from), names.map(String::from).to_vec()));
        // Another program writes b.ts between: its text stays, and the message says so.
        let mut calls = 0;
        let b = paths[1].clone();
        let why = replace_all(&changes(), &mut |from, to| { calls += 1; let done = fs::rename(from, to); if calls == 2 { fs::write(&b, "theirs").unwrap(); fs::write(dir.0.join("c.ts"), "theirs").unwrap(); } done }).unwrap_err();
        assert!(why.contains("c.ts could not be written") && why.contains("need checking") && why.contains("b.ts") && !why.contains("a.ts"), "{why}");
        assert_eq!(texts(), ["area", "theirs", "theirs"].map(String::from));

        for path in &paths[1..] { fs::write(path, "area").unwrap(); }
        let renames = Renames::default();
        let ticket = renames.planned("w", changes());
        fs::write(&paths[2], "area ").unwrap();
        assert!(renames.write("w", ticket, false, &dir.0).unwrap_err().contains("c.ts has changed. No file was written."));
        assert_eq!(texts(), ["area", "area", "area "].map(String::from));
        fs::write(&paths[2], "area").unwrap();
        assert!(renames.write("other", ticket, false, &dir.0).is_err(), "another window's ticket");
        let ticket = renames.planned("w", changes());
        renames.write("w", ticket, false, &dir.0).unwrap();
        assert_eq!(texts(), ["zone"; 3].map(String::from));
        assert_eq!(fs::metadata(&paths[0]).unwrap().permissions().mode() & 0o777, 0o640);
        assert!(renames.write("w", ticket, false, &dir.0).is_err(), "applied once");
        // A later preview does not take Revert away. A changed file refuses it, whole.
        renames.planned("w", vec![]);
        fs::write(&paths[0], "mine").unwrap();
        assert!(renames.write("w", ticket, true, &dir.0).is_err());
        assert_eq!(texts(), ["mine", "zone", "zone"].map(String::from));
        fs::write(&paths[0], "zone").unwrap();
        renames.write("w", ticket, true, &dir.0).unwrap();
        assert_eq!((texts(), dir.names().len()), (["area"; 3].map(String::from), 3));
        // A new page takes the window over.
        let ticket = renames.planned("w", changes());
        renames.forget("w");
        assert!(renames.write("w", ticket, false, &dir.0).unwrap_err().contains("no longer current"));
    }

    #[test]
    fn temporary_files_that_cannot_be_removed_are_named_with_their_folder() {
        use std::os::unix::fs::PermissionsExt;
        let dir = Dir::new("left");
        let paths = [dir.file("a.ts", "area"), dir.file("locked/b.ts", "area"), dir.file("locked/c.ts", "area")];
        let changes: Vec<Change> = paths.iter().map(|p| Change { path: p.clone(), from: b"area".to_vec(), to: b"zone".to_vec() }).collect();
        let locked = dir.0.join("locked");
        let mode = |bits| fs::set_permissions(&locked, fs::Permissions::from_mode(bits)).unwrap();
        let why = replace_all(&changes, &mut |from, to| { let done = fs::rename(from, to); mode(0o555); done }).unwrap_err();
        mode(0o755);
        let left = fs::read_dir(&locked).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(".craidd-save-")).count();
        assert_eq!((dir.text("a.ts").as_str(), left), ("area", 2));
        assert!(why.contains("Every file was put back as it was. Craidd could not remove its temporary files, 2 named .craidd-save-…, from ") && why.contains(&*locked.to_string_lossy()), "{why}");
    }

    #[test]
    fn a_shorthand_is_turned_round_only_where_it_is_named_wrong() {
        let (a, b) = (Path::new("/s/a.cjs"), Path::new("/s/b.cjs"));
        let before = answer(&[(a, json!([at(1, 19, 23, "area: zone"), at(3, 2, 6, "area: zone")])), (b, json!([at(1, 19, 23, "area: zone"), at(5, 0, 4, "zone")]))]);
        let documents = json!({ "documentChanges": before["changes"].as_object().unwrap().iter().map(|(uri, edits)| json!({ "textDocument": { "uri": uri }, "edits": edits })).collect::<Vec<_>>() });
        for mut whole in [before, documents] {
            let kept = kept_properties(&whole, "area", "zone");
            assert_eq!(kept.len(), 3);
            assert!(includes(&whole, &answer(&[(a, json!([at(3, 2, 6, "area: zone")]))]), a));
            assert!(!includes(&whole, &answer(&[(a, json!([at(0, 9, 13, "zone"), at(1, 19, 23, "area: zone")]))]), a), "the function is not renamed");
            assert!(!includes(&whole, &answer(&[]), a), "no answer proves nothing");
            turn_round(&mut whole, &kept[..1], "area", "zone");
            let texts: Vec<_> = every_edit(&whole).into_iter().map(|(p, e)| (p, e.range.start.line, e.new_text)).collect();
            assert_eq!(texts, [(a.into(), 1, "zone: area".into()), (a.into(), 3, "area: zone".to_string()), (b.into(), 1, "area: zone".into()), (b.into(), 5, "zone".into())]);
        }
    }
}
