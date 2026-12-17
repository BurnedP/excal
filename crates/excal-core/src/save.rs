use std::fs::{self, File, Permissions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use tempfile::NamedTempFile;

use crate::doc::{mtime_ms_from_metadata, validate_excalidraw};
use crate::{hash, CoreError, FileDoc};

pub fn save(
    path: &Path,
    contents: &str,
    expected_hash: Option<&str>,
) -> Result<FileDoc, CoreError> {
    save_with_hook(path, contents, expected_hash, || {})
}

fn save_with_hook(
    path: &Path,
    contents: &str,
    expected_hash: Option<&str>,
    after_fsync: impl FnOnce(),
) -> Result<FileDoc, CoreError> {
    save_with_hooks(path, contents, expected_hash, after_fsync, || {})
}

/// `before_retry` runs on Windows when the rename is refused because another
/// process holds the target open, before the hash re-check of the next
/// attempt. Tests use it to change the file at that exact moment.
pub(crate) fn save_with_hooks(
    path: &Path,
    contents: &str,
    expected_hash: Option<&str>,
    after_fsync: impl FnOnce(),
    before_retry: impl FnMut(),
) -> Result<FileDoc, CoreError> {
    validate_excalidraw(contents)?;

    let target = resolve_save_target(path)?;
    let parent = resolve_parent(&target)?;
    let existing_perms = inspect_existing(&target, path, expected_hash)?;

    let tmp = prepare_temp_file(parent, contents, existing_perms)?;
    after_fsync();

    let recheck = || inspect_existing(&target, path, expected_hash).map(drop);
    recheck()?;
    persist_temp_file(tmp, parent, &target, recheck, before_retry)?;

    let meta = fs::metadata(&target)?;
    Ok(FileDoc {
        path: path.to_path_buf(),
        contents: contents.to_owned(),
        hash: hash(contents),
        mtime_ms: mtime_ms_from_metadata(&meta),
    })
}

fn resolve_save_target(path: &Path) -> Result<PathBuf, CoreError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => match fs::canonicalize(path) {
            Ok(real) => Ok(real),
            Err(err) if err.kind() == ErrorKind::NotFound => {
                Err(CoreError::NotFound(path.to_path_buf()))
            }
            Err(err) => Err(CoreError::Io(err)),
        },
        Ok(_) => Ok(path.to_path_buf()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(path.to_path_buf()),
        Err(err) => Err(CoreError::Io(err)),
    }
}

fn resolve_parent(path: &Path) -> Result<&Path, CoreError> {
    if path.file_name().is_none() {
        return Err(CoreError::Invalid("path has no file name".into()));
    }
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => Ok(parent),
        Some(_) => Ok(Path::new(".")),
        None => Err(CoreError::Invalid("path has no parent directory".into())),
    }
}

fn inspect_existing(
    target: &Path,
    caller_path: &Path,
    expected_hash: Option<&str>,
) -> Result<Option<Permissions>, CoreError> {
    let Some(expected) = expected_hash else {
        return match fs::metadata(target) {
            Ok(meta) => {
                ensure_writable(target, &meta)?;
                Ok(Some(meta.permissions()))
            }
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
            Err(err) => Err(CoreError::Io(err)),
        };
    };

    let mut file = match File::open(target) {
        Ok(file) => file,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Err(CoreError::NotFound(caller_path.to_path_buf()));
        }
        Err(err) => return Err(CoreError::Io(err)),
    };

    let meta = file.metadata()?;
    ensure_writable(target, &meta)?;
    let perms = meta.permissions();

    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;

    let disk_contents = String::from_utf8(bytes)
        .map_err(|_| CoreError::Invalid("file is not valid UTF-8".into()))?;
    let disk_hash = hash(&disk_contents);

    if disk_hash != expected {
        return Err(CoreError::Conflict {
            disk: FileDoc {
                path: caller_path.to_path_buf(),
                contents: disk_contents,
                hash: disk_hash,
                mtime_ms: mtime_ms_from_metadata(&meta),
            },
        });
    }

    Ok(Some(perms))
}

