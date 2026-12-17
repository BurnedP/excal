mod doc;
mod error;
mod save;
#[cfg(windows)]
mod save_windows;
mod watch;

pub use doc::{hash, open, FileDoc};
pub use error::CoreError;
pub use save::save;
pub use watch::{watch, Watcher};
