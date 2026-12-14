//! Which window holds which document, and each window's one file watcher.
//!
//! Every window of the process is one slot, keyed by its `AppWindowId`.
//! A slot keeps the window's handle (to open more windows from it), the
//! document key it holds (to focus it instead of opening a duplicate) and at
//! most one live `excal_core::Watcher`, whose events go to that window only.
//! Generic over the handle so tests run without an Oxreact host.
//!
//! Watchers leave the registry by value and are dropped by the caller after
//! the lock is released: dropping a watcher joins its thread.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

const MAX_SEEN_ACTIVATIONS: usize = 1024;

use excal_core::Watcher;
use oxreact_native::AppWindowId;

/// A window as the registry sees it: stable id plus its live label.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowKey {
    pub id: AppWindowId,
    pub label: String,
}

/// A running watcher and the id the page filters its events by.
pub struct LiveWatch {
    pub id: String,
    pub path: PathBuf,
    pub watcher: Watcher,
}

struct Slot<H> {
    label: String,
    handle: Option<H>,
    doc: Option<PathBuf>,
    watch: Option<LiveWatch>,
}

impl<H> Slot<H> {
    fn new(label: String) -> Self {
        Self {
            label,
            handle: None,
            doc: None,
            watch: None,
        }
    }
}

/// What a removed slot leaves behind for the caller to drop.
pub struct Released {
    pub watch: Option<LiveWatch>,
}

#[derive(Default)]
struct SeenActivations {
    ids: HashSet<u64>,
    order: VecDeque<u64>,
}

pub struct Registry<H> {
    slots: Mutex<BTreeMap<AppWindowId, Slot<H>>>,
    /// Documents whose window is being created right now.
    opening: Mutex<HashSet<PathBuf>>,
    /// Activation IDs already claimed by `on_open` or `on_second_launch`.
    seen_activations: Mutex<SeenActivations>,
    next_watch: AtomicU64,
    next_label: AtomicU64,
}

/// Marks a document as being opened until dropped.
pub struct Opening<'a> {
    set: &'a Mutex<HashSet<PathBuf>>,
    key: PathBuf,
}

impl Drop for Opening<'_> {
    fn drop(&mut self) {
        self.set
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(&self.key);
    }
}

impl<H> Default for Registry<H> {
    fn default() -> Self {
        Self {
            slots: Mutex::default(),
            opening: Mutex::default(),
            seen_activations: Mutex::default(),
            next_watch: AtomicU64::new(1),
            next_label: AtomicU64::new(1),
        }
    }
}

impl<H> Registry<H> {
    /// Claim activation `id` for handling. Returns `true` the first time `id`
    /// is seen and `false` when another callback already claimed it.
    pub fn claim_activation(&self, id: u64) -> bool {
        let mut seen = self
            .seen_activations
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if !seen.ids.insert(id) {
            return false;
        }
        seen.order.push_back(id);
        if seen.order.len() > MAX_SEEN_ACTIVATIONS {
            if let Some(oldest) = seen.order.pop_front() {
                seen.ids.remove(&oldest);
            }
        }
        true
    }
}

