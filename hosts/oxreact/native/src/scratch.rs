//! Scratch files for untitled drawings:
//! - Linux: `$XDG_DATA_HOME/excal/scratch/untitled-YYYYMMDD-HHMMSS-<pid>-<4 random hex>.excalidraw`
//!   (else `$HOME/.local/share/excal/scratch/...`)
//! - macOS: `$HOME/Library/Application Support/excal/scratch/untitled-YYYYMMDD-HHMMSS-<pid>-<4 random hex>.excalidraw`
//! - Windows: `%LOCALAPPDATA%\excal\scratch\untitled-YYYYMMDD-HHMMSS-<pid>-<4 random hex>.excalidraw`
//!   (Local, not Roaming: a drawing in progress must not sync between machines)
//!
//! The directory is created, the file is not.

use std::collections::hash_map::RandomState;
use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use excal_core::CoreError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Platform {
    Linux,
    MacOs,
    Windows,
}

impl Platform {
    pub const fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(windows)]
        {
            Self::Windows
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            Self::Linux
        }
    }
}

/// The environment values the scratch directory depends on.
#[derive(Clone, Copy, Debug, Default)]
pub struct DataDirs<'a> {
    pub xdg_data_home: Option<&'a OsStr>,
    pub home: Option<&'a OsStr>,
    pub local_app_data: Option<&'a OsStr>,
}

/// Platform-aware scratch directory:
/// - Linux: `$XDG_DATA_HOME/excal/scratch` when `XDG_DATA_HOME` is absolute
///   (the XDG spec says to ignore a relative one), else
///   `$HOME/.local/share/excal/scratch`, else `<temp>/excal/scratch`.
/// - macOS: `$HOME/Library/Application Support/excal/scratch`, else
///   `<temp>/excal/scratch`.
/// - Windows: `%LOCALAPPDATA%\excal\scratch` when it is absolute, else
///   `<temp>/excal/scratch`.
pub fn scratch_dir_for(platform: Platform, dirs: DataDirs<'_>) -> PathBuf {
    let DataDirs {
        xdg_data_home,
        home,
        local_app_data,
    } = dirs;
    match platform {
        Platform::Windows => {
            if let Some(local) = local_app_data.filter(|value| !value.is_empty()) {
                let candidate = Path::new(local);
                if candidate.is_absolute() {
                    return candidate.join("excal").join("scratch");
                }
            }
            std::env::temp_dir().join("excal").join("scratch")
        }
        Platform::MacOs => {
            if let Some(home) = home.filter(|value| !value.is_empty()) {
                return Path::new(home)
                    .join("Library")
                    .join("Application Support")
                    .join("excal")
                    .join("scratch");
            }
            std::env::temp_dir().join("excal").join("scratch")
        }
        Platform::Linux => {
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
    }
}

/// Scratch directory for the current compilation target.
pub fn scratch_dir(dirs: DataDirs<'_>) -> PathBuf {
    scratch_dir_for(Platform::current(), dirs)
}

fn random_u16() -> u16 {
    #[cfg(unix)]
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        let mut buf = [0u8; 2];
        if std::io::Read::read_exact(&mut file, &mut buf).is_ok() {
            return u16::from_be_bytes(buf);
        }
    }
    RandomState::new().hash_one(Instant::now()) as u16
}

/// The first unused `untitled-<timestamp>-<pid>-<4 random hex>.excalidraw` in `dir`.
/// A path is used when it exists on disk or this process already handed it out
/// (two windows asking in the same second).
pub fn next_path(
    dir: &Path,
    timestamp: &str,
    pid: u32,
    allocated: &mut HashSet<PathBuf>,
) -> PathBuf {
    next_path_with(dir, timestamp, pid, allocated, random_u16)
}

pub fn next_path_with(
    dir: &Path,
    timestamp: &str,
    pid: u32,
    allocated: &mut HashSet<PathBuf>,
    mut next_rand: impl FnMut() -> u16,
) -> PathBuf {
    for attempt in 0u32.. {
        let suffix = if attempt < 64 {
            next_rand()
        } else {
            next_rand().wrapping_add((attempt - 63) as u16)
        };
        let name = format!("untitled-{timestamp}-{pid}-{suffix:04x}.excalidraw");
        let candidate = dir.join(name);
        if !candidate.exists() && !allocated.contains(&candidate) {
            allocated.insert(candidate.clone());
            return candidate;
        }
    }
    unreachable!("scratch path allocation always terminates on an unused candidate")
}

