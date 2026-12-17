use std::fs;
use std::path::{Path, PathBuf};

use excal_core::{hash, open, save, CoreError, FileDoc};
use serde_json::Value;
use tempfile::tempdir;

fn fixture(source: &str) -> String {
    format!(
        r#"{{"type":"excalidraw","version":2,"source":"{source}","elements":[],"appState":{{}},"files":{{}}}}"#
    )
}

fn dir_entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read_dir")
        .map(|entry| {
            entry
                .expect("dir entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn hash_matches_sha256_lowercase_hex() {
    assert_eq!(
        hash("hello"),
        "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    );
}

#[test]
fn file_doc_serializes_with_camel_case_fields() {
    let doc = FileDoc {
        path: PathBuf::from("/tmp/example.excalidraw"),
        contents: fixture("v1"),
        hash: hash(&fixture("v1")),
        mtime_ms: 1_700_000_000_123,
    };

    let value: Value = serde_json::to_value(&doc).expect("serialize FileDoc");
    assert_eq!(value["path"], "/tmp/example.excalidraw");
    assert_eq!(value["contents"], doc.contents);
    assert_eq!(value["hash"], doc.hash);
    assert_eq!(value["mtimeMs"], 1_700_000_000_123_u64);
    assert!(value.get("mtime_ms").is_none());
}

#[test]
fn core_error_serializes_wire_format() {
    let not_found = serde_json::to_value(CoreError::NotFound(PathBuf::from("/missing.excalidraw")))
        .expect("serialize NotFound");
    assert_eq!(not_found["kind"], "NotFound");
    assert!(not_found["message"].as_str().is_some_and(|m| !m.is_empty()));
    assert!(not_found.get("disk").is_none());

    let invalid = serde_json::to_value(CoreError::Invalid("bad json".into())).expect("Invalid");
    assert_eq!(invalid["kind"], "Invalid");
    assert!(invalid.get("disk").is_none());

    let io_err = serde_json::to_value(CoreError::Io(std::io::Error::other("boom"))).expect("Io");
    assert_eq!(io_err["kind"], "Io");
    assert!(io_err.get("disk").is_none());

    let disk = FileDoc {
        path: PathBuf::from("/tmp/doc.excalidraw"),
        contents: fixture("disk"),
        hash: hash(&fixture("disk")),
        mtime_ms: 42,
    };
    let conflict = serde_json::to_value(CoreError::Conflict { disk: disk.clone() })
        .expect("serialize Conflict");
    assert_eq!(conflict["kind"], "Conflict");
    assert_eq!(conflict["disk"]["hash"], disk.hash);
    assert_eq!(conflict["disk"]["mtimeMs"], 42);
}

#[test]
fn open_valid_document() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("diagram.excalidraw");
    let body = fixture("open-ok");
    fs::write(&path, &body).expect("write fixture");

    let doc = open(&path).expect("open valid doc");
    assert_eq!(doc.path, path);
    assert_eq!(doc.contents, body);
    assert_eq!(doc.hash, hash(&body));
    assert!(doc.mtime_ms > 0);
}

#[test]
fn open_not_found() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("missing.excalidraw");

    let err = open(&path).expect_err("expected NotFound");
    assert!(matches!(err, CoreError::NotFound(p) if p == path));
}

#[test]
fn open_invalid_json() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("broken.excalidraw");
    fs::write(&path, "{not valid json").expect("write broken json");

    let err = open(&path).expect_err("expected Invalid");
    assert!(matches!(err, CoreError::Invalid(_)));
}

#[test]
fn open_invalid_utf8_returns_invalid() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("binary.excalidraw");
    fs::write(&path, [0xff, 0xfe, 0x00]).expect("write binary");

    let err = open(&path).expect_err("expected Invalid");
    assert!(matches!(err, CoreError::Invalid(_)));
}