impl<H: Clone> Registry<H> {
    fn slots(&self) -> std::sync::MutexGuard<'_, BTreeMap<AppWindowId, Slot<H>>> {
        self.slots
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    fn slot<'a>(slots: &'a mut BTreeMap<AppWindowId, Slot<H>>, key: &WindowKey) -> &'a mut Slot<H> {
        let slot = slots
            .entry(key.id)
            .or_insert_with(|| Slot::new(key.label.clone()));
        slot.label.clone_from(&key.label);
        slot
    }

    /// Remember `handle` for this window (every command call refreshes it).
    pub fn touch(&self, key: &WindowKey, handle: H) {
        Self::slot(&mut self.slots(), key).handle = Some(handle);
    }

    /// Record that this window holds the document `doc_key`.
    pub fn claim(&self, key: &WindowKey, doc_key: PathBuf) {
        Self::slot(&mut self.slots(), key).doc = Some(doc_key);
    }

    pub fn allocate_watch_id(&self) -> String {
        format!("w{}", self.next_watch.fetch_add(1, Ordering::Relaxed))
    }

    /// A label no live or past window of this process has used. Labels are
    /// not document identity: a window keeps its label after Save As.
    pub fn allocate_label(&self, prefix: &str) -> String {
        format!(
            "{prefix}-{}",
            self.next_label.fetch_add(1, Ordering::Relaxed)
        )
    }

    /// Mark `doc_key` as being opened. `None` when another open of the same
    /// document is in flight (two launches of one file in a row).
    pub fn begin_opening(&self, doc_key: &Path) -> Option<Opening<'_>> {
        let mut opening = self
            .opening
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        opening.insert(doc_key.to_path_buf()).then(|| Opening {
            set: &self.opening,
            key: doc_key.to_path_buf(),
        })
    }

    /// Make `watch` this window's only watcher and the document it holds.
    /// Returns the watcher it replaces, for the caller to drop.
    pub fn set_watch(
        &self,
        key: &WindowKey,
        doc_key: PathBuf,
        watch: LiveWatch,
    ) -> Option<LiveWatch> {
        let mut slots = self.slots();
        let slot = Self::slot(&mut slots, key);
        slot.doc = Some(doc_key);
        slot.watch.replace(watch)
    }

    /// Stop this window's watcher if it is still `watch_id`. A stale id (the
    /// window already watches something newer) changes nothing.
    pub fn unwatch(&self, id: AppWindowId, watch_id: &str) -> Option<LiveWatch> {
        let mut slots = self.slots();
        let slot = slots.get_mut(&id)?;
        if slot.watch.as_ref().is_some_and(|live| live.id == watch_id) {
            slot.watch.take()
        } else {
            None
        }
    }

    pub fn watch_id(&self, id: AppWindowId) -> Option<String> {
        self.slots()
            .get(&id)?
            .watch
            .as_ref()
            .map(|live| live.id.clone())
    }

    /// Forget a closed window.
    pub fn release(&self, id: AppWindowId) -> Option<Released> {
        self.slots()
            .remove(&id)
            .map(|slot| Released { watch: slot.watch })
    }

    /// Forget every window `is_live` rejects.
    pub fn prune(&self, is_live: impl Fn(&WindowKey) -> bool) -> Vec<Released> {
        let mut slots = self.slots();
        let dead: Vec<AppWindowId> = slots
            .iter()
            .filter(|(id, slot)| {
                !is_live(&WindowKey {
                    id: **id,
                    label: slot.label.clone(),
                })
            })
            .map(|(id, _)| *id)
            .collect();
        dead.into_iter()
            .filter_map(|id| slots.remove(&id))
            .map(|slot| Released { watch: slot.watch })
            .collect()
    }

    /// The live window that holds `doc_key`, if any.
    pub fn holder_of(
        &self,
        doc_key: &Path,
        is_live: impl Fn(&WindowKey) -> bool,
    ) -> Option<WindowKey> {
        self.slots().iter().find_map(|(id, slot)| {
            let key = WindowKey {
                id: *id,
                label: slot.label.clone(),
            };
            (slot.doc.as_deref() == Some(doc_key) && is_live(&key)).then_some(key)
        })
    }

    /// A handle of some live window, preferring `preferred`.
    pub fn live_handle(
        &self,
        preferred: AppWindowId,
        is_live: impl Fn(&WindowKey) -> bool,
    ) -> Option<H> {
        let slots = self.slots();
        let live = |id: &AppWindowId, slot: &Slot<H>| {
            is_live(&WindowKey {
                id: *id,
                label: slot.label.clone(),
            })
        };
        let first = slots
            .get_key_value(&preferred)
            .filter(|(id, slot)| live(id, slot));
        first
            .into_iter()
            .chain(slots.iter())
            .filter(|(id, slot)| live(id, slot))
            .find_map(|(_, slot)| slot.handle.clone())
    }

    pub fn len(&self) -> usize {
        self.slots().len()
    }

    pub fn is_empty(&self) -> bool {
        self.slots().is_empty()
    }
}