/// Paths handed out by this process, shared by every window.
#[derive(Default)]
pub struct Scratch {
    allocated: Mutex<HashSet<PathBuf>>,
}

impl Scratch {
    /// Create `dir` if needed and return a fresh path in it.
    pub fn allocate(&self, dir: &Path, timestamp: &str, pid: u32) -> Result<PathBuf, CoreError> {
        self.allocate_with(dir, timestamp, pid, random_u16)
    }

    pub fn allocate_with(
        &self,
        dir: &Path,
        timestamp: &str,
        pid: u32,
        next_rand: impl FnMut() -> u16,
    ) -> Result<PathBuf, CoreError> {
        fs::create_dir_all(dir)?;
        let mut allocated = self
            .allocated
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Ok(next_path_with(
            dir,
            timestamp,
            pid,
            &mut allocated,
            next_rand,
        ))
    }

    /// `allocate` in the real data dir with the local time and current pid.
    pub fn allocate_now(&self) -> Result<PathBuf, CoreError> {
        let xdg_data_home = std::env::var_os("XDG_DATA_HOME");
        let home = std::env::var_os("HOME");
        let local_app_data = std::env::var_os("LOCALAPPDATA");
        let dir = scratch_dir(DataDirs {
            xdg_data_home: xdg_data_home.as_deref(),
            home: home.as_deref(),
            local_app_data: local_app_data.as_deref(),
        });
        let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        self.allocate(&dir, &timestamp, std::process::id())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn unix_env<'a>(xdg: Option<&'a str>, home: Option<&'a str>) -> DataDirs<'a> {
        DataDirs {
            xdg_data_home: xdg.map(OsStr::new),
            home: home.map(OsStr::new),
            local_app_data: None,
        }
    }

    // "/data" is not an absolute path on Windows (no drive), so this Linux-only
    // rule is tested where it runs.
    #[cfg(unix)]
    #[test]
    fn scratch_dir_prefers_absolute_xdg_data_home() {
        assert_eq!(
            scratch_dir_for(Platform::Linux, unix_env(Some("/data"), Some("/home/u"))),
            PathBuf::from("/data/excal/scratch")
        );
    }

    #[test]
    fn scratch_dir_ignores_relative_or_empty_xdg_and_uses_home() {
        let expected = PathBuf::from("/home/u/.local/share/excal/scratch");
        assert_eq!(
            scratch_dir_for(Platform::Linux, unix_env(Some("rel"), Some("/home/u"))),
            expected
        );
        assert_eq!(
            scratch_dir_for(Platform::Linux, unix_env(Some(""), Some("/home/u"))),
            expected
        );
        assert_eq!(
            scratch_dir_for(Platform::Linux, unix_env(None, Some("/home/u"))),
            expected
        );
    }

    #[test]
    fn scratch_dir_on_macos_uses_application_support_and_keeps_scratch_segment() {
        let expected = PathBuf::from("/Users/alice/Library/Application Support/excal/scratch");
        assert_eq!(
            scratch_dir_for(Platform::MacOs, unix_env(None, Some("/Users/alice"))),
            expected
        );
        // XDG_DATA_HOME is ignored on macOS.
        assert_eq!(
            scratch_dir_for(
                Platform::MacOs,
                unix_env(Some("/custom/xdg"), Some("/Users/alice")),
            ),
            expected
        );
        // Empty or missing HOME falls back to temp_dir/excal/scratch.
        let fallback = std::env::temp_dir().join("excal").join("scratch");
        assert_eq!(
            scratch_dir_for(Platform::MacOs, unix_env(None, Some(""))),
            fallback
        );
        assert_eq!(scratch_dir_for(Platform::MacOs, unix_env(None, None)), fallback);

        // Full allocated path keeps the `/excal/scratch/untitled-` segment the
        // app matches on (the app reads `\` as `/`).
        let mut allocated = HashSet::new();
        let file = next_path_with(&expected, "20261213-160000", 777, &mut allocated, || 0x1a2b);
        assert!(file
            .to_string_lossy()
            .replace('\\', "/")
            .contains("/excal/scratch/untitled-20261213-160000-777-1a2b.excalidraw"));
    }

    #[test]
    fn scratch_dir_on_windows_uses_local_app_data_and_ignores_unix_vars() {
        let local = if cfg!(windows) {
            r"C:\Users\alice\AppData\Local"
        } else {
            "/home/alice/AppData/Local"
        };
        let dirs = DataDirs {
            xdg_data_home: Some(OsStr::new("/custom/xdg")),
            home: Some(OsStr::new("/home/alice")),
            local_app_data: Some(OsStr::new(local)),
        };
        let expected = Path::new(local).join("excal").join("scratch");
        assert_eq!(scratch_dir_for(Platform::Windows, dirs), expected);

        let fallback = std::env::temp_dir().join("excal").join("scratch");
        for missing in [None, Some(OsStr::new("")), Some(OsStr::new("relative"))] {
            let dirs = DataDirs {
                local_app_data: missing,
                ..dirs
            };
            assert_eq!(scratch_dir_for(Platform::Windows, dirs), fallback);
        }

        let mut allocated = HashSet::new();
        let file = next_path_with(&expected, "20261217-090000", 42, &mut allocated, || 0xbeef);
        assert!(file
            .to_string_lossy()
            .replace('\\', "/")
            .ends_with("/excal/scratch/untitled-20261217-090000-42-beef.excalidraw"));
    }

    #[cfg(windows)]
    #[test]
    fn scratch_dir_for_this_build_is_under_local_app_data() {
        let local = std::env::var_os("LOCALAPPDATA").expect("LOCALAPPDATA is set on Windows");
        let dir = scratch_dir(DataDirs {
            local_app_data: Some(&local),
            ..DataDirs::default()
        });
        assert_eq!(dir, Path::new(&local).join("excal").join("scratch"));
    }

    #[test]
    fn allocate_creates_the_dir_but_not_the_file() {
        let root = tempdir().expect("tempdir");
        let dir = root.path().join("excal/scratch");
        let path = Scratch::default()
            .allocate(&dir, "20261213-160000", 777)
            .expect("allocate");
        assert!(dir.is_dir());
        assert!(!path.exists());
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .expect("utf-8 name");
        let suffix = name
            .strip_prefix("untitled-20261213-160000-777-")
            .and_then(|s| s.strip_suffix(".excalidraw"))
            .expect("expected untitled-<ts>-<pid>-<4hex>.excalidraw");
        assert_eq!(suffix.len(), 4);
        assert!(suffix.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
    }

    #[test]
    fn allocate_retries_on_disk_and_in_process_collisions() {
        let root = tempdir().expect("tempdir");
        let dir = root.path();
        fs::write(
            dir.join("untitled-20261213-160000-4242-00ab.excalidraw"),
            "{}",
        )
        .expect("write");
        let scratch = Scratch::default();
        let mut seq = [0x00ab_u16, 0x1234, 0x1234, 0xbeef].into_iter();
        let first = scratch
            .allocate_with(dir, "20261213-160000", 4242, || seq.next().expect("rand"))
            .expect("first");
        let second = scratch
            .allocate_with(dir, "20261213-160000", 4242, || seq.next().expect("rand"))
            .expect("second");
        assert_eq!(
            first,
            dir.join("untitled-20261213-160000-4242-1234.excalidraw")
        );
        assert_eq!(
            second,
            dir.join("untitled-20261213-160000-4242-beef.excalidraw")
        );
    }

    #[test]
    fn allocate_is_unique_across_two_simulated_pids() {
        let root = tempdir().expect("tempdir");
        let dir = root.path();
        let scratch_a = Scratch::default();
        let scratch_b = Scratch::default();
        let path_a = scratch_a
            .allocate_with(dir, "20261213-160000", 1001, || 0x0a1b)
            .expect("pid a");
        let path_b = scratch_b
            .allocate_with(dir, "20261213-160000", 1002, || 0x0a1b)
            .expect("pid b");
        assert_ne!(path_a, path_b);
        assert_eq!(
            path_a,
            dir.join("untitled-20261213-160000-1001-0a1b.excalidraw")
        );
        assert_eq!(
            path_b,
            dir.join("untitled-20261213-160000-1002-0a1b.excalidraw")
        );
    }

    #[test]
    fn allocate_reports_an_unwritable_dir_as_io() {
        let root = tempdir().expect("tempdir");
        let blocker = root.path().join("file");
        fs::write(&blocker, "x").expect("write");
        let error = Scratch::default()
            .allocate(&blocker.join("scratch"), "20261213-160000", 4242)
            .expect_err("a file blocks the dir");
        assert!(matches!(error, CoreError::Io(_)));
    }
}