#[test]
fn open_wrong_type_or_non_object() {
    let dir = tempdir().expect("tempdir");

    let wrong_type = dir.path().join("wrong-type.excalidraw");
    fs::write(&wrong_type, r#"{"type":"other","elements":[]}"#).expect("write wrong type");
    assert!(matches!(open(&wrong_type), Err(CoreError::Invalid(_))));

    let missing_type = dir.path().join("missing-type.excalidraw");
    fs::write(&missing_type, r#"{"elements":[]}"#).expect("write missing type");
    assert!(matches!(open(&missing_type), Err(CoreError::Invalid(_))));

    let array_json = dir.path().join("array.excalidraw");
    fs::write(&array_json, r#"[1, 2, 3]"#).expect("write array");
    assert!(matches!(open(&array_json), Err(CoreError::Invalid(_))));
}

#[test]
fn save_new_file_and_leaves_no_temp_files() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("new.excalidraw");
    let body = fixture("new");

    let doc = save(&path, &body, None).expect("save new file");
    assert_eq!(doc.path, path);
    assert_eq!(doc.contents, body);
    assert_eq!(doc.hash, hash(&body));
    assert!(doc.mtime_ms > 0);
    assert_eq!(fs::read_to_string(&path).expect("read saved"), body);
    assert_eq!(dir_entries(dir.path()), vec!["new.excalidraw"]);
}

#[test]
fn save_overwrite_with_matching_expected_hash() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("doc.excalidraw");
    let v1 = fixture("v1");
    let v2 = fixture("v2");

    let first = save(&path, &v1, None).expect("save v1");
    let second = save(&path, &v2, Some(&first.hash)).expect("save v2");

    assert_eq!(second.contents, v2);
    assert_eq!(second.hash, hash(&v2));
    assert_eq!(fs::read_to_string(&path).expect("read v2"), v2);
    assert_eq!(dir_entries(dir.path()), vec!["doc.excalidraw"]);
}

#[test]
fn save_conflict_when_expected_hash_differs_leaves_file_untouched() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("doc.excalidraw");
    let on_disk = fixture("external-edit");
    let stale_hash = hash(&fixture("stale"));
    let mine = fixture("my-edit");

    fs::write(&path, &on_disk).expect("write disk version");

    let err = save(&path, &mine, Some(&stale_hash)).expect_err("expected Conflict");
    match err {
        CoreError::Conflict { disk } => {
            assert_eq!(disk.path, path);
            assert_eq!(disk.contents, on_disk);
            assert_eq!(disk.hash, hash(&on_disk));
        }
        other => panic!("expected Conflict, got {other:?}"),
    }

    assert_eq!(fs::read_to_string(&path).expect("read untouched"), on_disk);
    assert_eq!(dir_entries(dir.path()), vec!["doc.excalidraw"]);
}

#[test]
fn save_with_none_expected_hash_overwrites_without_check() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("doc.excalidraw");
    fs::write(&path, fixture("old")).expect("write old");

    let replacement = fixture("forced");
    let doc = save(&path, &replacement, None).expect("forced save");
    assert_eq!(doc.contents, replacement);
    assert_eq!(fs::read_to_string(&path).expect("read forced"), replacement);
}

#[test]
fn save_rejects_invalid_contents_and_preserves_original() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("doc.excalidraw");
    let original = fixture("good");
    fs::write(&path, &original).expect("write original");

    let err = save(&path, r#"{"type":"not-excalidraw"}"#, None).expect_err("expected Invalid");
    assert!(matches!(err, CoreError::Invalid(_)));

    assert_eq!(fs::read_to_string(&path).expect("read original"), original);
    assert_eq!(dir_entries(dir.path()), vec!["doc.excalidraw"]);
}

#[cfg(unix)]
#[test]
fn save_new_file_has_0644_permissions() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("fresh.excalidraw");

    save(&path, &fixture("fresh"), None).expect("save fresh file");

    let mode = fs::metadata(&path).expect("metadata").permissions().mode() & 0o777;
    assert_eq!(mode, 0o644);
}

#[cfg(unix)]
#[test]
fn save_preserves_unix_file_permissions() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("secret.excalidraw");
    let v1 = fixture("v1");
    let v2 = fixture("v2");

    fs::write(&path, &v1).expect("write v1");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("chmod 600");

    save(&path, &v2, Some(&hash(&v1))).expect("save v2");

    let mode = fs::metadata(&path).expect("metadata").permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    assert_eq!(dir_entries(dir.path()), vec!["secret.excalidraw"]);
}

#[cfg(unix)]
#[test]
fn save_through_symlink_updates_target_and_preserves_symlink() {
    use std::os::unix::fs::{symlink, PermissionsExt};

    let target_dir = tempdir().expect("target tempdir");
    let link_dir = tempdir().expect("link tempdir");
    let real_path = target_dir.path().join("real.excalidraw");
    let link_path = link_dir.path().join("link.excalidraw");

    let v1 = fixture("v1");
    let v2 = fixture("v2");
    fs::write(&real_path, &v1).expect("write target");
    fs::set_permissions(&real_path, fs::Permissions::from_mode(0o600)).expect("chmod 600");
    symlink(&real_path, &link_path).expect("create symlink");

    let doc = save(&link_path, &v2, Some(&hash(&v1))).expect("save through symlink");

    assert_eq!(doc.path, link_path);
    assert_eq!(doc.contents, v2);
    assert_eq!(doc.hash, hash(&v2));
    assert!(
        fs::symlink_metadata(&link_path)
            .expect("symlink metadata")
            .file_type()
            .is_symlink(),
        "link must remain a symlink"
    );
    assert_eq!(fs::read_to_string(&real_path).expect("read target"), v2);
    let mode = fs::metadata(&real_path)
        .expect("target metadata")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(mode, 0o600);
    assert_eq!(dir_entries(target_dir.path()), vec!["real.excalidraw"]);
    assert_eq!(dir_entries(link_dir.path()), vec!["link.excalidraw"]);
}

