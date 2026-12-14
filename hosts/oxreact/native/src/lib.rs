//! Native module `excal` for the Oxreact host.
//!
//! The page calls these commands through
//! `globalThis[Symbol.for("oxreact.native")].invoke("excal", name, args)`
//! (app/src/host/oxreact.ts). Argument keys arrive in camelCase. A command
//! runs with the `App` of the window that called it, so `app.window()` is
//! always the caller: watch events and the close handshake stay per window.
//! File IO is excal-core; nothing here reads or writes a drawing itself.

pub mod close;
pub mod paths;
pub mod registry;
pub mod scratch;
pub mod windows;

use std::path::PathBuf;

use excal_core::{CoreError, FileDoc};
use oxreact_native::{export, handlers, App, DialogRequest, Module, State};
use serde::Serialize;

use crate::close::CloseTracker;
use crate::paths::doc_key;
use crate::registry::LiveWatch;
use crate::scratch::Scratch;
use crate::windows::{
    key_of, on_close_force, on_close_ready, on_close_veto, open_or_focus, touch, OpenedWindow,
    Windows,
};

/// Event a window hears when the file it watches changes on disk.
pub const FILE_CHANGED: &str = "excal:file-changed";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileChanged {
    watch_id: String,
    doc: FileDoc,
}

fn filters() -> Vec<(String, Vec<String>)> {
    vec![("Excalidraw".to_owned(), vec!["excalidraw".to_owned()])]
}

/// invoke("excal", "open", { path }) -> FileDoc, rejects { kind, message }
#[export]
fn open(path: String) -> Result<FileDoc, CoreError> {
    excal_core::open(&PathBuf::from(path))
}

/// invoke("excal", "save", { path, contents, expectedHash }) -> FileDoc,
/// rejects { kind: "Conflict", message, disk } when the disk moved on.
#[export]
fn save(
    path: String,
    contents: String,
    expected_hash: Option<String>,
) -> Result<FileDoc, CoreError> {
    excal_core::save(&PathBuf::from(path), &contents, expected_hash.as_deref())
}

/// invoke("excal", "watch", { path, knownHash }) -> watchId. Replaces the calling
/// window's watcher; only that window hears "excal:file-changed".
#[export]
fn watch(
    app: App,
    windows: State<Windows>,
    path: String,
    known_hash: Option<String>,
) -> Result<String, CoreError> {
    touch(&app, &windows);
    let path = PathBuf::from(path);
    let id = windows.allocate_watch_id();
    let window = app.window();
    let event_id = id.clone();
    let watcher = excal_core::watch(&path, known_hash.as_deref(), move |doc| {
        let payload = FileChanged {
            watch_id: event_id.clone(),
            doc,
        };
        if let Err(error) = window.emit(FILE_CHANGED, payload) {
            eprintln!("excal: file-changed emit failed: {error}");
        }
    })?;
    let live = LiveWatch {
        id: id.clone(),
        path: path.clone(),
        watcher,
    };
    drop(windows.set_watch(&key_of(&app), doc_key(&path), live));
    Ok(id)
}

/// invoke("excal", "unwatch", { watchId }) -> whether it stopped a watcher.
#[export]
fn unwatch(app: App, windows: State<Windows>, watch_id: String) -> bool {
    windows.unwatch(app.window().id(), &watch_id).is_some()
}

/// invoke("excal", "pick_open") -> path | null. Sync: dialogs block.
#[export]
fn pick_open(app: App) -> Option<String> {
    app.dialog(DialogRequest::PickFiles {
        title: Some("Open drawing".into()),
        directory: None,
        filters: filters(),
        multiple: false,
    })
    .and_then(|paths| paths.into_iter().next())
    .map(|path| path.to_string_lossy().into_owned())
}

/// invoke("excal", "pick_save", { suggestedName }) -> path | null
#[export]
fn pick_save(app: App, suggested_name: String) -> Option<String> {
    app.dialog(DialogRequest::SaveFile {
        title: Some("Save drawing".into()),
        directory: None,
        file_name: Some(suggested_name),
        filters: filters(),
    })
    .and_then(|paths| paths.into_iter().next())
    .map(|path| path.to_string_lossy().into_owned())
}

/// invoke("excal", "open_window", { path }) -> { label, focused }. Focuses
/// the window that already holds `path` instead of opening a duplicate.
#[export]
async fn open_window(
    app: App,
    windows: State<Windows>,
    path: Option<String>,
) -> Result<OpenedWindow, String> {
    touch(&app, &windows);
    let path = path.map(PathBuf::from);
    open_or_focus(&app, &windows, path.as_deref()).await
}

/// invoke("excal", "scratch_path") -> a new path in the scratch dir.
#[export]
fn scratch_path(scratch: State<Scratch>) -> Result<String, CoreError> {
    Ok(scratch.allocate_now()?.to_string_lossy().into_owned())
}

/// invoke("excal", "close_ready"): the page flushed after a close request.
#[export]
fn close_ready(app: App) {
    on_close_ready(&app);
}

/// invoke("excal", "close_veto"): the page vetoed the pending close request.
#[export]
fn close_veto(app: App) {
    on_close_veto(&app);
}

/// invoke("excal", "close_force"): close this window now without emitting.
#[export]
fn close_force(app: App) {
    on_close_force(&app);
}

/// invoke("excal", "closeReady"): camelCase alias of `close_ready`.
#[export(rename = "closeReady")]
fn close_ready_camel(app: App) {
    on_close_ready(&app);
}

/// invoke("excal", "closeVeto"): camelCase alias of `close_veto`.
#[export(rename = "closeVeto")]
fn close_veto_camel(app: App) {
    on_close_veto(&app);
}

/// invoke("excal", "closeForce"): camelCase alias of `close_force`.
#[export(rename = "closeForce")]
fn close_force_camel(app: App) {
    on_close_force(&app);
}

/// invoke("excal", "watch_id") -> this window's live watch id, for tests.
#[export]
fn watch_id(app: App, windows: State<Windows>) -> Option<String> {
    windows.watch_id(app.window().id())
}

pub fn modules() -> Vec<Module> {
    vec![Module::new("excal")
        .manage(Windows::default())
        .manage(Scratch::default())
        .manage(CloseTracker::default())
        .setup(windows::on_setup)
        .on_open(windows::on_open)
        .on_second_launch(windows::on_second_launch)
        .on_close_requested(windows::on_close_requested)
        .commands(handlers![
            open,
            save,
            watch,
            unwatch,
            pick_open,
            pick_save,
            open_window,
            scratch_path,
            close_ready,
            close_veto,
            close_force,
            close_ready_camel,
            close_veto_camel,
            close_force_camel,
            watch_id
        ])]
}

#[cfg(test)]
mod activation_tests;
#[cfg(test)]
mod registry_tests;
