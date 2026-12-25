//! Asks a window's page before the desktop may close the window, because only the page knows, at that
//! moment, whether it holds unsaved files. A page that never asked to be guarded closes at once.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, WebviewWindow};

/// After this long without an answer the page is taken for dead, and closing again closes the window.
const PATIENCE: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Guard { approved: bool, asked: Option<Instant> }

#[derive(Default)]
pub struct CloseGuards(Mutex<HashMap<String, Guard>>);

impl CloseGuards {
    fn may_close(&self, label: &str, now: Instant) -> bool {
        let mut guards = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(guard) = guards.get_mut(label) else { return true };
        if guard.approved || guard.asked.is_some_and(|asked| now.duration_since(asked) >= PATIENCE) { return true; }
        guard.asked.get_or_insert(now);
        false
    }

    fn change(&self, label: &str, change: impl FnOnce(&mut Guard)) {
        let mut guards = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(guard) = guards.get_mut(label) { change(guard); }
    }

    pub fn forget(&self, label: &str) {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(label);
    }
}

/// For the desktop's close request. When this is false, the page has been asked instead.
pub fn may_close(window: &tauri::Window) -> bool {
    window.state::<CloseGuards>().may_close(window.label(), Instant::now())
        || window.emit_to(window.label(), "craidd:close-requested", ()).is_err()
}

#[tauri::command]
pub fn guard_window_close(window: WebviewWindow, guards: tauri::State<'_, CloseGuards>) {
    guards.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(window.label().into(), Guard::default());
}

/// The page has the question. With `close` it also agrees, and the window closes the usual way.
#[tauri::command]
pub fn answer_window_close(window: WebviewWindow, guards: tauri::State<'_, CloseGuards>, close: bool) -> Result<(), String> {
    guards.change(window.label(), |guard| *guard = Guard { approved: close, asked: None });
    if close { window.close().map_err(|error| error.to_string())?; }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_guarded_window_closes_only_when_its_page_agrees_or_is_dead() {
        let guards = CloseGuards::default();
        let start = Instant::now();
        assert!(guards.may_close("start-screen", start));

        guards.0.lock().unwrap().insert("w".into(), Guard::default());
        assert!(!guards.may_close("w", start));
        assert!(!guards.may_close("w", start + Duration::from_secs(1)), "an impatient second click");
        guards.change("w", |guard| guard.asked = None); // It answered, and is asking the user.
        assert!(!guards.may_close("w", start + Duration::from_secs(60)));
        assert!(guards.may_close("w", start + Duration::from_secs(64)), "no answer this time");

        guards.change("w", |guard| *guard = Guard { approved: true, asked: None });
        assert!(guards.may_close("w", start));
        guards.forget("w");
        assert!(guards.may_close("w", start));
    }
}
