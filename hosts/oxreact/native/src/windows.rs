//! Window lifecycle on Oxreact: open or focus a document window, forwarded
//! launches, the startup claim of the primary window, and the close
//! handshake with the page.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use oxreact_native::{Activation, ActivationSource, App, CloseRequest, OpenTarget, WindowOptions};
use serde::Serialize;

use crate::close::{CloseRequestAction, CloseTracker};
use crate::paths::{absolute, doc_key, doc_label, window_url};
use crate::registry::{Registry, WindowKey};

pub type Windows = Registry<App>;

/// Event the page hears when the user asks to close its window.
pub const CLOSE_REQUESTED: &str = "excal:close-requested";
/// How long a window waits for the page to answer before it closes anyway.
pub const CLOSE_GRACE: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedWindow {
    pub label: String,
    /// true when the document was already open and that window was focused.
    pub focused: bool,
}

pub fn key_of(app: &App) -> WindowKey {
    let window = app.window();
    WindowKey {
        id: window.id(),
        label: window.label(),
    }
}

/// A window is live while Oxreact still maps its label to the same id.
pub fn is_live(app: &App, key: &WindowKey) -> bool {
    app.window_by_label(&key.label)
        .is_some_and(|window| window.id() == key.id)
}

/// Register the calling window and drop the slots of closed ones.
pub fn touch(app: &App, windows: &Windows) {
    windows.touch(&key_of(app), app.clone());
    drop(windows.prune(|key| is_live(app, key)));
}

fn focus(app: &App, label: &str) -> Option<OpenedWindow> {
    let window = app.window_by_label(label)?;
    window.focus();
    Some(OpenedWindow {
        label: label.to_owned(),
        focused: true,
    })
}

/// Focus the window that holds `path`, or open a new window for it (or an
/// empty one for `None`). Opens from a live window, so this keeps working
/// after the primary window has closed.
pub async fn open_or_focus(
    app: &App,
    windows: &Windows,
    path: Option<&Path>,
) -> Result<OpenedWindow, String> {
    let key = path.map(doc_key);
    let mut _opening = None;
    if let Some(key) = &key {
        if let Some(holder) = windows.holder_of(key, |k| is_live(app, k)) {
            if let Some(opened) = focus(app, &holder.label) {
                return Ok(opened);
            }
        }
        // Another launch of this file is creating its window right now.
        match windows.begin_opening(key) {
            Some(guard) => _opening = Some(guard),
            None => {
                return Ok(OpenedWindow {
                    label: String::new(),
                    focused: true,
                })
            }
        }
    }
    let label = match &key {
        Some(key) => windows.allocate_label(&doc_label(key)),
        None => windows.allocate_label("new"),
    };
    let opener = windows
        .live_handle(app.window().id(), |k| is_live(app, k))
        .unwrap_or_else(|| app.clone());
    let options = WindowOptions {
        url: Some(window_url(path)),
        label: Some(label),
        ..Default::default()
    };
    let window = opener.create_window(options).await?;
    let new_key = WindowKey {
        id: window.id(),
        label: window.label(),
    };
    if let Some(key) = key {
        windows.claim(&new_key, key);
    }
    Ok(OpenedWindow {
        label: new_key.label,
        focused: false,
    })
}

/// File operands of a launch, absolute, in order.
pub fn file_targets(launch: &Activation) -> Vec<PathBuf> {
    let cwd = launch.cwd.clone().unwrap_or_else(|| PathBuf::from("/"));
    launch
        .targets
        .iter()
        .filter_map(|target| match target {
            OpenTarget::File(path) => Some(absolute(path, &cwd)),
            OpenTarget::Url(_) => None,
        })
        .collect()
}

/// Decide which windows to open or focus for a runtime activation.
///
/// `Initial` is handled by `on_setup` (the primary window loads the first file
/// itself). Oxreact delivers a second CLI launch with file targets to both
/// `on_open` and `on_second_launch` with the same `id`, so we dedupe on `id`.
/// A `SecondLaunch` with no file targets opens an empty window; a `Desktop`
/// activation with no file targets opens nothing.
pub fn plan_activation<H>(windows: &Registry<H>, launch: &Activation) -> Vec<Option<PathBuf>> {
    if launch.source == ActivationSource::Initial {
        return Vec::new();
    }
    if !windows.claim_activation(launch.id) {
        return Vec::new();
    }
    let files = file_targets(launch);
    if files.is_empty() {
        if launch.source == ActivationSource::SecondLaunch {
            return vec![None];
        }
        return Vec::new();
    }
    files.into_iter().map(Some).collect()
}

