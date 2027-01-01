pub mod terminal;
mod commands;
mod types;
mod process_supervisor;
mod lsp;
mod open_solutions;
mod ownership;
#[cfg(test)]
mod test_exec;
mod metric_csv;
mod perf_model;
mod perf_capture;
mod perf_symbols;
mod mono_jit_helper;

pub use process_supervisor::entry as process_supervisor_entry;

use tauri::Manager;

use commands::fs::{resolve_document_path, read_document_image, read_dir_tree, read_dir_children, read_dir_tree_filtered, read_file, write_file, create_folder, stat_files, overwrite_file, delete_path, rename_path};
use commands::search::search_in_path;
use commands::toolchain::{get_toolchain, scan_toolchain, ensure_project_toolchain, set_tool_default, preferences_file_path, read_project_tool_override, write_project_tool_override};
use commands::build::{BuildManager, start_cargo, stop_cargo};
use commands::solution::{
    create_project_folder, find_ancestor_solution, load_solution, load_solution_named,
    save_project, save_solution, save_solution_configs, scan_craidd_files, remove_project, delete_project,
    edit_cln_repoint_entry,
    plan_craidd_filename,
    scan_craidd_in_folder_cmd,
    folder_language_claims_cmd,
    wipe_and_recreate_craidd,
    folder_is_empty,
    rescan_language_suggestion,
    set_solution_build_defaults,
};
use commands::manifests::read_manifests;
use commands::infer::infer_configs;
use commands::window::{WindowRequests, get_startup_state, is_chromeos_guest, record_workspace_open, take_window_open_request, open_workspace_window, open_welcome_window, apply_window_geometry, capture_window_geometry};
use commands::runner::{RunnerManager, start_config, stop_config};
use commands::linked_windows::{LinkedWindowRegistry, update_linked_window, set_linked_window_visible, update_parked_window_configuration, close_linked_window, get_application_windows, exit_application, stop_solution_sessions, view_linked_window, focus_linked_window, dispatch_linked_window_command, start_linked_action, acknowledge_linked_action, stop_linked_action, stop_linked_member, reveal_linked_problem, remove_linked_window, prepare_native_close, note_window_shown, get_linked_runtime, mark_linked_window_ready, abort_parked_restore, clear_native_close_guard, reset_linked_action, preview_linked_action, probe_linked_readiness};
use commands::breakpoints::{load_breakpoints, save_breakpoints};
use commands::linked_windows::restart_linked_sessions;
use commands::debug::{DebugBuildManager, DebugManager, start_debug, debug_control, debug_inspect,
    debug_step_native_thread_only, debug_release_native_holds, debug_step_thread_only, debug_release_thread_holds, debug_select_thread, debug_pause_window,
    debug_refresh_threads, debug_ldi_partner_threads, debug_select_ldi_partner_thread};

