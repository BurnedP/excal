use std::path::PathBuf;

use serde::{Serialize, Serializer};
use thiserror::Error;

use crate::FileDoc;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("file not found: {}", .0.display())]
    NotFound(PathBuf),
    #[error("invalid excalidraw document: {0}")]
    Invalid(String),
    #[error("file changed on disk: {}", disk.path.display())]
    Conflict { disk: FileDoc },
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Serialize)]
struct WireError<'a> {
    kind: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    disk: Option<&'a FileDoc>,
}

impl Serialize for CoreError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let (kind, disk) = match self {
            Self::NotFound(_) => ("NotFound", None),
            Self::Invalid(_) => ("Invalid", None),
            Self::Conflict { disk } => ("Conflict", Some(disk)),
            Self::Io(_) => ("Io", None),
        };

        let wire = WireError {
            kind,
            message: self.to_string(),
            disk,
        };
        wire.serialize(serializer)
    }
}