#[test]
fn save_persist_failure_leaves_no_temp_files() {
    let dir = tempdir().expect("tempdir");
    let target_dir = dir.path().join("already-a-dir.excalidraw");
    fs::create_dir(&target_dir).expect("create target dir");

    let err = save(&target_dir, &fixture("v1"), None).expect_err("persist onto dir must fail");
    assert!(matches!(err, CoreError::Io(_)));
    assert_eq!(dir_entries(dir.path()), vec!["already-a-dir.excalidraw"]);
}

#[test]
fn save_missing_file_with_expected_hash_returns_not_found() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("deleted.excalidraw");
    let expected = hash(&fixture("v1"));

    let err = save(&path, &fixture("v2"), Some(&expected)).expect_err("expected NotFound");
    assert!(matches!(err, CoreError::NotFound(p) if p == path));
    assert!(!path.exists(), "missing file must not be recreated");
    assert!(dir_entries(dir.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn save_readonly_file_returns_permission_denied() {
    use std::io::ErrorKind;
    use std::os::unix::fs::PermissionsExt;

    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("readonly.excalidraw");
    let original = fixture("locked");
    fs::write(&path, &original).expect("write original");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).expect("chmod 444");

    for expected in [Some(hash(&original)), None] {
        let err = save(&path, &fixture("edit"), expected.as_deref())
            .expect_err("expected PermissionDenied");
        match err {
            CoreError::Io(io_err) => {
                assert_eq!(io_err.kind(), ErrorKind::PermissionDenied);
                assert_eq!(io_err.to_string(), "file is read-only");
            }
            other => panic!("expected Io(PermissionDenied), got {other:?}"),
        }
    }

    assert_eq!(fs::read_to_string(&path).expect("read original"), original);
    assert_eq!(dir_entries(dir.path()), vec!["readonly.excalidraw"]);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).expect("restore writable");
}

#[cfg(windows)]
#[test]
fn save_readonly_attribute_file_returns_permission_denied() {
    use std::io::ErrorKind;

    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("readonly.excalidraw");
    let original = fixture("locked");
    fs::write(&path, &original).expect("write original");
    let mut perms = fs::metadata(&path).expect("metadata").permissions();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms.clone()).expect("set read-only attribute");

    for expected in [Some(hash(&original)), None] {
        let err = save(&path, &fixture("edit"), expected.as_deref())
            .expect_err("expected PermissionDenied");
        match err {
            CoreError::Io(io_err) => {
                assert_eq!(io_err.kind(), ErrorKind::PermissionDenied);
                assert_eq!(io_err.to_string(), "file is read-only");
            }
            other => panic!("expected Io(PermissionDenied), got {other:?}"),
        }
    }

    assert_eq!(fs::read_to_string(&path).expect("read original"), original);
    assert_eq!(dir_entries(dir.path()), vec!["readonly.excalidraw"]);
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(&path, perms).expect("restore writable");
}

#[cfg(unix)]
#[test]
fn save_through_symlink_to_readonly_target_returns_permission_denied() {
    use std::io::ErrorKind;
    use std::os::unix::fs::{symlink, PermissionsExt};

    let target_dir = tempdir().expect("target tempdir");
    let link_dir = tempdir().expect("link tempdir");
    let real_path = target_dir.path().join("readonly.excalidraw");
    let link_path = link_dir.path().join("link.excalidraw");

    let original = fixture("locked");
    fs::write(&real_path, &original).expect("write original");
    fs::set_permissions(&real_path, fs::Permissions::from_mode(0o444)).expect("chmod 444");
    symlink(&real_path, &link_path).expect("create symlink");

    let err = save(&link_path, &fixture("edit"), Some(&hash(&original)))
        .expect_err("expected PermissionDenied");
    match err {
        CoreError::Io(io_err) => {
            assert_eq!(io_err.kind(), ErrorKind::PermissionDenied);
            assert_eq!(io_err.to_string(), "file is read-only");
        }
        other => panic!("expected Io(PermissionDenied), got {other:?}"),
    }

    assert_eq!(
        fs::read_to_string(&real_path).expect("read target"),
        original
    );
    assert_eq!(dir_entries(target_dir.path()), vec!["readonly.excalidraw"]);
    fs::set_permissions(&real_path, fs::Permissions::from_mode(0o644)).expect("restore writable");
}

#[test]
fn save_non_utf8_disk_file_returns_invalid_instead_of_conflict() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("corrupt.excalidraw");
    let raw = [0xff_u8, 0xfe, 0x00, 0x80];
    fs::write(&path, raw).expect("write non-utf8");

    let open_err = open(&path).expect_err("open must reject non-utf8");
    assert!(matches!(
        open_err,
        CoreError::Invalid(msg) if msg == "file is not valid UTF-8"
    ));

    let err = save(&path, &fixture("mine"), Some(&hash(&fixture("old"))))
        .expect_err("save must reject non-utf8 disk file");
    assert!(
        matches!(err, CoreError::Invalid(ref msg) if msg == "file is not valid UTF-8"),
        "expected Invalid(\"file is not valid UTF-8\"), got {err:?}"
    );
    assert_eq!(fs::read(&path).expect("read raw"), raw);
    assert_eq!(dir_entries(dir.path()), vec!["corrupt.excalidraw"]);
}
