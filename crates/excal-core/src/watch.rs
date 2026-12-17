use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use notify::event::{AccessKind, AccessMode};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher as NotifyWatcher};

use crate::{open, CoreError, FileDoc};

const DEBOUNCE: Duration = Duration::from_millis(150);

struct WatchPlan {
    dirs: Vec<PathBuf>,
    targets: Vec<PathBuf>,
}

enum WatchMsg {
    Changed,
    Stop,
}

enum Pending {
    None,
    Waiting {
        deadline: Instant,
        allow_retry: bool,
    },
}

pub struct Watcher {
    watcher: Option<RecommendedWatcher>,
    stop_tx: Sender<WatchMsg>,
    worker: Option<JoinHandle<()>>,
}

impl Drop for Watcher {
    fn drop(&mut self) {
        drop(self.watcher.take());
        let _ = self.stop_tx.send(WatchMsg::Stop);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

pub fn watch(
    path: &Path,
    known_hash: Option<&str>,
    on_change: impl Fn(FileDoc) + Send + 'static,
) -> Result<Watcher, CoreError> {
    let plan = build_watch_plan(path)?;
    let (tx, rx) = mpsc::channel::<WatchMsg>();
    let event_tx = tx.clone();
    let targets = plan.targets;

    let mut notify_watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
        if let Ok(event) = res {
            if is_relevant_event(&event, &targets) {
                let _ = event_tx.send(WatchMsg::Changed);
            }
        }
    })
    .map_err(|err| map_notify_error(path, err))?;

    for dir in &plan.dirs {
        notify_watcher
            .watch(dir, RecursiveMode::NonRecursive)
            .map_err(|err| map_notify_error(dir, err))?;
    }

    let check_immediately = known_hash.is_some();
    let initial_hash = match known_hash {
        Some(hash) => Some(hash.to_owned()),
        None => open(path).ok().map(|doc| doc.hash),
    };
    let watch_path = path.to_path_buf();

    let handle = thread::Builder::new()
        .name("excal-core-watch".into())
        .spawn(move || {
            run_debounce_loop(rx, watch_path, initial_hash, check_immediately, on_change)
        })?;

    Ok(Watcher {
        watcher: Some(notify_watcher),
        stop_tx: tx,
        worker: Some(handle),
    })
}

fn build_watch_plan(path: &Path) -> Result<WatchPlan, CoreError> {
    let (link_parent, link_name) = resolve_watch_target(path)?;
    let canonical_parent =
        fs::canonicalize(&link_parent).map_err(|err| map_path_io_error(&link_parent, err))?;

    let mut dirs = vec![canonical_parent.clone()];
    let mut targets = vec![canonical_parent.join(link_name)];

    if fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink()) {
        if let Ok(real_path) = fs::canonicalize(path) {
            if let Ok((real_parent, real_name)) = resolve_watch_target(&real_path) {
                let real_target = real_parent.join(real_name);
                if !targets.contains(&real_target) {
                    targets.push(real_target);
                }
                if !dirs.contains(&real_parent) {
                    dirs.push(real_parent);
                }
            }
        }
    }

    Ok(WatchPlan { dirs, targets })
}

fn resolve_watch_target(path: &Path) -> Result<(PathBuf, OsString), CoreError> {
    let target_name = path
        .file_name()
        .ok_or_else(|| CoreError::Invalid("path has no file name".into()))?
        .to_os_string();

    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        Some(_) => PathBuf::from("."),
        None => return Err(CoreError::Invalid("path has no parent directory".into())),
    };

    Ok((parent, target_name))
}

fn is_relevant_event(event: &Event, targets: &[PathBuf]) -> bool {
    if event.need_rescan() {
        return true;
    }

    let kind_matches = match event.kind {
        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Any | EventKind::Other => true,
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => true,
        EventKind::Access(_) | EventKind::Remove(_) => false,
    };

    if !kind_matches {
        return false;
    }

    if event.paths.is_empty() {
        return true;
    }

    event
        .paths
        .iter()
        .any(|p| targets.iter().any(|target| same_path(p, target)))
}

/// Windows file names are case-insensitive: the user may open `Plan.excalidraw`
/// while the directory entry, and so ReadDirectoryChangesW, says
/// `plan.excalidraw`, and a tool's atomic rename may change the case.
#[cfg(windows)]
fn same_path(event_path: &Path, target: &Path) -> bool {
    event_path == target
        || event_path.to_string_lossy().to_lowercase() == target.to_string_lossy().to_lowercase()
}

#[cfg(not(windows))]
fn same_path(event_path: &Path, target: &Path) -> bool {
    event_path == target
}

