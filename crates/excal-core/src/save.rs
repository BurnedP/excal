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
    validate_excalidraw(contents)?;

    let target = resolve_save_target(path)?;
    let parent = resolve_parent(&target)?;
    let existing_perms = inspect_existing(&target, path, expected_hash)?;

    write_atomic(parent, &target, contents, existing_perms)?;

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
        Ok(meta) if meta.file_type().is_symlink() => Ok(fs::canonicalize(path)?),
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
            Ok(meta) => Ok(Some(meta.permissions())),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
            Err(err) => Err(CoreError::Io(err)),
        };
    };

    let mut file = match File::open(target) {
        Ok(file) => file,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(CoreError::Io(err)),
    };

    let meta = file.metadata()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;

    let disk_contents = String::from_utf8(bytes)
        .unwrap_or_else(|err| String::from_utf8_lossy(&err.into_bytes()).into_owned());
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

    Ok(Some(meta.permissions()))
}

fn write_atomic(
    parent: &Path,
    target: &Path,
    contents: &str,
    permissions: Option<Permissions>,
) -> Result<(), CoreError> {
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(contents.as_bytes())?;
    if let Some(perms) = permissions.or_else(default_new_file_permissions) {
        tmp.as_file().set_permissions(perms)?;
    }
    tmp.as_file().sync_all()?;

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
