use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;

use excal_core::Watcher;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClosePhase {
    Idle,
    WaitingForJs,
    Closing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseRequestAction {
    /// First close request: prevent close, notify JS, start timeout.
    PromptJs,
    /// Already waiting on JS (double close): keep preventing close, do nothing else.
    IgnoreDuplicate,
    /// Final teardown in progress: allow the window close to proceed.
    AllowClose,
}

impl ClosePhase {
    pub fn on_close_requested(&mut self) -> CloseRequestAction {
        match *self {
            Self::Idle => {
                *self = Self::WaitingForJs;
                CloseRequestAction::PromptJs
            }
            Self::WaitingForJs => CloseRequestAction::IgnoreDuplicate,
            Self::Closing => CloseRequestAction::AllowClose,
        }
    }

    /// Transition to `Closing`. Returns `true` only once, guarding against
    /// double close when both `close_ready` and the 3 s timeout race.
    pub fn begin_final_close(&mut self) -> bool {
        if *self == Self::Closing {
            return false;
        }
        *self = Self::Closing;
        true
    }
}

pub struct AppState {
    pub initial_path: Option<PathBuf>,
    pub watcher: Mutex<Option<Watcher>>,
    pub close_phase: Mutex<ClosePhase>,
    pub scratch_allocated: Mutex<HashSet<PathBuf>>,
    pub started_at: Instant,
    pub debug: bool,
}

impl AppState {
    pub fn new(initial_path: Option<PathBuf>, started_at: Instant, debug: bool) -> Self {
        Self {
            initial_path,
            watcher: Mutex::new(None),
            close_phase: Mutex::new(ClosePhase::Idle),
            scratch_allocated: Mutex::new(HashSet::new()),
            started_at,
            debug,
        }
    }

    pub fn elapsed_ms(&self) -> u128 {
        self.started_at.elapsed().as_millis()
    }

    pub fn debug_log(&self, message: &str) {
        if self.debug {
            eprintln!("[excal-debug] +{}ms {message}", self.elapsed_ms());
        }
    }

    pub fn drop_watcher(&self) {
        let old = match self.watcher.lock() {
            Ok(mut guard) => guard.take(),
            Err(poisoned) => poisoned.into_inner().take(),
        };
        drop(old);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_phase_guards_against_duplicate_requests_and_double_finish() {
        let mut phase = ClosePhase::Idle;
        assert_eq!(phase.on_close_requested(), CloseRequestAction::PromptJs);
        assert_eq!(
            phase.on_close_requested(),
            CloseRequestAction::IgnoreDuplicate
        );
        assert!(phase.begin_final_close());
        assert!(!phase.begin_final_close());
        assert_eq!(phase.on_close_requested(), CloseRequestAction::AllowClose);
    }
}