#[cfg(unix)]
fn may_replace(file_uid: u32, euid: u32, writable: bool) -> Result<(), CoreError> {
    if file_uid != euid {
        return Err(CoreError::Io(std::io::Error::new(
            ErrorKind::PermissionDenied,
            "file is owned by another user",
        )));
    }
    if !writable {
        return Err(CoreError::Io(std::io::Error::new(
            ErrorKind::PermissionDenied,
            "file is read-only",
        )));
    }
    Ok(())
}

#[cfg(unix)]
fn is_writable(target: &Path) -> Result<bool, CoreError> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let c_path = CString::new(target.as_os_str().as_bytes())
        .map_err(|_| CoreError::Invalid("path contains NUL byte".into()))?;
    // SAFETY: `c_path` is a valid NUL-terminated C string for the duration of the call.
    let rc = unsafe { libc::access(c_path.as_ptr(), libc::W_OK) };
    if rc == 0 {
        return Ok(true);
    }
    let err = std::io::Error::last_os_error();
    match err.raw_os_error() {
        Some(libc::EACCES | libc::EROFS | libc::EPERM) => Ok(false),
        _ => Err(CoreError::Io(err)),
    }
}

#[cfg(unix)]
fn ensure_writable(target: &Path, meta: &fs::Metadata) -> Result<(), CoreError> {
    use std::os::unix::fs::MetadataExt;
    let file_uid = meta.uid();
    // SAFETY: `geteuid` takes no arguments and cannot fail.
    let euid = unsafe { libc::geteuid() };
    let writable = is_writable(target)?;
    may_replace(file_uid, euid, writable)
}

#[cfg(not(unix))]
fn ensure_writable(_target: &Path, meta: &fs::Metadata) -> Result<(), CoreError> {
    if meta.permissions().readonly() {
        return Err(CoreError::Io(std::io::Error::new(
            ErrorKind::PermissionDenied,
            "file is read-only",
        )));
    }
    Ok(())
}

fn prepare_temp_file(
    parent: &Path,
    contents: &str,
    permissions: Option<Permissions>,
) -> Result<NamedTempFile, CoreError> {
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(contents.as_bytes())?;
    if let Some(perms) = permissions.or_else(default_new_file_permissions) {
        tmp.as_file().set_permissions(perms)?;
    }
    tmp.as_file().sync_all()?;
    Ok(tmp)
}

#[cfg(unix)]
fn persist_temp_file(
    tmp: NamedTempFile,
    parent: &Path,
    target: &Path,
    _recheck: impl Fn() -> Result<(), CoreError>,
    _before_retry: impl FnMut(),
) -> Result<(), CoreError> {
    tmp.persist(target).map_err(|err| {
        drop(err.file);
        CoreError::Io(err.error)
    })?;

    sync_dir(parent)?;
    Ok(())
}

#[cfg(windows)]
fn persist_temp_file(
    tmp: NamedTempFile,
    _parent: &Path,
    target: &Path,
    recheck: impl Fn() -> Result<(), CoreError>,
    before_retry: impl FnMut(),
) -> Result<(), CoreError> {
    crate::save_windows::persist_replacing(tmp, target, recheck, before_retry)
}

#[cfg(unix)]
fn default_new_file_permissions() -> Option<Permissions> {
    use std::os::unix::fs::PermissionsExt;
    Some(Permissions::from_mode(0o644))
}

#[cfg(not(unix))]
fn default_new_file_permissions() -> Option<Permissions> {
    None
}

#[cfg(unix)]
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SyncDirPlatform {
    Linux,
    MacOs,
}

#[cfg(unix)]
impl SyncDirPlatform {
    const fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(not(target_os = "macos"))]
        {
            Self::Linux
        }
    }
}

#[cfg(unix)]
fn classify_dir_sync_error(platform: SyncDirPlatform, err: std::io::Error) -> std::io::Result<()> {
    match (platform, err.raw_os_error()) {
        (SyncDirPlatform::MacOs, Some(libc::EINVAL | libc::ENOTSUP | libc::ENOTTY)) => Ok(()),
        _ => Err(err),
    }
}

