//! Asks a window's page before the desktop may close the window, because only the page knows, at that
//! moment, whether it holds unsaved files. A page that never asked to be guarded closes at once.
//! Logging out does not wait for a page, so while any has unsaved files the desktop's own dialog is told.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use glib::prelude::ToVariant;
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

    fn unsaved(&self) -> bool {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).values().any(|guard| guard.unsaved)
    }
}

pub fn forget(app: &AppHandle, label: &str) {
    app.state::<CloseGuards>().0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(label);
    hold_logout(app);
}

/// The desktops that ask before logging out, as bus name, path and interface: GNOME and Cinnamon, then Xfce.
const SESSION_MANAGERS: [[&str; 3]; 2] = [
    ["org.gnome.SessionManager", "/org/gnome/SessionManager", "org.gnome.SessionManager"],
    ["org.xfce.SessionManager", "/org/xfce/SessionManager", "org.xfce.Session.Manager"],
];

/// The running objection to logging out: who has it, and its number there.
#[derive(Default)]
pub struct LogoutHold(Mutex<Option<([&'static str; 3], u32)>>);

/// Objects to logging out while a window has unsaved files. The desktop then shows the reason and lets the
/// user log out anyway. Elsewhere this does nothing. GTK could ask too, but would not say which app it is.
fn hold_logout(app: &AppHandle) {
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
        let hold = app.state::<LogoutHold>();
        let mut held = hold.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let unsaved = app.state::<CloseGuards>().unsaved();
        if unsaved == held.is_some() { return; }
        *held = match *held {
            Some((manager, cookie)) => { let _ = ask(manager, "Uninhibit", (cookie,).to_variant()); None }
            None => SESSION_MANAGERS.into_iter().find_map(|manager| {
                // The name of the installed .desktop file, no window, and 1 for logging out.
                let answer = ask(manager, "Inhibit", ("craidd-studio", 0u32, "Some files are not saved", 1u32).to_variant())?;
                Some((manager, answer.child_value(0).get::<u32>()?))
            }),
        };
    });
}

fn ask([name, path, interface]: [&str; 3], method: &str, arguments: glib::Variant) -> Option<glib::Variant> {
    use gtk::gio;
    gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?
        .call_sync(Some(name), path, interface, method, Some(&arguments), None, gio::DBusCallFlags::NO_AUTO_START, 2_000, gio::Cancellable::NONE)
        .ok()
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
        assert!(!guards.unsaved());
        guards.change("w", |guard| guard.unsaved = true);
        assert!(guards.unsaved());
    }
}
