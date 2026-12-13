//! Registry tests with real excal-core watchers on temp files.

use std::fs;
use std::num::NonZeroU64;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use oxreact_native::AppWindowId;
use tempfile::{tempdir, TempDir};

use crate::registry::{LiveWatch, Registry, WindowKey};

const DOC: &str = r#"{"type":"excalidraw","version":2,"elements":[]}"#;

fn key(n: u64, label: &str) -> WindowKey {
    WindowKey {
        id: AppWindowId(NonZeroU64::new(n).expect("non-zero")),
        label: label.to_owned(),
    }
}

fn doc_with(id: &str) -> String {
    format!(r#"{{"type":"excalidraw","version":2,"elements":[{{"id":"{id}"}}]}}"#)
}

fn file(dir: &TempDir, name: &str) -> PathBuf {
    let path = dir.path().join(name);
    fs::write(&path, DOC).expect("write fixture");
    path
}

/// A watcher whose events land on a channel, tagged with `tag`.
fn live(
    id: &str,
    path: &Path,
    known_hash: Option<&str>,
    tag: &'static str,
) -> (LiveWatch, Receiver<(&'static str, String)>) {
    let (tx, rx) = channel();
    let watcher = excal_core::watch(path, known_hash, move |doc| {
        let _ = tx.send((tag, doc.hash));
    })
    .expect("watch");
    (
        LiveWatch {
            id: id.into(),
            path: path.to_path_buf(),
            watcher,
        },
        rx,
    )
}

fn rewrite_atomically(path: &Path, contents: &str) {
    let temp = path.with_extension("tmp-write");
    fs::write(&temp, contents).expect("temp write");
    fs::rename(&temp, path).expect("rename");
}

#[test]
fn set_watch_keeps_one_watcher_per_window_and_returns_the_old_one() {
    let dir = tempdir().expect("tempdir");
    let a = file(&dir, "a.excalidraw");
    let registry: Registry<u32> = Registry::default();
    let w = key(1, "main");
    let (first, _rx1) = live("w1", &a, None, "first");
    let (second, _rx2) = live("w2", &a, None, "second");
    assert!(registry.set_watch(&w, a.clone(), first).is_none());
    let replaced = registry
        .set_watch(&w, a.clone(), second)
        .expect("old watcher back");
    assert_eq!(replaced.id, "w1");
    assert_eq!(registry.watch_id(w.id).as_deref(), Some("w2"));
}

#[test]
fn unwatch_with_a_stale_id_changes_nothing() {
    let dir = tempdir().expect("tempdir");
    let a = file(&dir, "a.excalidraw");
    let registry: Registry<u32> = Registry::default();
    let w = key(1, "main");
    let (current, _rx) = live("w2", &a, None, "current");
    registry.set_watch(&w, a, current);
    assert!(registry.unwatch(w.id, "w1").is_none());
    assert_eq!(registry.watch_id(w.id).as_deref(), Some("w2"));
    assert!(registry.unwatch(w.id, "w2").is_some());
    assert_eq!(registry.watch_id(w.id), None);
}

#[test]
fn a_rewrite_reaches_only_the_window_watching_that_file() {
    let dir = tempdir().expect("tempdir");
    let a = file(&dir, "a.excalidraw");
    let b = file(&dir, "b.excalidraw");
    let registry: Registry<u32> = Registry::default();
    let (watch_a, rx_a) = live("w1", &a, None, "A");
    let (watch_b, rx_b) = live("w2", &b, None, "B");
    registry.set_watch(&key(1, "main"), a.clone(), watch_a);
    registry.set_watch(&key(2, "doc-b"), b.clone(), watch_b);

    rewrite_atomically(&b, &doc_with("only-b"));
    let (tag, hash) = rx_b
        .recv_timeout(Duration::from_secs(5))
        .expect("B hears its rewrite");
    assert_eq!(tag, "B");
    assert_eq!(hash, excal_core::hash(&doc_with("only-b")));
    assert!(
        rx_a.recv_timeout(Duration::from_millis(600)).is_err(),
        "A must stay quiet"
    );
    assert_eq!(fs::read_to_string(&a).expect("read a"), DOC);
}

#[test]
fn a_released_window_stops_hearing_its_file() {
    let dir = tempdir().expect("tempdir");
    let a = file(&dir, "a.excalidraw");
    let registry: Registry<u32> = Registry::default();
    let w = key(3, "doc-a");
    let (watch_a, rx_a) = live("w1", &a, None, "A");
    registry.set_watch(&w, a.clone(), watch_a);
    drop(registry.release(w.id));
    rewrite_atomically(&a, &doc_with("after-close"));
    assert!(rx_a.recv_timeout(Duration::from_millis(600)).is_err());
    assert_eq!(registry.len(), 0);
}

#[test]
fn holder_of_finds_the_live_window_holding_a_document() {
    let registry: Registry<u32> = Registry::default();
    let a = PathBuf::from("/tmp/a.excalidraw");
    registry.claim(&key(1, "main"), a.clone());
    registry.claim(&key(2, "doc-b"), PathBuf::from("/tmp/b.excalidraw"));
    assert_eq!(registry.holder_of(&a, |_| true), Some(key(1, "main")));
    assert_eq!(registry.holder_of(&a, |k| k.label != "main"), None);
    assert_eq!(
        registry.holder_of(Path::new("/tmp/c.excalidraw"), |_| true),
        None
    );
}

#[test]
fn prune_drops_dead_windows_and_their_watchers() {
    let dir = tempdir().expect("tempdir");
    let a = file(&dir, "a.excalidraw");
    let registry: Registry<u32> = Registry::default();
    let (watch_a, _rx) = live("w1", &a, None, "A");
    registry.set_watch(&key(1, "main"), a, watch_a);
    registry.touch(&key(2, "doc-b"), 2);
    let released = registry.prune(|k| k.label == "doc-b");
    assert_eq!(released.len(), 1);
    assert!(released[0].watch.is_some());
    assert_eq!(registry.len(), 1);
}

#[test]
fn live_handle_prefers_the_caller_then_any_live_window() {
    let registry: Registry<u32> = Registry::default();
    registry.touch(&key(1, "main"), 1);
    registry.touch(&key(2, "doc-b"), 2);
    assert_eq!(registry.live_handle(key(2, "").id, |_| true), Some(2));
    assert_eq!(
        registry.live_handle(key(1, "").id, |k| k.label != "main"),
        Some(2)
    );
    assert_eq!(registry.live_handle(key(1, "").id, |_| false), None);
}

#[test]
fn labels_and_watch_ids_are_unique() {
    let registry: Registry<u32> = Registry::default();
    assert_ne!(registry.allocate_watch_id(), registry.allocate_watch_id());
    assert_ne!(
        registry.allocate_label("doc-x"),
        registry.allocate_label("doc-x")
    );
}

#[test]
fn a_window_that_saved_as_no_longer_holds_its_first_document() {
    let registry: Registry<u32> = Registry::default();
    let x = PathBuf::from("/tmp/x.excalidraw");
    let y = PathBuf::from("/tmp/y.excalidraw");
    let w = key(2, "doc-1");
    registry.claim(&w, x.clone());
    registry.claim(&w, y.clone());
    assert_eq!(registry.holder_of(&x, |_| true), None);
    assert_eq!(registry.holder_of(&y, |_| true), Some(w));
}

#[test]
fn only_one_open_of_a_document_runs_at_a_time() {
    let registry: Registry<u32> = Registry::default();
    let x = PathBuf::from("/tmp/x.excalidraw");
    let first = registry.begin_opening(&x).expect("first open runs");
    assert!(
        registry.begin_opening(&x).is_none(),
        "second open waits for the first"
    );
    assert!(registry
        .begin_opening(Path::new("/tmp/other.excalidraw"))
        .is_some());
    drop(first);
    assert!(
        registry.begin_opening(&x).is_some(),
        "free again once the first is done"
    );
}

#[test]
fn watch_with_stale_known_hash_reports_existing_disk_change() {
    let dir = tempdir().expect("tempdir");
    let a = file(&dir, "a.excalidraw");
    let (_watch, rx) = live("w1", &a, Some("stale-hash"), "A");
    let (tag, hash) = rx
        .recv_timeout(Duration::from_secs(5))
        .expect("stale known_hash triggers immediate notification");
    assert_eq!(tag, "A");
    assert_eq!(hash, excal_core::hash(DOC));
}

#[test]
fn module_exposes_snake_and_camel_close_commands() {
    let debug = format!("{:?}", crate::modules());
    for name in [
        "\"watch\"",
        "\"close_ready\"",
        "\"close_veto\"",
        "\"close_force\"",
        "\"closeReady\"",
        "\"closeVeto\"",
        "\"closeForce\"",
    ] {
        assert!(debug.contains(name), "expected command {name} in {debug}");
    }
}