#[tauri::command]
fn show_main_window(w: tauri::WebviewWindow, requests: tauri::State<'_, WindowRequests>) -> Result<(), String> {
    if requests.1.lock().map_err(|e| e.to_string())?.contains(w.label()) { return Ok(()); }
    if w.is_visible().map_err(|e| e.to_string())? { return Ok(()); }
    w.show().map_err(|e| e.to_string())?;
    note_window_shown(&w.app_handle(), w.label());

    // Some Wayland compositors register native decoration hit regions late.
    // ChromeOS reports X-Generic, while desktop GNOME reports GNOME.
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_ascii_lowercase();
    if (desktop.contains("gnome") || desktop.contains("x-generic"))
        && std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland") {
        let _ = w.set_resizable(false);
        let _ = w.set_resizable(true);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    process_supervisor::initialize(&std::env::current_exe().expect("could not find IDE executable"))
        .expect("could not initialize IDE process cleanup supervisor");
    tauri::Builder::default()
        .manage(commands::close_guard::CloseGuards::default())
        .manage(commands::close_guard::LogoutHold::default())
        .manage(terminal::Terminals::default())
        .manage(BuildManager::default())
        .manage(WindowRequests::default())
        .manage(RunnerManager::default())
        .manage(commands::tauri_dev::TauriDevServers::default())
        .manage(DebugManager::default())
        .manage(commands::profiling::ProfileManager::default())
        .manage(commands::metrics::MetricManager::default())
        .manage(DebugBuildManager::default())
        .manage(commands::ldi::LdiManager::default())
        .manage(commands::native_debug::NativeDebugManager::default())
        .manage(commands::build_order::OrderManager::default())
        .manage(LinkedWindowRegistry::default())
        .manage(lsp::commands::LspManager::default())
        .setup(|app| {
            app.manage(perf_capture::PerfManager::new(app.path().app_cache_dir()?.join("profiling/perf")));
            Ok(())
        })
        .on_page_load(|view, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                view.state::<terminal::Terminals>().close(view.window().label(), None);
                commands::close_guard::forget(view.app_handle(), view.window().label());
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                commands::close_guard::forget(window.app_handle(), window.label());
                window.state::<terminal::Terminals>().close(window.label(), None);
                window.state::<commands::metrics::MetricManager>().close(window.label());
                commands::perf::close(window.app_handle(), window.label());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !commands::close_guard::may_close(window) || !prepare_native_close(window) {
                    api.prevent_close();
                    return;
                }
                capture_window_geometry(window);
                let closing_window = window.clone();
                // Never wait for LDI/DAP teardown from the native event loop.
                std::thread::spawn(move || {
                    commands::build::cancel_window_build(&closing_window);
                    commands::runner::cancel_window_run(&closing_window);
                    commands::debug::cancel_window_debug(&closing_window);
                    commands::profiling::stop(&closing_window.app_handle(),closing_window.label(),"Profiling window closed");
                    closing_window.state::<commands::metrics::MetricManager>().close(closing_window.label());
                    commands::perf::close(closing_window.app_handle(), closing_window.label());
                });
                lsp::commands::close_window(window.app_handle(), window.label());
                remove_linked_window(window);
            }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::close_guard::guard_window_close, commands::close_guard::answer_window_close, commands::close_guard::set_window_unsaved,
            terminal::terminal_open, terminal::terminal_control, terminal::terminal_read, terminal::terminal_exit, terminal::terminal_close, terminal::terminal_clipboard,
            commands::metrics::metric_action,
            commands::perf::perf_action,
            read_file,
            resolve_document_path,
            read_document_image,
            read_dir_tree,
            read_dir_children,
            read_dir_tree_filtered,
            write_file,
            create_folder,
            stat_files,
            overwrite_file,
            delete_path,
            rename_path,
            show_main_window,
            commands::window_title::set_title_badge,
            debug_inspect,
            commands::external_tools::find_vscode,
            commands::external_tools::open_in_vscode,
            commands::window::abort_initial_hidden_window,
            commands::ldi::set_ldi_blue,
            commands::ldi::list_ldi_call_sites,
            commands::ldi::remove_ldi_blue,
            commands::ldi::reconcile_ldi_blues_on_save,
            commands::ldi::get_ldi_blues,
            commands::ldi::abandon_ldi_reproduction,
            commands::native_debug::get_native_debug_context,
            commands::native_debug::native_debug_control,
            commands::native_debug::native_debug_threads,
            commands::native_debug::native_debug_select_thread,
            commands::native_debug::native_debug_step_thread_only,
            get_linked_runtime,
            mark_linked_window_ready,
            abort_parked_restore,
            update_parked_window_configuration,
            find_ancestor_solution,
            scan_craidd_files,
            load_solution,
            load_solution_named,
            save_project,
            save_solution,
            save_solution_configs,
            create_project_folder,
            commands::project_creation::preview_project_creation,
            commands::project_creation::create_project_from_template,
            remove_project,
            delete_project,
            edit_cln_repoint_entry,
            plan_craidd_filename,
            scan_craidd_in_folder_cmd,
            folder_language_claims_cmd,
            wipe_and_recreate_craidd,
            folder_is_empty,
            rescan_language_suggestion,
            set_solution_build_defaults,
            search_in_path,
            read_manifests,
            get_toolchain,
            scan_toolchain,
            ensure_project_toolchain,
            set_tool_default,
            commands::toolchain::set_debug_symbol_downloads,
            preferences_file_path,
            read_project_tool_override,
            write_project_tool_override,
            start_cargo,
            stop_cargo,
            start_config,
            stop_config,
            infer_configs,
            get_startup_state,
            is_chromeos_guest,
            record_workspace_open,
            take_window_open_request,
            open_workspace_window,
            open_welcome_window,
            apply_window_geometry,
            update_linked_window,
            set_linked_window_visible,
            close_linked_window,
            get_application_windows,
            exit_application,
            stop_solution_sessions,
            view_linked_window,
            focus_linked_window,
            dispatch_linked_window_command,
            load_breakpoints,
            save_breakpoints,
            commands::profiling::profiling_bridge,
            commands::profiling::start_profiling,
            commands::profiling::stop_profiling,
            commands::profiling::profile_record_again,
            commands::profiling::get_profile,
            commands::gold::load_gold,
            commands::gold::edit_gold,
            commands::gold::export_gold_instrumentation,
            commands::processes::list_attach_processes,
            commands::processes::process_modules,
            commands::processes::attach_adapter_choices,
            commands::debug::attach_to_process,
            start_debug,
            commands::tauri_dev::describe_debug_prerequisites,
            debug_control,
            debug_step_native_thread_only,
            debug_release_native_holds,
            debug_step_thread_only,
            debug_release_thread_holds,
            debug_select_thread,
            debug_pause_window,
            debug_refresh_threads,
            debug_ldi_partner_threads,
            debug_select_ldi_partner_thread,
            start_linked_action,
            preview_linked_action,
            probe_linked_readiness,
            acknowledge_linked_action,
            stop_linked_action,
            stop_linked_member,
            restart_linked_sessions,
            reveal_linked_problem,
            clear_native_close_guard,
            reset_linked_action,
            lsp::commands::lsp_enabled,
            lsp::commands::lsp_subscribe,
            lsp::commands::lsp_attach,
            lsp::commands::lsp_attribute,
            lsp::commands::lsp_open,
            lsp::commands::lsp_change,
            lsp::commands::lsp_mark_desynced,
            lsp::commands::lsp_resync,
            lsp::commands::lsp_save,
            lsp::commands::lsp_close,
            lsp::commands::lsp_pull,
            lsp::commands::lsp_cancel_pull,
            lsp::commands::lsp_hover,
            lsp::commands::lsp_signature_help,
            lsp::commands::lsp_code_action,
            lsp::commands::lsp_prepare_rename,
            lsp::commands::lsp_rename,
            lsp::commands::lsp_rename_write,
            lsp::commands::lsp_definition,
            lsp::commands::lsp_references,
            lsp::commands::lsp_document_symbol,
            lsp::commands::lsp_cancel_provider,
            lsp::commands::lsp_read_target,
            lsp::commands::lsp_completion,
            lsp::commands::lsp_completion_resolve,
            lsp::commands::lsp_manifest_changed,
            lsp::commands::lsp_check_files,
            lsp::commands::lsp_ack,
            lsp::commands::lsp_status,
            lsp::commands::lsp_logs,
            lsp::commands::lsp_restart,
            lsp::commands::lsp_close_solution,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) { commands::perf::shutdown(app); commands::profiling::shutdown(app); process_supervisor::shutdown(); lsp::confine::clean_up(); }
        });
    process_supervisor::shutdown();
}
