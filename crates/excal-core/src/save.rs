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
    validate_excalidraw(contents)?;

    let target = resolve_save_target(path)?;
    let parent = resolve_parent(&target)?;
    let existing_perms = inspect_existing(&target, path, expected_hash)?;

    let tmp = prepare_temp_file(parent, contents, existing_perms)?;
    after_fsync();

    inspect_existing(&target, path, expected_hash)?;
    persist_temp_file(tmp, parent, &target)?;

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
                let perms = meta.permissions();
                ensure_writable(&perms)?;
                Ok(Some(perms))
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
    let perms = meta.permissions();
    ensure_writable(&perms)?;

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
fn ensure_writable(perms: &Permissions) -> Result<(), CoreError> {
    use std::os::unix::fs::PermissionsExt;
    if perms.mode() & 0o200 == 0 {
        return Err(CoreError::Io(std::io::Error::new(
            ErrorKind::PermissionDenied,
            "file is read-only",
        )));
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_writable(perms: &Permissions) -> Result<(), CoreError> {
    if perms.readonly() {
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

fn persist_temp_file(tmp: NamedTempFile, parent: &Path, target: &Path) -> Result<(), CoreError> {
    tmp.persist(target).map_err(|err| {
        drop(err.file);
        CoreError::Io(err.error)
    })?;

    sync_dir(parent)?;
    Ok(())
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
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    let dir_file = File::open(dir)?;
    dir_file.sync_all()
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) -> std::io::Result<()> {
    Ok(())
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
}
