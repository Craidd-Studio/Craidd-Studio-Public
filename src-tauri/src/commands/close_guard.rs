//! Asks a window's page before the desktop may close the window, because only the page knows, at that
//! moment, whether it holds unsaved files. A page that never asked to be guarded closes at once.
//! Logging out does not wait for a page, so while any has unsaved files the desktop's own dialog is told.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

/// After this long without an answer the page is taken for dead, and closing again closes the window.
const PATIENCE: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Guard { approved: bool, asked: Option<Instant>, unsaved: bool }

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

    fn unsaved(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter()
            .find_map(|(label, guard)| guard.unsaved.then(|| label.clone()))
    }
}

pub fn forget(app: &AppHandle, label: &str) {
    app.state::<CloseGuards>().0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(label);
    hold_logout(app);
}

/// What GTK gave for the running objection to logging out.
#[derive(Default)]
pub struct LogoutHold(Mutex<Option<u32>>);

/// Objects to logging out while a window has unsaved files. GNOME, Cinnamon and Xfce then show the reason
/// and let the user log out anyway. Without such a session manager this does nothing.
fn hold_logout(app: &AppHandle) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        use gtk::prelude::{Cast, GtkApplicationExt};
        let hold = app.state::<LogoutHold>();
        let mut held = hold.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let unsaved = app.state::<CloseGuards>().unsaved();
        if unsaved.is_some() == held.is_some() { return; }
        let Some(gtk_app) = gtk::gio::Application::default().and_then(|app| app.downcast::<gtk::Application>().ok()) else { return };
        if let Some(cookie) = held.take() { return gtk_app.uninhibit(cookie); }
        let window = unsaved.and_then(|label| app.get_webview_window(&label)).and_then(|window| window.gtk_window().ok());
        let cookie = gtk_app.inhibit(window.as_ref(), gtk::ApplicationInhibitFlags::LOGOUT, Some("Some files are not saved"));
        *held = (cookie != 0).then_some(cookie);
    });
}

/// The page's files changed from all saved to not all saved, or back.
#[tauri::command]
pub fn set_window_unsaved(window: WebviewWindow, guards: tauri::State<'_, CloseGuards>, unsaved: bool) {
    guards.change(window.label(), |guard| guard.unsaved = unsaved);
    hold_logout(window.app_handle());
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
    guards.change(window.label(), |guard| { guard.approved = close; guard.asked = None; });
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

        guards.change("w", |guard| guard.approved = true);
        assert!(guards.may_close("w", start));
        assert_eq!(guards.unsaved(), None);
        guards.change("w", |guard| guard.unsaved = true);
        assert_eq!(guards.unsaved().as_deref(), Some("w"));
    }
}
