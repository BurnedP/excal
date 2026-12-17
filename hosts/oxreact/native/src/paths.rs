//! Path helpers: the identity of a document (to find the window that holds
//! it), window labels, and the page URL a new window opens.

use std::path::{Component, Path, PathBuf};

/// Resolve `input` against `cwd` when relative, then drop `.` and `..`
/// lexically. The target does not need to exist.
pub fn absolute(input: &Path, cwd: &Path) -> PathBuf {
    let joined = if input.is_absolute() {
        input.to_path_buf()
    } else {
        cwd.join(input)
    };
    normalize_lexical(&joined)
}

pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(Component::RootDir);
                }
            }
            other => out.push(other),
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

/// The key two windows compare to decide whether they hold the same file:
/// the canonical path when the file exists (symlinks resolved), else the
/// lexically normalized one. On Windows `dunce` drops the `\\?\` prefix that
/// `canonicalize` adds, so an existing file's key has the same shape as the
/// lexical key of a missing one; on Unix it is `fs::canonicalize`.
pub fn doc_key(path: &Path) -> PathBuf {
    let lexical = normalize_lexical(path);
    dunce::canonicalize(&lexical).unwrap_or(lexical)
}

/// A stable window label for a document. Oxreact refuses a second live
/// window with the same label, which closes the race between two launches
/// of the same file.
pub fn doc_label(key: &Path) -> String {
    let digest = excal_core::hash(&key.to_string_lossy());
    format!("doc-{}", &digest[..16])
}

/// The page URL of a new window. Secondary windows always carry a query so
/// the page can tell it is not the primary window, which reads argv instead.
pub fn window_url(path: Option<&Path>) -> String {
    match path {
        Some(path) => format!("/?path={}", percent_encode(&path.to_string_lossy())),
        None => "/?w=1".to_owned(),
    }
}

/// Percent-encode everything outside the unreserved set (and `/`).
pub fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn absolute_joins_relative_paths_and_drops_dot_segments() {
        let cwd = Path::new("/work/repo/sub");
        assert_eq!(
            absolute(Path::new("../diagrams/./a.excalidraw"), cwd),
            PathBuf::from("/work/repo/diagrams/a.excalidraw")
        );
        assert_eq!(
            absolute(Path::new("/tmp/./x/../b.excalidraw"), cwd),
            PathBuf::from("/tmp/b.excalidraw")
        );
    }

    #[cfg(unix)]
    #[test]
    fn doc_key_resolves_symlinks_so_two_names_of_one_file_match() {
        let dir = tempdir().expect("tempdir");
        let real = dir.path().join("real.excalidraw");
        std::fs::write(&real, "{}").expect("write");
        let link = dir.path().join("link.excalidraw");
        std::os::unix::fs::symlink(&real, &link).expect("symlink");
        assert_eq!(doc_key(&link), doc_key(&real));
        assert_eq!(doc_label(&doc_key(&link)), doc_label(&doc_key(&real)));
    }

    #[cfg(windows)]
    #[test]
    fn doc_key_on_windows_has_no_verbatim_prefix_and_ignores_case() {
        let dir = tempdir().expect("tempdir");
        let real = dir.path().join("Plan.excalidraw");
        std::fs::write(&real, "{}").expect("write");
        let key = doc_key(&real);
        assert!(
            !key.to_string_lossy().starts_with(r"\\?\"),
            "verbatim prefix leaked into {key:?}"
        );
        assert!(key.is_absolute());
        let other_case = dir.path().join("PLAN.EXCALIDRAW");
        assert_eq!(doc_key(&other_case), key);
        assert_eq!(doc_label(&doc_key(&other_case)), doc_label(&key));
    }

    #[cfg(windows)]
    #[test]
    fn absolute_keeps_the_drive_and_resolves_dot_segments() {
        assert_eq!(
            absolute(Path::new(r"..\b\.\c.excalidraw"), Path::new(r"C:\work\a")),
            PathBuf::from(r"C:\work\b\c.excalidraw")
        );
        assert_eq!(
            absolute(Path::new(r"D:\x\y.excalidraw"), Path::new(r"C:\work")),
            PathBuf::from(r"D:\x\y.excalidraw")
        );
    }

    #[cfg(windows)]
    #[test]
    fn window_url_encodes_windows_separators_and_drive_colon() {
        assert_eq!(
            window_url(Some(Path::new(r"C:\Users\u\my plan.excalidraw"))),
            "/?path=C%3A%5CUsers%5Cu%5Cmy%20plan.excalidraw"
        );
    }

    #[test]
    fn doc_key_of_a_missing_file_is_lexical() {
        assert_eq!(
            doc_key(Path::new("/nonexistent-excal/./a/../b.excalidraw")),
            PathBuf::from("/nonexistent-excal/b.excalidraw")
        );
    }

    #[test]
    fn doc_label_differs_per_file_and_is_stable() {
        let a = doc_label(Path::new("/tmp/a.excalidraw"));
        let b = doc_label(Path::new("/tmp/b.excalidraw"));
        assert_ne!(a, b);
        assert_eq!(a, doc_label(Path::new("/tmp/a.excalidraw")));
        assert_eq!(a.len(), "doc-".len() + 16);
    }

    #[test]
    fn window_url_encodes_the_path_and_marks_empty_windows() {
        assert_eq!(
            window_url(Some(Path::new("/home/u/my file#1.excalidraw"))),
            "/?path=/home/u/my%20file%231.excalidraw"
        );
        assert_eq!(
            window_url(Some(Path::new("/tmp/ñ.excalidraw"))),
            "/?path=/tmp/%C3%B1.excalidraw"
        );
        assert_eq!(window_url(None), "/?w=1");
    }
}