fn run_debounce_loop(
    rx: Receiver<WatchMsg>,
    path: PathBuf,
    mut last_hash: Option<String>,
    check_immediately: bool,
    on_change: impl Fn(FileDoc),
) {
    let mut pending = if check_immediately {
        handle_settled(&path, &mut last_hash, &on_change, true)
    } else {
        Pending::None
    };

    loop {
        match pending {
            Pending::None => match rx.recv() {
                Ok(WatchMsg::Changed) => {
                    pending = Pending::Waiting {
                        deadline: Instant::now() + DEBOUNCE,
                        allow_retry: true,
                    };
                }
                Ok(WatchMsg::Stop) | Err(_) => break,
            },
            Pending::Waiting {
                deadline,
                allow_retry,
            } => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(remaining) {
                    Ok(WatchMsg::Changed) => {
                        pending = Pending::Waiting {
                            deadline: Instant::now() + DEBOUNCE,
                            allow_retry: true,
                        };
                    }
                    Ok(WatchMsg::Stop) | Err(RecvTimeoutError::Disconnected) => break,
                    Err(RecvTimeoutError::Timeout) => {
                        pending = handle_settled(&path, &mut last_hash, &on_change, allow_retry);
                    }
                }
            }
        }
    }
}

fn handle_settled(
    path: &Path,
    last_hash: &mut Option<String>,
    on_change: &impl Fn(FileDoc),
    allow_retry: bool,
) -> Pending {
    match open(path) {
        Ok(doc) => {
            if last_hash.as_deref() != Some(doc.hash.as_str()) {
                *last_hash = Some(doc.hash.clone());
                on_change(doc);
            }
            Pending::None
        }
        Err(CoreError::NotFound(_)) => Pending::None,
        Err(CoreError::Invalid(_) | CoreError::Io(_) | CoreError::Conflict { .. }) => {
            if allow_retry {
                Pending::Waiting {
                    deadline: Instant::now() + DEBOUNCE,
                    allow_retry: false,
                }
            } else {
                Pending::None
            }
        }
    }
}

fn map_path_io_error(path: &Path, err: std::io::Error) -> CoreError {
    if err.kind() == ErrorKind::NotFound {
        CoreError::NotFound(path.to_path_buf())
    } else {
        CoreError::Io(err)
    }
}

fn map_notify_error(path: &Path, err: notify::Error) -> CoreError {
    match err.kind {
        notify::ErrorKind::PathNotFound => CoreError::NotFound(path.to_path_buf()),
        notify::ErrorKind::Io(io_err) => map_path_io_error(path, io_err),
        _ => CoreError::Io(std::io::Error::other(err)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{DataChange, Flag, ModifyKind};

    #[test]
    fn relevant_event_accepts_rescan_and_empty_path_events() {
        let targets = vec![PathBuf::from("/tmp/dir/target.excalidraw")];

        let rescan_other = Event::new(EventKind::Other).set_flag(Flag::Rescan);
        assert!(rescan_other.need_rescan());
        assert!(
            is_relevant_event(&rescan_other, &targets),
            "EventKind::Other with Flag::Rescan must trigger a check"
        );

        let rescan_unrelated_path = Event::new(EventKind::Other)
            .set_flag(Flag::Rescan)
            .add_path(PathBuf::from("/tmp/dir/other.excalidraw"));
        assert!(
            is_relevant_event(&rescan_unrelated_path, &targets),
            "rescan event with unrelated path must still trigger a check"
        );

        let no_paths_any = Event::new(EventKind::Any);
        assert!(
            is_relevant_event(&no_paths_any, &targets),
            "event with no paths must trigger a check"
        );

        let no_paths_modify = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)));
        assert!(
            is_relevant_event(&no_paths_modify, &targets),
            "modify event with no paths must trigger a check"
        );

        let unrelated_modify = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)))
            .add_path(PathBuf::from("/tmp/dir/other.excalidraw"));
        assert!(!is_relevant_event(&unrelated_modify, &targets));

        let target_read = Event::new(EventKind::Access(AccessKind::Read))
            .add_path(PathBuf::from("/tmp/dir/target.excalidraw"));
        assert!(!is_relevant_event(&target_read, &targets));

        let target_modify = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)))
            .add_path(PathBuf::from("/tmp/dir/target.excalidraw"));
        assert!(is_relevant_event(&target_modify, &targets));
    }

    #[test]
    fn relevant_event_matches_file_names_case_insensitively_only_on_windows() {
        let targets = vec![PathBuf::from(r"C:\Docs\Plan.excalidraw")];
        let other_case = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)))
            .add_path(PathBuf::from(r"C:\docs\plan.EXCALIDRAW"));
        assert_eq!(is_relevant_event(&other_case, &targets), cfg!(windows));
    }
}
