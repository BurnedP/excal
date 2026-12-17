//! The Windows half of `save`: replacing the target and making it durable.
//!
//! - `tempfile::persist` calls `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`, which
//!   replaces the target in one step. NTFS journals the rename, so after a
//!   crash the name points at the old file or the new one, never a mix.
//! - The rename fails while another process holds the target open without
//!   `FILE_SHARE_DELETE`: an editor, a virus scanner, the search indexer.
//!   Scanners let go within milliseconds, so the rename is retried a few times
//!   (310 ms in total). Every retry re-checks the disk hash first, so a write
//!   that lands while we wait is a Conflict and is never overwritten. A holder
//!   that stays makes the save fail with `Io`, and the temp file is deleted.
//! - Windows has no directory fsync. The temp file was flushed
//!   (`FlushFileBuffers`) before the rename. After the rename the same handle
//!   is flushed again under its new name, which writes the file's own
//!   metadata. The directory entry rides on the NTFS journal: a crash before
//!   the journal reaches the disk leaves the old file, which the contract
//!   allows.

use std::fs::File;
use std::path::Path;
use std::thread;
use std::time::Duration;

use tempfile::{NamedTempFile, PersistError};

use crate::CoreError;

const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_LOCK_VIOLATION: i32 = 33;

/// Waits between rename attempts while another process holds the target.
const RETRY_DELAYS_MS: [u64; 5] = [10, 20, 40, 80, 160];

/// Rename `tmp` over `target`. `recheck` runs before every retry and stops
/// the save when the target changed. On every error path `tmp` is dropped,
/// which deletes the temp file.
pub(crate) fn persist_replacing(
    tmp: NamedTempFile,
    target: &Path,
    recheck: impl Fn() -> Result<(), CoreError>,
    mut before_retry: impl FnMut(),
) -> Result<(), CoreError> {
    let mut tmp = tmp;
    let mut delays = RETRY_DELAYS_MS.iter();
    loop {
        let err = match tmp.persist(target) {
            Ok(file) => return flush_renamed(&file),
            Err(err) => err,
        };
        let delay = match delays.next() {
            Some(ms) if is_held_open(&err.error) => *ms,
            _ => return Err(discard(err)),
        };
        tmp = err.file;
        before_retry();
        thread::sleep(Duration::from_millis(delay));
        recheck()?;
    }
}

fn flush_renamed(file: &File) -> Result<(), CoreError> {
    file.sync_all().map_err(CoreError::Io)
}

fn is_held_open(err: &std::io::Error) -> bool {
    matches!(
        err.raw_os_error(),
        Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)
    )
}

fn discard(err: PersistError) -> CoreError {
    drop(err.file);
    CoreError::Io(err.error)
}

#[cfg(test)]
mod tests {
    use std::fs::{self, OpenOptions};
    use std::io::{Seek, SeekFrom, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::PathBuf;
    use std::sync::mpsc;

    use tempfile::tempdir;

    use super::*;
    use crate::hash;
    use crate::save::save_with_hooks;

    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_WRITE: u32 = 0x2;

    fn fixture(source: &str) -> String {
        format!(
            r#"{{"type":"excalidraw","version":2,"source":"{source}","elements":[],"appState":{{}},"files":{{}}}}"#
        )
    }

    /// Open `path` the way an editor that locks its file does: read and
    /// write, shared for read and write but not for delete or rename.
    fn hold_without_share_delete(path: &Path) -> File {
        OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(path)
            .expect("hold target")
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .expect("read_dir")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn setup(name: &str, v1: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(name);
        fs::write(&path, v1).expect("write v1");
        (dir, path)
    }

    #[test]
    fn save_fails_with_io_while_another_process_holds_the_target() {
        let v1 = fixture("v1");
        let (dir, path) = setup("held.excalidraw", &v1);
        let holder = hold_without_share_delete(&path);

        let err = crate::save(&path, &fixture("mine"), Some(&hash(&v1)))
            .expect_err("rename over a held file must fail");
        assert!(matches!(err, CoreError::Io(_)), "got {err:?}");
        drop(holder);

        assert_eq!(fs::read_to_string(&path).expect("read"), v1);
        assert_eq!(entries(dir.path()), vec!["held.excalidraw"]);
    }

    #[test]
    fn save_retries_until_a_short_lived_holder_lets_go() {
        let v1 = fixture("v1");
        let mine = fixture("mine");
        let (dir, path) = setup("scanner.excalidraw", &v1);

        let (ready_tx, ready_rx) = mpsc::channel();
        let held_path = path.clone();
        let scanner = thread::spawn(move || {
            let holder = hold_without_share_delete(&held_path);
            ready_tx.send(()).expect("signal");
            thread::sleep(Duration::from_millis(50));
            drop(holder);
        });
        ready_rx.recv().expect("holder ready");

        let doc = crate::save(&path, &mine, Some(&hash(&v1))).expect("save after retry");
        scanner.join().expect("scanner thread");

        assert_eq!(doc.hash, hash(&mine));
        assert_eq!(fs::read_to_string(&path).expect("read"), mine);
        assert_eq!(entries(dir.path()), vec!["scanner.excalidraw"]);
    }

    #[test]
    fn a_write_while_the_rename_waits_is_a_conflict_not_an_overwrite() {
        let v1 = fixture("v1");
        let external = fixture("external-while-held");
        let (dir, path) = setup("raced.excalidraw", &v1);
        let mut holder = Some(hold_without_share_delete(&path));

        let err = save_with_hooks(
            &path,
            &fixture("mine"),
            Some(&hash(&v1)),
            || {},
            || {
                if let Some(mut file) = holder.take() {
                    file.set_len(0).expect("truncate");
                    file.seek(SeekFrom::Start(0)).expect("seek");
                    file.write_all(external.as_bytes()).expect("external write");
                }
            },
        )
        .expect_err("expected Conflict");

        match err {
            CoreError::Conflict { disk } => assert_eq!(disk.contents, external),
            other => panic!("expected Conflict, got {other:?}"),
        }
        assert_eq!(fs::read_to_string(&path).expect("read"), external);
        assert_eq!(entries(dir.path()), vec!["raced.excalidraw"]);
    }

    #[test]
    fn only_sharing_errors_are_retried() {
        for code in [ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION] {
            assert!(is_held_open(&std::io::Error::from_raw_os_error(code)));
        }
        for code in [2, 3, 112] {
            assert!(!is_held_open(&std::io::Error::from_raw_os_error(code)));
        }
        assert!(!is_held_open(&std::io::Error::other("synthetic")));
    }
}
