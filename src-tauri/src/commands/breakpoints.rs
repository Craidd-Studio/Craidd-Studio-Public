use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Breakpoint {
    pub file: String,
    pub line: u32,
    pub scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<String>,
}

/// The scope shared by every linked instance of a solution.
pub const ALL_INSTANCES: &str = "all";

/// A definition belongs to the solution; `scope` names the stable linked
/// instance whose debugger activates it, or [`ALL_INSTANCES`]. Two instances
/// may own independent definitions on the same line, so identity is
/// file, line and scope.
fn normalize_breakpoints(mut points: Vec<Breakpoint>) -> Vec<Breakpoint> {
    let mut seen = HashSet::new();
    points.retain_mut(|point| {
        let scope = point.scope.trim();
        point.scope = if scope.is_empty() { ALL_INSTANCES.into() } else { scope.to_owned() };
        point.condition = point.condition.take().map(|value| value.trim().to_owned()).filter(|value| !value.is_empty());
        seen.insert((point.file.clone(), point.line, point.scope.clone()))
    });
    points
}

/// Whether a debugger acting for any of `instances` should stop here.
pub fn active_for(point: &Breakpoint, instances: &[String]) -> bool {
    point.scope == ALL_INSTANCES || instances.iter().any(|id| id == &point.scope)
}

/// The definitions a debugger acting for `instances` activates.
pub fn active_points(points: &[Breakpoint], instances: &[String]) -> Vec<Breakpoint> {
    points.iter().filter(|point| active_for(point, instances)).cloned().collect()
}

fn store_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    Ok(PathBuf::from(home).join(".craidd-studio/breakpoints.json"))
}

fn read_all() -> Result<HashMap<String, Vec<Breakpoint>>, String> {
    let path = store_path()?;
    if !path.exists() { return Ok(HashMap::new()); }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| format!("Invalid breakpoints.json: {e}"))
}

#[tauri::command]
pub fn load_breakpoints(solution_path: String) -> Result<Vec<Breakpoint>, String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let key = fs::canonicalize(solution_path).map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    Ok(normalize_breakpoints(read_all()?.remove(&key).unwrap_or_default()))
}

#[tauri::command]
pub fn save_breakpoints(app: AppHandle, solution_path: String, breakpoints: Vec<Breakpoint>) -> Result<(), String> {
    if breakpoints.len() > 2_000 || breakpoints.iter().any(|point| point.line == 0 || point.file.is_empty() || point.scope.len() > 120
        || point.condition.as_ref().is_some_and(|value| value.len() > 256 || value.chars().any(char::is_control))) {
        return Err("Invalid breakpoint list".into());
    }
    let breakpoints = normalize_breakpoints(breakpoints);
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let key = fs::canonicalize(solution_path).map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    let mut all = read_all()?;
    all.insert(key.clone(), breakpoints.clone());
    let path = store_path()?;
    fs::create_dir_all(path.parent().ok_or("Invalid breakpoint path")?).map_err(|e| e.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&temp, serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    fs::rename(temp, path).map_err(|e| e.to_string())?;
    drop(_guard);
    super::debug::update_solution_breakpoints(&app, &key, &breakpoints);
    let _ = app.emit("craidd:breakpoints-changed", serde_json::json!({
        "solutionPath": key, "breakpoints": breakpoints,
    }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(line: u32, scope: &str) -> Breakpoint {
        Breakpoint { file: "/project/main.rs".into(), line, scope: scope.into(), condition: None }
    }

    #[test]
    fn instance_scopes_survive_normalization_and_share_a_line() {
        let mut first = point(8, "instance-a");
        first.condition = Some(" i > 6 ".into());
        let points = normalize_breakpoints(vec![first, point(8, "instance-b"), point(8, "instance-a"),
            point(10, " "), point(10, "all")]);
        let scopes: Vec<_> = points.iter().map(|point| (point.line, point.scope.as_str())).collect();
        assert_eq!(scopes, vec![(8, "instance-a"), (8, "instance-b"), (10, "all")]);
        assert_eq!(points[0].condition.as_deref(), Some("i > 6"));
    }

    #[test]
    fn activation_is_all_or_an_owned_instance() {
        let points = vec![point(2, "cs1"), point(3, "cs2"), point(4, "all")];
        let lines = |ids: &[&str]| active_points(&points, &ids.iter().map(|id| id.to_string()).collect::<Vec<_>>())
            .into_iter().map(|point| point.line).collect::<Vec<_>>();
        assert_eq!(lines(&["cs1"]), vec![2, 4]);
        assert_eq!(lines(&["cs2"]), vec![3, 4]);
        assert_eq!(lines(&[]), vec![4]);
        assert_eq!(lines(&["cs1", "cs2"]), vec![2, 3, 4]);
    }

    #[test]
    fn old_breakpoint_json_has_no_condition() {
        let point: Breakpoint = serde_json::from_str(r#"{"file":"/p/main.cs","line":4,"scope":"all"}"#).unwrap();
        assert!(point.condition.is_none());
    }
}
