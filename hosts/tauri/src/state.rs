use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Instant;

use excal_core::Watcher;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClosePhase {
    Idle,
    WaitingForJs { generation: u64 },
    Closing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseRequestAction {
    /// First close request (or a new request after a veto): prevent close,
    /// notify JS, and start the timeout for `generation`.
    PromptJs { generation: u64 },
    /// Already waiting on JS (double close): keep preventing close, do nothing else.
    IgnoreDuplicate,
    /// Final teardown in progress: allow the window close to proceed.
    AllowClose,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloseState {
    phase: ClosePhase,
    next_generation: u64,
}

impl Default for CloseState {
    fn default() -> Self {
        Self {
            phase: ClosePhase::Idle,
            next_generation: 1,
        }
    }
}

impl CloseState {
    #[cfg(test)]
    pub fn phase(&self) -> ClosePhase {
        self.phase
    }

    pub fn on_close_requested(&mut self) -> CloseRequestAction {
        match self.phase {
            ClosePhase::Idle => {
                let generation = self.next_generation;
                self.next_generation += 1;
                self.phase = ClosePhase::WaitingForJs { generation };
                CloseRequestAction::PromptJs { generation }
            }
            ClosePhase::WaitingForJs { .. } => CloseRequestAction::IgnoreDuplicate,
            ClosePhase::Closing => CloseRequestAction::AllowClose,
        }
    }

    /// Page confirmed it is ready to close after a close request.
    /// Returns `true` only once, guarding against double close.
    pub fn on_ready(&mut self) -> bool {
        match self.phase {
            ClosePhase::WaitingForJs { .. } => {
                self.phase = ClosePhase::Closing;
                true
            }
            ClosePhase::Idle | ClosePhase::Closing => false,
        }
    }

    /// Page vetoed the pending close request: return to `Idle` so a later
    /// close request starts a fresh cycle.
    pub fn on_veto(&mut self) -> bool {
        match self.phase {
            ClosePhase::WaitingForJs { .. } => {
                self.phase = ClosePhase::Idle;
                true
            }
            ClosePhase::Idle | ClosePhase::Closing => false,
        }
    }

    /// Force-close without prompting JS (e.g. "Discard and close" or emit failure).
    /// Returns `true` only once, guarding against double close.
    pub fn on_force(&mut self) -> bool {
        match self.phase {
            ClosePhase::Idle | ClosePhase::WaitingForJs { .. } => {
                self.phase = ClosePhase::Closing;
                true
            }
            ClosePhase::Closing => false,
        }
    }

    /// Timeout fired for `generation`. Only closes if the window is still
    /// waiting on that exact close cycle.
    pub fn on_timeout(&mut self, generation: u64) -> bool {
        match self.phase {
            ClosePhase::WaitingForJs { generation: active } if active == generation => {
                self.phase = ClosePhase::Closing;
                true
            }
            _ => false,
        }
    }
}

#[derive(Default)]
pub struct CloseController {
    state: CloseState,
    cancel_tx: Option<mpsc::Sender<()>>,
}

impl CloseController {
    pub fn on_close_requested(&mut self) -> (CloseRequestAction, Option<mpsc::Receiver<()>>) {
        let action = self.state.on_close_requested();
        if matches!(action, CloseRequestAction::PromptJs { .. }) {
            let (tx, rx) = mpsc::channel();
            self.cancel_tx = Some(tx);
            (action, Some(rx))
        } else {
            (action, None)
        }
    }

    pub fn on_ready(&mut self) -> bool {
        let closing = self.state.on_ready();
        if closing {
            self.cancel_timer();
        }
        closing
    }

    pub fn on_veto(&mut self) -> bool {
        let vetoed = self.state.on_veto();
        if vetoed {
            self.cancel_timer();
        }
        vetoed
    }

    pub fn on_force(&mut self) -> bool {
        let closing = self.state.on_force();
        if closing {
            self.cancel_timer();
        }
        closing
    }

    pub fn on_timeout(&mut self, generation: u64) -> bool {
        let closing = self.state.on_timeout(generation);
        if closing {
            self.cancel_tx = None;
        }
        closing
    }

    fn cancel_timer(&mut self) {
        if let Some(tx) = self.cancel_tx.take() {
            let _ = tx.send(());
        }
    }
}

pub struct AppState {
    pub initial_path: Option<PathBuf>,
    pub watcher: Mutex<Option<Watcher>>,
    pub close: Mutex<CloseController>,
    pub scratch_allocated: Mutex<HashSet<PathBuf>>,
    pub started_at: Instant,
    pub debug: bool,
}

impl AppState {
    pub fn new(initial_path: Option<PathBuf>, started_at: Instant, debug: bool) -> Self {
        Self {
            initial_path,
            watcher: Mutex::new(None),
            close: Mutex::new(CloseController::default()),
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

    fn close_guard(&self) -> std::sync::MutexGuard<'_, CloseController> {
        match self.close.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    pub fn on_close_requested(&self) -> (CloseRequestAction, Option<mpsc::Receiver<()>>) {
        self.close_guard().on_close_requested()
    }

    pub fn on_close_ready(&self) -> bool {
        self.close_guard().on_ready()
    }

    pub fn on_close_veto(&self) -> bool {
        self.close_guard().on_veto()
    }

    pub fn on_close_force(&self) -> bool {
        self.close_guard().on_force()
    }

    pub fn on_close_timeout(&self, generation: u64) -> bool {
        self.close_guard().on_timeout(generation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_state_ready_closes_once_and_guards_double_close() {
        let mut state = CloseState::default();
        assert_eq!(state.phase(), ClosePhase::Idle);
        assert!(
            !state.on_ready(),
            "ready without pending request is a no-op"
        );

        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 1 }
        );
        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::IgnoreDuplicate
        );
        assert!(state.on_ready());
        assert_eq!(state.phase(), ClosePhase::Closing);

        assert!(!state.on_ready(), "second ready must be ignored");
        assert!(!state.on_force(), "force after closing must be ignored");
        assert!(!state.on_veto(), "veto after closing must be ignored");
        assert!(!state.on_timeout(1), "timeout after ready must be ignored");
        assert_eq!(state.on_close_requested(), CloseRequestAction::AllowClose);
    }

    #[test]
    fn close_state_veto_cancels_and_later_request_starts_new_cycle() {
        let mut state = CloseState::default();
        assert!(!state.on_veto(), "veto while idle is a no-op");

        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 1 }
        );
        assert!(state.on_veto());
        assert_eq!(state.phase(), ClosePhase::Idle);
        assert!(
            !state.on_timeout(1),
            "cancelled cycle timeout must not close"
        );
        assert!(!state.on_ready(), "stale ready after veto must not close");

        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 2 }
        );
        assert!(
            !state.on_timeout(1),
            "timeout from cycle 1 must not close cycle 2"
        );
        assert!(state.on_ready());
        assert_eq!(state.phase(), ClosePhase::Closing);
    }

    #[test]
    fn close_state_force_closes_from_idle_or_waiting_without_double_close() {
        let mut idle = CloseState::default();
        assert!(idle.on_force());
        assert_eq!(idle.phase(), ClosePhase::Closing);
        assert!(!idle.on_force());
        assert_eq!(idle.on_close_requested(), CloseRequestAction::AllowClose);

        let mut waiting = CloseState::default();
        assert_eq!(
            waiting.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 1 }
        );
        assert!(waiting.on_force());
        assert!(!waiting.on_ready());
        assert!(!waiting.on_timeout(1));
    }

    #[test]
    fn close_state_timeout_closes_hung_page_and_blocks_late_answers() {
        let mut state = CloseState::default();
        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 1 }
        );
        assert!(state.on_timeout(1));
        assert_eq!(state.phase(), ClosePhase::Closing);
        assert!(!state.on_timeout(1));
        assert!(!state.on_ready());
        assert!(!state.on_veto());
        assert!(!state.on_force());
    }

    #[test]
    fn close_controller_wakes_timer_on_veto_ready_and_force() {
        let mut controller = CloseController::default();
        let (action, rx1) = controller.on_close_requested();
        assert_eq!(action, CloseRequestAction::PromptJs { generation: 1 });
        let rx1 = rx1.expect("timer receiver");

        assert!(controller.on_veto());
        assert!(rx1.try_recv().is_ok(), "veto cancels the active timer");

        let (action, rx2) = controller.on_close_requested();
        assert_eq!(action, CloseRequestAction::PromptJs { generation: 2 });
        let rx2 = rx2.expect("second timer receiver");

        assert!(controller.on_force());
        assert!(rx2.try_recv().is_ok(), "force cancels the active timer");
        assert!(!controller.on_timeout(2));
    }
}
