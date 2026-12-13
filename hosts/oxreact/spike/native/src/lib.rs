//! Spike native module `excal`: the commands the real Oxreact host needs.
//!
//! JS calls them through `globalThis[Symbol.for("oxreact.native")].invoke("excal", name, args)`.
//! Argument keys arrive in camelCase (`expected_hash` is `expectedHash`).

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};

use excal_core_stub as core;
use oxreact_native::{
    export, handlers, Activation, App, CloseRequest, DialogRequest, Module, OpenTarget, State, WindowOptions,
};
use serde::Serialize;

/// Live watchers by id. Dropping a `core::Watcher` stops it.
#[derive(Default)]
struct Watchers {
    next: AtomicU64,
    live: Mutex<HashMap<String, core::Watcher>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileChanged {
    watch_id: String,
    doc: core::FileDoc,
}

const FILTER: &str = "Excalidraw";

fn filters() -> Vec<(String, Vec<String>)> {
    vec![(FILTER.to_owned(), vec!["excalidraw".to_owned()])]
}

/// JS: invoke("excal", "open", { path }) -> FileDoc | rejects { kind, message }
#[export]
fn open(path: String) -> Result<core::FileDoc, core::CoreError> {
    core::open(&PathBuf::from(path))
}

/// JS: invoke("excal", "save", { path, contents, expectedHash }) -> FileDoc
#[export]
fn save(
    path: String,
    contents: String,
    expected_hash: Option<String>,
) -> Result<core::FileDoc, core::CoreError> {
    core::save(&PathBuf::from(path), &contents, expected_hash.as_deref())
}

/// JS: invoke("excal", "watch", { path }) -> watchId. The calling window hears
/// "excal:file-changed" events with `{ watchId, doc }`; other windows do not.
#[export]
fn watch(app: App, watchers: State<Watchers>, path: String) -> Result<String, core::CoreError> {
    let id = format!("w{}", watchers.next.fetch_add(1, Ordering::SeqCst));
    let window = app.window();
    let event_id = id.clone();
    let watcher = core::watch(&PathBuf::from(path), move |doc| {
        let payload = FileChanged { watch_id: event_id.clone(), doc };
        if let Err(error) = window.emit("excal:file-changed", payload) {
            eprintln!("excal: file-changed emit failed: {error}");
        }
    })?;
    watchers
        .live
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .insert(id.clone(), watcher);
    Ok(id)
}

/// JS: invoke("excal", "unwatch", { watchId }) -> bool
#[export]
fn unwatch(watchers: State<Watchers>, watch_id: String) -> bool {
    watchers
        .live
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .remove(&watch_id)
        .is_some()
}

/// JS: invoke("excal", "pick_open") -> string | null. Sync command: dialogs block.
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

/// JS: invoke("excal", "pick_save", { suggestedName }) -> string | null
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

/// JS: invoke("excal", "set_title", { title }). Rust-side title, to compare
/// with the page API `native.window.setTitle`.
#[export]
fn set_title(app: App, title: String) {
    app.window().set_title(title);
}

/// JS: invoke("excal", "open_window", { path }) -> window label. Opens the
/// app entry with `?path=` in a new top-level window of this process.
#[export]
async fn open_window(app: App, path: Option<String>) -> Result<String, String> {
    let window = app
        .create_window(window_for(path.as_deref()))
        .await?;
    Ok(window.label())
}

/// Secondary windows always carry a query, so the page can tell it is not the
/// primary window (`?w=1` for an empty one).
fn window_for(path: Option<&str>) -> WindowOptions {
    let url = match path {
        Some(path) => format!("/?path={}", encode(path)),
        None => "/?w=1".to_owned(),
    };
    WindowOptions {
        url: Some(url),
        ..Default::default()
    }
}

/// A second `excal-spike -- file` launch is forwarded to this process (single
/// instance). Open one window per file operand. Runs on the event loop, so
/// the async window creation is spawned.
fn on_second_launch(app: &App, launch: &Activation) {
    let files: Vec<String> = launch
        .targets
        .iter()
        .filter_map(|target| match target {
            OpenTarget::File(path) => Some(path.to_string_lossy().into_owned()),
            OpenTarget::Url(_) => None,
        })
        .collect();
    let paths: Vec<Option<String>> = if files.is_empty() {
        vec![None]
    } else {
        files.into_iter().map(Some).collect()
    };
    for path in paths {
        let app = app.clone();
        oxreact_native::runtime().spawn(async move {
            if let Err(error) = app.create_window(window_for(path.as_deref())).await {
                eprintln!("excal: second-launch window failed: {error}");
            }
        });
    }
}

/// The user closed a window. Keep it open, tell its page to flush, and close
/// it anyway after 3 s so a hung page cannot keep it open. The page closes
/// itself sooner with `native.window.close()`, which skips this hook.
fn on_close_requested(app: &App) -> CloseRequest {
    let window = app.window();
    if let Err(error) = window.emit("excal:close-requested", ()) {
        eprintln!("excal: close-requested emit failed: {error}");
    }
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_GRACE);
        window.close();
    });
    CloseRequest::Prevent
}

const CLOSE_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

/// JS: invoke("excal", "argv") -> the process argv, for comparison with
/// `native.activation.getInitial()`.
#[export]
fn argv() -> Vec<String> {
    std::env::args().collect()
}

/// Percent-encode everything outside the unreserved set.
fn encode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

pub fn modules() -> Vec<Module> {
    vec![Module::new("excal")
        .manage(Watchers::default())
        .on_second_launch(on_second_launch)
        .on_close_requested(on_close_requested)
        .commands(handlers![
            open,
            save,
            watch,
            unwatch,
            pick_open,
            pick_save,
            set_title,
            open_window,
            argv
        ])]
}