/// Shared handler for `Module::on_open` (Finder / Launch Services desktop
/// opens on macOS, plus launches carrying file targets) and
/// `Module::on_second_launch` (forwarded CLI launches). Runs on the event loop,
/// so window creation is spawned.
pub fn handle_activation(app: &App, launch: &Activation) {
    let Some(windows) = app.state::<Windows>() else {
        return;
    };
    let paths = plan_activation(&windows, launch);
    if paths.is_empty() {
        return;
    }
    let app = app.clone();
    oxreact_native::runtime().spawn(async move {
        for path in paths {
            if let Err(error) = open_or_focus(&app, &windows, path.as_deref()).await {
                eprintln!("excal: activation could not open a window: {error}");
            }
        }
    });
}

/// Finder / Launch Services open (macOS) or launch with matching file targets.
pub fn on_open(app: &App, launch: &Activation) {
    handle_activation(app, launch);
}

/// `excal -- b.excalidraw` while excal runs: open (or focus) one window per
/// file, or an empty window when there is none.
pub fn on_second_launch(app: &App, launch: &Activation) {
    handle_activation(app, launch);
}

/// At startup the primary window shows the first file operand: claim it, so
/// a second launch of that file focuses it. Extra operands get windows.
pub fn on_setup(app: &App) {
    let app = app.clone();
    oxreact_native::runtime().spawn(async move {
        let Some(windows) = app.state::<Windows>() else {
            return;
        };
        windows.touch(&key_of(&app), app.clone());
        let launch = match app.activation().initial().await {
            Ok(Some(launch)) => launch,
            Ok(None) => return,
            Err(error) => return eprintln!("excal: no initial launch: {error:?}"),
        };
        let mut files = file_targets(&launch).into_iter();
        if let Some(first) = files.next() {
            windows.claim(&key_of(&app), doc_key(&first));
        }
        for extra in files {
            if let Err(error) = open_or_focus(&app, &windows, Some(&extra)).await {
                eprintln!("excal: could not open {}: {error}", extra.display());
            }
        }
    });
}

/// The user closed a window. Keep it open, ask its page to flush, and close
/// it after `CLOSE_GRACE` if the page does not answer (`close_ready` or
/// `close_veto`). Only this window is touched.
pub fn on_close_requested(app: &App) -> CloseRequest {
    let Some(closes) = app.state::<CloseTracker>() else {
        close_now(app);
        return CloseRequest::Prevent;
    };
    let window = app.window();
    let id = window.id();
    let (action, cancel_rx) = closes.on_close_requested(id);

    match action {
        CloseRequestAction::AllowClose => CloseRequest::Allow,
        CloseRequestAction::IgnoreDuplicate => CloseRequest::Prevent,
        CloseRequestAction::PromptJs { generation } => {
            if let Err(error) = window.emit(CLOSE_REQUESTED, ()) {
                eprintln!("excal: close-requested emit failed: {error}");
                if closes.on_force(id) {
                    close_now(app);
                }
                return CloseRequest::Prevent;
            }
            if let Some(rx) = cancel_rx {
                spawn_close_timer(app.clone(), closes.inner(), id, generation, rx);
            }
            CloseRequest::Prevent
        }
    }
}

fn spawn_close_timer(
    app: App,
    closes: std::sync::Arc<CloseTracker>,
    id: oxreact_native::AppWindowId,
    generation: u64,
    cancel_rx: mpsc::Receiver<()>,
) {
    std::thread::spawn(move || {
        if matches!(
            cancel_rx.recv_timeout(CLOSE_GRACE),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) && closes.on_timeout(id, generation)
        {
            close_now(&app);
        }
    });
}

/// Page confirmed it is ready to close after a close request.
pub fn on_close_ready(app: &App) {
    let Some(closes) = app.state::<CloseTracker>() else {
        close_now(app);
        return;
    };
    if closes.on_ready(app.window().id()) {
        close_now(app);
    }
}

/// Page vetoed the pending close request: cancel the timer and stay open.
pub fn on_close_veto(app: &App) {
    if let Some(closes) = app.state::<CloseTracker>() {
        closes.on_veto(app.window().id());
    }
}

/// Page asked to close immediately without prompting (e.g. "Discard and close").
pub fn on_close_force(app: &App) {
    let Some(closes) = app.state::<CloseTracker>() else {
        close_now(app);
        return;
    };
    if closes.on_force(app.window().id()) {
        close_now(app);
    }
}

/// Drop this window's watcher and close it, bypassing the close hook.
pub fn close_now(app: &App) {
    let window = app.window();
    if let Some(windows) = app.state::<Windows>() {
        drop(windows.release(window.id()));
    }
    window.close();
}
