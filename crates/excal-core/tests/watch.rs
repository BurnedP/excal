use std::fs;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use excal_core::{hash, save, watch, FileDoc};
use tempfile::{tempdir, NamedTempFile};

const EVENT_TIMEOUT: Duration = Duration::from_secs(2);
const QUIET_WINDOW: Duration = Duration::from_millis(450);

fn fixture(source: &str) -> String {
    format!(
        r#"{{"type":"excalidraw","version":2,"source":"{source}","elements":[],"appState":{{}},"files":{{}}}}"#
    )
}

#[test]
fn watch_plain_overwrite_fires_once() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("plain.excalidraw");
    fs::write(&path, fixture("v1")).expect("write v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    let v2 = fixture("v2");
    fs::write(&path, &v2).expect("write v2");

    let doc = rx.recv_timeout(EVENT_TIMEOUT).expect("receive change");
    assert_eq!(doc.path, path);
    assert_eq!(doc.contents, v2);
    assert_eq!(doc.hash, hash(&v2));

    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "expected only one event"
    );
}

#[test]
fn watch_atomic_replace_fires_once() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("atomic.excalidraw");
    fs::write(&path, fixture("v1")).expect("write v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    let v2 = fixture("v2-atomic");
    let mut tmp = NamedTempFile::new_in(dir.path()).expect("temp file");
    std::io::Write::write_all(&mut tmp, v2.as_bytes()).expect("write tmp");
    tmp.persist(&path).expect("atomic rename");

    let doc = rx
        .recv_timeout(EVENT_TIMEOUT)
        .expect("receive atomic change");
    assert_eq!(doc.contents, v2);
    assert_eq!(doc.hash, hash(&v2));

    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "expected only one event after atomic replace"
    );
}

#[test]
fn watch_identical_content_does_not_fire() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("same.excalidraw");
    let body = fixture("unchanged");
    fs::write(&path, &body).expect("write initial");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    fs::write(&path, &body).expect("rewrite identical");

    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "identical content should not emit an event"
    );
}

#[test]
fn watch_two_rapid_writes_fire_once_with_final_content() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("rapid.excalidraw");
    fs::write(&path, fixture("v0")).expect("write v0");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    let v1 = fixture("rapid-1");
    let v2 = fixture("rapid-2");
    fs::write(&path, &v1).expect("write v1");
    thread::sleep(Duration::from_millis(40));
    fs::write(&path, &v2).expect("write v2");

    let doc = rx
        .recv_timeout(EVENT_TIMEOUT)
        .expect("receive final change");
    assert_eq!(doc.contents, v2);
    assert_eq!(doc.hash, hash(&v2));

    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "rapid writes should coalesce into a single event"
    );
}

#[test]
fn watch_after_own_save_emits_saved_hash() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("self-save.excalidraw");
    let initial = save(&path, &fixture("v1"), None).expect("save v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    let saved = save(&path, &fixture("v2"), Some(&initial.hash)).expect("save v2");

    let seen = rx.recv_timeout(EVENT_TIMEOUT).expect("receive save event");
    assert_eq!(seen.hash, saved.hash);
    assert_eq!(seen.contents, saved.contents);
}

#[test]
fn watch_drop_stops_events() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("drop.excalidraw");
    fs::write(&path, fixture("v1")).expect("write v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    drop(watcher);

    fs::write(&path, fixture("v2")).expect("write after drop");

    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "no events should arrive after dropping Watcher"
    );
}

#[test]
fn watch_skips_unparseable_intermediate_state_and_recovers() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("partial.excalidraw");
    fs::write(&path, fixture("v1")).expect("write v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    fs::write(&path, r#"{"type":"excalidraw","elements":["#).expect("write truncated json");
    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "unparseable state should not fire"
    );

    let recovered = fixture("recovered");
    fs::write(&path, &recovered).expect("write valid json");
    let doc = rx
        .recv_timeout(EVENT_TIMEOUT)
        .expect("receive recovered doc");
    assert_eq!(doc.contents, recovered);
}

#[test]
fn watch_delete_does_not_fire_and_recreate_fires() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("recreate.excalidraw");
    fs::write(&path, fixture("v1")).expect("write v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    fs::remove_file(&path).expect("delete file");
    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "deleting the file should not emit an event"
    );

    let recreated = fixture("v2-recreated");
    fs::write(&path, &recreated).expect("recreate file");
    let doc = rx
        .recv_timeout(EVENT_TIMEOUT)
        .expect("receive recreated doc");
    assert_eq!(doc.contents, recreated);
}

#[test]
fn watch_ignores_other_files_in_parent_directory() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("target.excalidraw");
    let sibling = dir.path().join("other.excalidraw");
    fs::write(&path, fixture("v1")).expect("write target");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    fs::write(&sibling, fixture("sibling-v1")).expect("write sibling");
    assert!(
        rx.recv_timeout(QUIET_WINDOW).is_err(),
        "sibling file writes must not trigger target watcher"
    );
}

#[test]
fn watch_survives_consecutive_atomic_replaces() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("multi-atomic.excalidraw");
    fs::write(&path, fixture("v1")).expect("write v1");

    let (tx, rx) = mpsc::channel::<FileDoc>();
    let _watcher = watch(&path, move |doc| {
        let _ = tx.send(doc);
    })
    .expect("start watch");

    for label in ["v2", "v3"] {
        let body = fixture(label);
        let mut tmp = NamedTempFile::new_in(dir.path()).expect("temp file");
        std::io::Write::write_all(&mut tmp, body.as_bytes()).expect("write tmp");
        tmp.persist(&path).expect("atomic rename");

        let doc = rx.recv_timeout(EVENT_TIMEOUT).expect("receive replace");
        assert_eq!(doc.contents, body);
    }
}

#[test]
fn watch_missing_parent_returns_not_found() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("nonexistent-dir").join("doc.excalidraw");

    let err = watch(&path, |_| {}).err().expect("expected error");
    assert!(matches!(err, excal_core::CoreError::NotFound(_)));
}