#[cfg(unix)]
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::io::AsRawFd;

    let dir_file = File::open(dir)?;
    let fd = dir_file.as_raw_fd();
    loop {
        // SAFETY: `fd` is an open directory descriptor owned by `dir_file` for this call.
        let rc = unsafe { libc::fsync(fd) };
        if rc == 0 {
            return Ok(());
        }
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::EINTR) {
            continue;
        }
        return classify_dir_sync_error(SyncDirPlatform::current(), err);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn fixture(source: &str) -> String {
        format!(
            r#"{{"type":"excalidraw","version":2,"source":"{source}","elements":[],"appState":{{}},"files":{{}}}}"#
        )
    }

    #[test]
    fn save_detects_toctou_write_between_fsync_and_persist() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("race.excalidraw");
        let v1 = fixture("v1");
        let external = fixture("external-race");
        let mine = fixture("mine");

        fs::write(&path, &v1).expect("write v1");
        let expected = hash(&v1);

        let err = save_with_hook(&path, &mine, Some(&expected), || {
            fs::write(&path, &external).expect("simulate external write");
        })
        .expect_err("expected Conflict on TOCTOU race");

        match err {
            CoreError::Conflict { disk } => {
                assert_eq!(disk.path, path);
                assert_eq!(disk.contents, external);
                assert_eq!(disk.hash, hash(&external));
            }
            other => panic!("expected Conflict, got {other:?}"),
        }

        assert_eq!(fs::read_to_string(&path).expect("read target"), external);
        let mut entries: Vec<String> = fs::read_dir(dir.path())
            .expect("read_dir")
            .map(|e| {
                e.expect("entry")
                    .file_name()
                    .into_string()
                    .expect("utf8 file name")
            })
            .collect();
        entries.sort();
        assert_eq!(entries, vec!["race.excalidraw"]);
    }

    #[cfg(unix)]
    #[test]
    fn may_replace_refuses_foreign_owner_and_readonly_files() {
        assert!(may_replace(1000, 1000, true).is_ok());

        let readonly = may_replace(1000, 1000, false).expect_err("readonly must fail");
        match readonly {
            CoreError::Io(err) => {
                assert_eq!(err.kind(), ErrorKind::PermissionDenied);
                assert_eq!(err.to_string(), "file is read-only");
            }
            other => panic!("expected Io(PermissionDenied), got {other:?}"),
        }

        for writable in [true, false] {
            let foreign = may_replace(1001, 1000, writable).expect_err("foreign uid must fail");
            match foreign {
                CoreError::Io(err) => {
                    assert_eq!(err.kind(), ErrorKind::PermissionDenied);
                    assert_eq!(err.to_string(), "file is owned by another user");
                }
                other => panic!("expected Io(PermissionDenied), got {other:?}"),
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn classify_dir_sync_error_handles_macos_and_linux_strictness() {
        for benign in [libc::EINVAL, libc::ENOTSUP, libc::ENOTTY] {
            assert!(
                classify_dir_sync_error(
                    SyncDirPlatform::MacOs,
                    std::io::Error::from_raw_os_error(benign),
                )
                .is_ok(),
                "macOS must treat errno {benign} on directory fsync as non-fatal"
            );
            let linux_err = classify_dir_sync_error(
                SyncDirPlatform::Linux,
                std::io::Error::from_raw_os_error(benign),
            )
            .expect_err("Linux must return every directory fsync error");
            assert_eq!(linux_err.raw_os_error(), Some(benign));
        }

        for fatal in [libc::EIO, libc::EBADF, libc::EROFS, libc::ENOSPC] {
            for platform in [SyncDirPlatform::Linux, SyncDirPlatform::MacOs] {
                let err =
                    classify_dir_sync_error(platform, std::io::Error::from_raw_os_error(fatal))
                        .expect_err("fatal I/O errors must be returned on all platforms");
                assert_eq!(err.raw_os_error(), Some(fatal));
            }
        }

        let synthetic = classify_dir_sync_error(
            SyncDirPlatform::MacOs,
            std::io::Error::other("non-os error"),
        )
        .expect_err("non-os errors must not be swallowed");
        assert_eq!(synthetic.kind(), ErrorKind::Other);
    }

    #[cfg(unix)]
    #[test]
    fn sync_dir_succeeds_on_real_directory() {
        let dir = tempdir().expect("tempdir");
        sync_dir(dir.path()).expect("sync_dir on tempdir");
    }
}
