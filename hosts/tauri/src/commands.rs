use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use chrono::Local;
use excal_core::{CoreError, FileDoc};
use tauri::{AppHandle, CloseRequestApi, Emitter, Manager, State, Window};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::paths::{next_scratch_path, resolve_scratch_dir};
use crate::state::{AppState, CloseRequestAction};

const CLOSE_TIMEOUT: Duration = Duration::from_secs(10);

#[tauri::command]
pub fn initial_path(state: State<'_, AppState>) -> Option<String> {
    state
        .initial_path
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn open(path: String, state: State<'_, AppState>) -> Result<FileDoc, CoreError> {
    state.debug_log(&format!("open path={path}"));
    let target = PathBuf::from(path);
    let doc = tauri::async_runtime::spawn_blocking(move || excal_core::open(&target))
        .await
        .map_err(|err| CoreError::Io(std::io::Error::other(err.to_string())))??;
    state.debug_log(&format!(
        "open done path={} hash={}",
        doc.path.display(),
        &doc.hash[..8.min(doc.hash.len())]
    ));
    Ok(doc)
}

#[tauri::command]
pub async fn save(
    path: String,
    contents: String,
    expected_hash: Option<String>,
    state: State<'_, AppState>,
) -> Result<FileDoc, CoreError> {
    state.debug_log(&format!("save path={path}"));
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        excal_core::save(&target, &contents, expected_hash.as_deref())
    })
    .await
    .map_err(|err| CoreError::Io(std::io::Error::other(err.to_string())))?
}

#[tauri::command]
pub fn watch(
    path: String,
    known_hash: Option<String>,
    window: Window,
    state: State<'_, AppState>,
) -> Result<(), CoreError> {
    state.debug_log(&format!("watch path={path}"));
    let target = PathBuf::from(&path);
    let emit_window = window.clone();
    let debug = state.debug;
    let started_at = state.started_at;

    let new_watcher = excal_core::watch(&target, known_hash.as_deref(), move |doc| {
        if debug {
            let short_hash = &doc.hash[..8.min(doc.hash.len())];
            eprintln!(
                "[excal-debug] +{}ms excal://changed path={} hash={short_hash}",
                started_at.elapsed().as_millis(),
                doc.path.display()
            );
        }
        if let Err(err) = emit_window.emit("excal://changed", &doc) {
            eprintln!("failed to emit excal://changed: {err}");
        }
    })?;

    let old_watcher = match state.watcher.lock() {
        Ok(mut guard) => guard.replace(new_watcher),
        Err(poisoned) => poisoned.into_inner().replace(new_watcher),
    };
    drop(old_watcher);
    Ok(())
}

#[tauri::command]
pub fn unwatch(state: State<'_, AppState>) {
    state.debug_log("unwatch");
    state.drop_watcher();
}

#[tauri::command]
pub async fn pick_open_path(app: AppHandle) -> Result<Option<String>, CoreError> {
    let (tx, rx) = mpsc::sync_channel(1);
    app.dialog()
        .file()
        .add_filter("Excalidraw", &["excalidraw"])
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| CoreError::Io(std::io::Error::other(err.to_string())))?;
    Ok(picked.and_then(file_path_to_string))
}

#[tauri::command]
pub async fn pick_save_path(
    app: AppHandle,
    suggested: String,
) -> Result<Option<String>, CoreError> {
    let (tx, rx) = mpsc::sync_channel(1);
    app.dialog()
        .file()
        .set_file_name(&suggested)
        .add_filter("Excalidraw", &["excalidraw"])
        .save_file(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|err| CoreError::Io(std::io::Error::other(err.to_string())))?;
    Ok(picked.and_then(file_path_to_string))
}

#[tauri::command]
pub fn set_title(title: String, window: Window) -> Result<(), CoreError> {
    window
        .set_title(&title)
        .map_err(|err| CoreError::Io(std::io::Error::other(err.to_string())))
}

#[tauri::command]
pub fn open_window(path: Option<String>, state: State<'_, AppState>) -> Result<(), CoreError> {
    let exe = std::env::current_exe().map_err(CoreError::Io)?;
    state.debug_log(&format!("open_window exe={} path={path:?}", exe.display()));

    let mut cmd = Command::new(exe);
    if let Some(target) = path {
        cmd.arg("--").arg(target);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(CoreError::Io)?;
    // Reap the detached child if it exits before this process so no zombie lingers.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub fn scratch_path(state: State<'_, AppState>) -> Result<String, CoreError> {
    let xdg = std::env::var_os("XDG_DATA_HOME");
    let home = std::env::var_os("HOME");
    let scratch_dir = resolve_scratch_dir(xdg.as_deref(), home.as_deref());
    fs::create_dir_all(&scratch_dir).map_err(CoreError::Io)?;

    let timestamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let pid = std::process::id();
    let candidate = {
        let mut allocated = match state.scratch_allocated.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        next_scratch_path(&scratch_dir, &timestamp, pid, &mut allocated)
    };
    Ok(candidate.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn close_ready(window: Window, state: State<'_, AppState>) {
    state.debug_log("close_ready invoked by JS");
    if state.on_close_ready() {
        destroy_window(&window, &state, "js-ready");
    }
}

#[tauri::command]
pub fn close_veto(state: State<'_, AppState>) {
    state.debug_log("close_veto invoked by JS");
    state.on_close_veto();
}

#[tauri::command]
pub fn close_force(window: Window, state: State<'_, AppState>) {
    state.debug_log("close_force invoked by JS");
    if state.on_close_force() {
        destroy_window(&window, &state, "js-force");
    }
}

#[tauri::command]
pub fn debug_mark(label: String, state: State<'_, AppState>) {
    state.debug_log(&format!("js:{label}"));
}

pub fn handle_close_requested(window: &Window, api: &CloseRequestApi) {
    let state = window.state::<AppState>();
    let (action, cancel_rx) = state.on_close_requested();

    match action {
        CloseRequestAction::AllowClose => {}
        CloseRequestAction::IgnoreDuplicate => {
            api.prevent_close();
            state.debug_log("close-requested ignored (already waiting)");
        }
        CloseRequestAction::PromptJs { generation } => {
            api.prevent_close();
            state.debug_log("close-requested -> emitting excal://close-requested");
            if let Err(err) = window.emit("excal://close-requested", ()) {
                eprintln!("failed to emit excal://close-requested: {err}");
                if state.on_close_force() {
                    destroy_window(window, &state, "emit-failed");
                }
                return;
            }
            if let Some(rx) = cancel_rx {
                spawn_close_timer(window.clone(), rx, generation);
            }
        }
    }
}

fn spawn_close_timer(window: Window, cancel_rx: mpsc::Receiver<()>, generation: u64) {
    std::thread::spawn(move || {
        if matches!(
            cancel_rx.recv_timeout(CLOSE_TIMEOUT),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            let state = window.state::<AppState>();
            if state.on_close_timeout(generation) {
                destroy_window(&window, &state, "timeout");
            }
        }
    });
}

fn destroy_window(window: &Window, state: &AppState, reason: &str) {
    state.debug_log(&format!("closing window ({reason})"));
    state.drop_watcher();
    if let Err(err) = window.destroy() {
        eprintln!("failed to destroy window: {err}");
    }
}

fn file_path_to_string(path: FilePath) -> Option<String> {
    path.into_path()
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}
