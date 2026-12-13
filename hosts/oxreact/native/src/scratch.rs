//! Scratch files for untitled drawings:
//! `$XDG_DATA_HOME/excal/scratch/untitled-YYYYMMDD-HHMMSS.excalidraw`.
//! The directory is created, the file is not.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use excal_core::CoreError;

/// `$XDG_DATA_HOME/excal/scratch` when `XDG_DATA_HOME` is absolute (the XDG
/// spec says to ignore a relative one), else `$HOME/.local/share/excal/scratch`,
/// else the temp dir.
pub fn scratch_dir(xdg_data_home: Option<&OsStr>, home: Option<&OsStr>) -> PathBuf {
    if let Some(xdg) = xdg_data_home.filter(|value| !value.is_empty()) {
        let candidate = Path::new(xdg);
        if candidate.is_absolute() {
            return candidate.join("excal").join("scratch");
        }
    }
    if let Some(home) = home.filter(|value| !value.is_empty()) {
        return Path::new(home).join(".local/share/excal/scratch");
    }
    std::env::temp_dir().join("excal").join("scratch")
}

/// The first unused `untitled-<timestamp>[-N].excalidraw` in `dir`. A path
/// is used when it exists on disk or this process already handed it out
/// (two windows asking in the same second).
pub fn next_path(dir: &Path, timestamp: &str, allocated: &mut HashSet<PathBuf>) -> PathBuf {
    let mut suffix: u32 = 1;
    loop {
        let name = if suffix == 1 {
            format!("untitled-{timestamp}.excalidraw")
        } else {
            format!("untitled-{timestamp}-{suffix}.excalidraw")
        };
        let candidate = dir.join(name);
        if !candidate.exists() && !allocated.contains(&candidate) {
            allocated.insert(candidate.clone());
            return candidate;
        }
        suffix += 1;
    }
}

/// Paths handed out by this process, shared by every window.
#[derive(Default)]
pub struct Scratch {
    allocated: Mutex<HashSet<PathBuf>>,
}

impl Scratch {
    /// Create `dir` if needed and return a fresh path in it.
    pub fn allocate(&self, dir: &Path, timestamp: &str) -> Result<PathBuf, CoreError> {
        fs::create_dir_all(dir)?;
        let mut allocated = self
            .allocated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Ok(next_path(dir, timestamp, &mut allocated))
    }

    /// `allocate` in the real data dir with the local time.
    pub fn allocate_now(&self) -> Result<PathBuf, CoreError> {
        let dir = scratch_dir(
            std::env::var_os("XDG_DATA_HOME").as_deref(),
            std::env::var_os("HOME").as_deref(),
        );
        let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        self.allocate(&dir, &timestamp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn scratch_dir_prefers_absolute_xdg_data_home() {
        assert_eq!(
            scratch_dir(Some(OsStr::new("/data")), Some(OsStr::new("/home/u"))),
            PathBuf::from("/data/excal/scratch")
        );
    }

    #[test]
    fn scratch_dir_ignores_relative_or_empty_xdg_and_uses_home() {
        let expected = PathBuf::from("/home/u/.local/share/excal/scratch");
        assert_eq!(scratch_dir(Some(OsStr::new("rel")), Some(OsStr::new("/home/u"))), expected);
        assert_eq!(scratch_dir(Some(OsStr::new("")), Some(OsStr::new("/home/u"))), expected);
        assert_eq!(scratch_dir(None, Some(OsStr::new("/home/u"))), expected);
    }

    #[test]
    fn allocate_creates_the_dir_but_not_the_file() {
        let root = tempdir().expect("tempdir");
        let dir = root.path().join("excal/scratch");
        let path = Scratch::default()
            .allocate(&dir, "20261213-160000")
            .expect("allocate");
        assert!(dir.is_dir());
        assert!(!path.exists());
        assert_eq!(path, dir.join("untitled-20261213-160000.excalidraw"));
    }

    #[test]
    fn allocate_adds_a_suffix_on_disk_and_in_process_collisions() {
        let root = tempdir().expect("tempdir");
        let dir = root.path();
        fs::write(dir.join("untitled-20261213-160000.excalidraw"), "{}").expect("write");
        let scratch = Scratch::default();
        let first = scratch.allocate(dir, "20261213-160000").expect("first");
        let second = scratch.allocate(dir, "20261213-160000").expect("second");
        assert_eq!(first, dir.join("untitled-20261213-160000-2.excalidraw"));
        assert_eq!(second, dir.join("untitled-20261213-160000-3.excalidraw"));
    }

    #[test]
    fn allocate_reports_an_unwritable_dir_as_io() {
        let root = tempdir().expect("tempdir");
        let blocker = root.path().join("file");
        fs::write(&blocker, "x").expect("write");
        let error = Scratch::default()
            .allocate(&blocker.join("scratch"), "20261213-160000")
            .expect_err("a file blocks the dir");
        assert!(matches!(error, CoreError::Io(_)));
    }
}
