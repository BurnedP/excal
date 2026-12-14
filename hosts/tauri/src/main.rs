#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_id;
mod commands;
mod paths;
mod state;
#[cfg(target_os = "linux")]
mod webkit_env;

use std::time::Instant;

use tauri::WindowEvent;

use crate::paths::parse_initial_path;
use crate::state::AppState;

fn is_debug_enabled() -> bool {
    std::env::var_os("EXCAL_DEBUG").is_some_and(|val| !val.is_empty() && val != "0")
}

fn main() {
    let started_at = Instant::now();

    // WebKitGTK's DMA-BUF renderer often produces a blank window on NVIDIA
    // proprietary drivers under Wayland. Disable it there unless the caller
    // explicitly chose a value; keep it elsewhere (much faster on Intel).
    #[cfg(target_os = "linux")]
    if webkit_env::should_disable_dmabuf(
        std::env::var_os(webkit_env::DMABUF_VAR).is_some(),
        webkit_env::nvidia_driver_loaded(std::path::Path::new("/")),
    ) {
        std::env::set_var(webkit_env::DMABUF_VAR, "1");
    }

    let debug = is_debug_enabled();
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let initial = parse_initial_path(std::env::args_os(), &cwd);
    let app_state = AppState::new(initial, started_at, debug);
    app_state.debug_log(&format!(
        "startup pid={} initial_path={:?}",
        std::process::id(),
        app_state.initial_path
    ));

    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    app_id::set_gtk_program_name(&context.config().identifier);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            commands::initial_path,
            commands::open,
            commands::save,
            commands::watch,
            commands::unwatch,
            commands::pick_open_path,
            commands::pick_save_path,
            commands::set_title,
            commands::open_window,
            commands::scratch_path,
            commands::close_ready,
            commands::close_veto,
            commands::close_force,
            commands::debug_mark,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                commands::handle_close_requested(window, api);
            }
        })
        .run(context)
        .expect("error while running excal tauri host");
}
