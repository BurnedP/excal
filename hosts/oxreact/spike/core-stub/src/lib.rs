//! Spike-only stand-in for `crates/excal-core`.
//!
//! It has the public shape AGENTS.md defines (open, save, hash, watch) so the
//! native module in `../native` links against the same API the real host will
//! use. The logic is the minimum that proves the plumbing: it is not the real
//! atomic-save or debounce implementation, which lives in `crates/excal-core`.

use std::{
    fmt, fs,
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
    time::{Duration, UNIX_EPOCH},
};

use notify::{RecursiveMode, Watcher as _};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDoc {
    pub path: PathBuf,
    pub contents: String,
    pub hash: String,
    pub mtime_ms: u64,
}

#[derive(Debug)]
pub enum CoreError {
    NotFound(PathBuf),
    Invalid(String),
    Conflict { disk: FileDoc },
    Io(std::io::Error),
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(path) => write!(f, "not found: {}", path.display()),
            Self::Invalid(message) => write!(f, "invalid: {message}"),
            Self::Conflict { .. } => f.write_str("file changed on disk"),
            Self::Io(error) => write!(f, "io: {error}"),
        }
    }
}

/// Serialized as `{ kind, message, disk? }`, the shape the JS host expects.
impl Serialize for CoreError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let kind = match self {
            Self::NotFound(_) => "NotFound",
            Self::Invalid(_) => "Invalid",
            Self::Conflict { .. } => "Conflict",
            Self::Io(_) => "Io",
        };
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("kind", kind)?;
        map.serialize_entry("message", &self.to_string())?;
        if let Self::Conflict { disk } = self {
            map.serialize_entry("disk", disk)?;
        }
        map.end()
    }
}

fn io_error(path: &Path, error: std::io::Error) -> CoreError {
    if error.kind() == std::io::ErrorKind::NotFound {
        CoreError::NotFound(path.to_owned())
    } else {
        CoreError::Io(error)
    }
}

pub fn hash(contents: &str) -> String {
    Sha256::digest(contents.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn validate(contents: &str) -> Result<(), CoreError> {
    let value: serde_json::Value =
        serde_json::from_str(contents).map_err(|error| CoreError::Invalid(error.to_string()))?;
    match value.get("type").and_then(|kind| kind.as_str()) {
        Some("excalidraw") => Ok(()),
        _ => Err(CoreError::Invalid("type is not \"excalidraw\"".into())),
    }
}

pub fn open(path: &Path) -> Result<FileDoc, CoreError> {
    let contents = fs::read_to_string(path).map_err(|error| io_error(path, error))?;
    validate(&contents)?;
    let mtime_ms = fs::metadata(path)
        .and_then(|meta| meta.modified())
        .map(|time| time.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64)
        .map_err(|error| io_error(path, error))?;
    Ok(FileDoc {
        path: path.to_owned(),
        hash: hash(&contents),
        contents,
        mtime_ms,
    })
}

/// Spike version: temp file in the same directory, then rename. The real
/// crate adds fsync of file and directory and keeps permissions.
pub fn save(path: &Path, contents: &str, expected_hash: Option<&str>) -> Result<FileDoc, CoreError> {
    validate(contents)?;
    if let Some(expected) = expected_hash {
        match open(path) {
            Ok(disk) if disk.hash != expected => return Err(CoreError::Conflict { disk }),
            Ok(_) | Err(CoreError::NotFound(_)) => {}
            Err(error) => return Err(error),
        }
    }
    let dir = path.parent().unwrap_or(Path::new("."));
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let temp = dir.join(format!(".{name}.excal-tmp"));
    if let Err(error) = fs::write(&temp, contents).and_then(|()| fs::rename(&temp, path)) {
        let _ = fs::remove_file(&temp);
        return Err(io_error(path, error));
    }
    open(path)
}

pub struct Watcher {
    _inner: notify::RecommendedWatcher,
}

/// Watches the parent directory and filters by file name, so an atomic
/// rename by another program does not leave the watcher deaf.
pub fn watch(path: &Path, on_change: impl Fn(FileDoc) + Send + 'static) -> Result<Watcher, CoreError> {
    let target = path.to_owned();
    let dir = target.parent().unwrap_or(Path::new(".")).to_owned();
    let (tx, rx) = mpsc::channel::<()>();
    let file_name = target.file_name().map(|n| n.to_owned());
    let mut inner = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if event.paths.iter().any(|p| p.file_name() == file_name.as_deref()) {
            let _ = tx.send(());
        }
    })
    .map_err(|error| CoreError::Io(std::io::Error::other(error.to_string())))?;
    inner
        .watch(&dir, RecursiveMode::NonRecursive)
        .map_err(|error| CoreError::Io(std::io::Error::other(error.to_string())))?;
    let mut last = open(&target).ok().map(|doc| doc.hash);
    thread::spawn(move || {
        while rx.recv().is_ok() {
            thread::sleep(Duration::from_millis(150));
            while rx.try_recv().is_ok() {}
            if let Ok(doc) = open(&target) {
                if last.as_deref() != Some(doc.hash.as_str()) {
                    last = Some(doc.hash.clone());
                    on_change(doc);
                }
            }
        }
    });
    Ok(Watcher { _inner: inner })
}
