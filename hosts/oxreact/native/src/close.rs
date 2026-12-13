//! Per-window close handshake state machine for the Oxreact host.
//!
//! Each window tracks its own cycle independently so vetoing, timing out,
//! or closing one window never affects any other window in the process.

use std::collections::BTreeMap;
use std::sync::{mpsc, Mutex};

use oxreact_native::AppWindowId;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClosePhase {
    Idle,
    WaitingForJs { generation: u64 },
    Closing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseRequestAction {
    /// First close request (or a new request after a veto): prevent close,
    /// emit to the page, and start the timeout for `generation`.
    PromptJs { generation: u64 },
    /// Already waiting on the page (duplicate close): keep preventing close.
    IgnoreDuplicate,
    /// Final teardown in progress: allow close to proceed.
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

    /// Force-close without emitting (e.g. "Discard and close" or emit failure).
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

    /// Timeout fired for `generation`. Only closes if this window is still
    /// waiting on that exact cycle.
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
struct WindowClose {
    state: CloseState,
    cancel_tx: Option<mpsc::Sender<()>>,
}

impl WindowClose {
    fn cancel_timer(&mut self) {
        if let Some(tx) = self.cancel_tx.take() {
            let _ = tx.send(());
        }
    }
}

/// Thread-safe per-window close coordinator managed by the `excal` module.
#[derive(Default)]
pub struct CloseTracker {
    windows: Mutex<BTreeMap<AppWindowId, WindowClose>>,
}

impl CloseTracker {
    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<AppWindowId, WindowClose>> {
        self.windows
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    pub fn on_close_requested(
        &self,
        id: AppWindowId,
    ) -> (CloseRequestAction, Option<mpsc::Receiver<()>>) {
        let mut windows = self.lock();
        let entry = windows.entry(id).or_default();
        let action = entry.state.on_close_requested();
        if matches!(action, CloseRequestAction::PromptJs { .. }) {
            let (tx, rx) = mpsc::channel();
            entry.cancel_tx = Some(tx);
            (action, Some(rx))
        } else {
            (action, None)
        }
    }

    pub fn on_ready(&self, id: AppWindowId) -> bool {
        let mut windows = self.lock();
        let Some(entry) = windows.get_mut(&id) else {
            return false;
        };
        let closing = entry.state.on_ready();
        if closing {
            entry.cancel_timer();
        }
        closing
    }

    pub fn on_veto(&self, id: AppWindowId) -> bool {
        let mut windows = self.lock();
        let Some(entry) = windows.get_mut(&id) else {
            return false;
        };
        let vetoed = entry.state.on_veto();
        if vetoed {
            entry.cancel_timer();
        }
        vetoed
    }

    pub fn on_force(&self, id: AppWindowId) -> bool {
        let mut windows = self.lock();
        let entry = windows.entry(id).or_default();
        let closing = entry.state.on_force();
        if closing {
            entry.cancel_timer();
        }
        closing
    }

    pub fn on_timeout(&self, id: AppWindowId, generation: u64) -> bool {
        let mut windows = self.lock();
        let Some(entry) = windows.get_mut(&id) else {
            return false;
        };
        let closing = entry.state.on_timeout(generation);
        if closing {
            entry.cancel_tx = None;
        }
        closing
    }
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;

    use super::*;

    fn win(n: u64) -> AppWindowId {
        AppWindowId(NonZeroU64::new(n).expect("non-zero"))
    }

    #[test]
    fn close_state_ready_closes_once_and_guards_double_close() {
        let mut state = CloseState::default();
        assert_eq!(state.phase(), ClosePhase::Idle);
        assert!(!state.on_ready());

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
        assert!(!state.on_ready());
        assert!(!state.on_force());
        assert!(!state.on_veto());
        assert!(!state.on_timeout(1));
        assert_eq!(state.on_close_requested(), CloseRequestAction::AllowClose);
    }

    #[test]
    fn close_state_veto_cancels_and_later_request_starts_new_cycle() {
        let mut state = CloseState::default();
        assert!(!state.on_veto());

        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 1 }
        );
        assert!(state.on_veto());
        assert_eq!(state.phase(), ClosePhase::Idle);
        assert!(!state.on_timeout(1));
        assert!(!state.on_ready());

        assert_eq!(
            state.on_close_requested(),
            CloseRequestAction::PromptJs { generation: 2 }
        );
        assert!(!state.on_timeout(1));
        assert!(state.on_ready());
        assert_eq!(state.phase(), ClosePhase::Closing);
    }

    #[test]
    fn close_state_force_closes_from_idle_or_waiting_without_double_close() {
        let mut idle = CloseState::default();
        assert!(idle.on_force());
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
        assert!(!state.on_timeout(1));
        assert!(!state.on_ready());
        assert!(!state.on_veto());
        assert!(!state.on_force());
    }

    #[test]
    fn close_tracker_is_isolated_per_window_and_cancels_timers() {
        let tracker = CloseTracker::default();
        let w1 = win(1);
        let w2 = win(2);

        let (a1, rx1) = tracker.on_close_requested(w1);
        assert_eq!(a1, CloseRequestAction::PromptJs { generation: 1 });
        let rx1 = rx1.expect("rx1");

        let (a2, rx2) = tracker.on_close_requested(w2);
        assert_eq!(a2, CloseRequestAction::PromptJs { generation: 1 });
        let rx2 = rx2.expect("rx2");

        // Veto w1: cancels w1's timer, leaves w2 untouched.
        assert!(tracker.on_veto(w1));
        assert!(rx1.try_recv().is_ok());
        assert!(rx2.try_recv().is_err(), "w2 timer must remain active");

        // Force-close w2: cancels w2's timer and guards double close on w2.
        assert!(tracker.on_force(w2));
        assert!(rx2.try_recv().is_ok());
        assert!(!tracker.on_force(w2));
        assert!(!tracker.on_timeout(w2, 1));

        // w1 can still enter a fresh close cycle and close via timeout.
        let (a1_again, _rx1_again) = tracker.on_close_requested(w1);
        assert_eq!(a1_again, CloseRequestAction::PromptJs { generation: 2 });
        assert!(!tracker.on_timeout(w1, 1));
        assert!(tracker.on_timeout(w1, 2));
        assert!(!tracker.on_ready(w1));
    }
}
