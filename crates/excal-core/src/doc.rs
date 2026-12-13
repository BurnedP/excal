use std::fmt::Write as _;
use std::fs::{File, Metadata};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::CoreError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDoc {
    pub path: PathBuf,
    pub contents: String,
    pub hash: String,
    pub mtime_ms: u64,
}

pub fn hash(contents: &str) -> String {
    let digest = Sha256::digest(contents.as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

pub fn open(path: &Path) -> Result<FileDoc, CoreError> {
    let mut file = File::open(path).map_err(|err| map_open_error(path, err))?;
    let meta = file.metadata()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;

    let contents = String::from_utf8(bytes)
        .map_err(|_| CoreError::Invalid("file is not valid UTF-8".into()))?;
    validate_excalidraw(&contents)?;

    let doc_hash = hash(&contents);
    Ok(FileDoc {
        path: path.to_path_buf(),
        contents,
        hash: doc_hash,
        mtime_ms: mtime_ms_from_metadata(&meta),
    })
}

pub(crate) fn validate_excalidraw(contents: &str) -> Result<(), CoreError> {
    let value: serde_json::Value = serde_json::from_str(contents)
        .map_err(|err| CoreError::Invalid(format!("invalid JSON: {err}")))?;

    let Some(obj) = value.as_object() else {
        return Err(CoreError::Invalid("expected a JSON object".into()));
    };

    match obj.get("type").and_then(serde_json::Value::as_str) {
        Some("excalidraw") => Ok(()),
        Some(other) => Err(CoreError::Invalid(format!(
            "expected type \"excalidraw\", got \"{other}\""
        ))),
        None => Err(CoreError::Invalid(
            "missing or non-string \"type\" field".into(),
        )),
    }
}

pub(crate) fn mtime_ms_from_metadata(meta: &Metadata) -> u64 {
    let Ok(modified) = meta.modified() else {
        return 0;
    };
    let Ok(duration) = modified.duration_since(UNIX_EPOCH) else {
        return 0;
    };
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn map_open_error(path: &Path, err: std::io::Error) -> CoreError {
    if err.kind() == ErrorKind::NotFound {
        CoreError::NotFound(path.to_path_buf())
    } else {
        CoreError::Io(err)
    }
}
