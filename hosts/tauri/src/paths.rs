use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::path::{Component, Path, PathBuf};

/// Parse the first non-flag CLI argument and resolve it to a lexically normalized
/// absolute path relative to `cwd`.
///
/// Arguments starting with `-` are skipped as flags unless preceded by `--`,
/// after which the next argument is taken verbatim as the file path.
pub fn parse_initial_path<I, S>(args: I, cwd: &Path) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    let mut after_double_dash = false;
    // Skip argv[0] (executable path).
    for raw in args.into_iter().skip(1) {
        let arg: OsString = raw.into();
        if arg.is_empty() {
            continue;
        }
        if !after_double_dash {
            if arg == "--" {
                after_double_dash = true;
                continue;
            }
            if arg.to_str().is_some_and(|s| s.starts_with('-')) {
                continue;
            }
        }
        return Some(resolve_path(Path::new(&arg), cwd));
    }
    None
}

/// Resolve `input` against `cwd` when relative, then normalize `.` and `..`
/// lexically without requiring the target path to exist on disk.
pub fn resolve_path(input: &Path, cwd: &Path) -> PathBuf {
    let joined = if input.is_absolute() {
        input.to_path_buf()
    } else {
        cwd.join(input)
    };
    normalize_lexical(&joined)
}

pub fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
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

/// Determine the scratch directory:
/// `$XDG_DATA_HOME/excal/scratch` when `XDG_DATA_HOME` is an absolute path,
/// otherwise `$HOME/.local/share/excal/scratch`, falling back to `temp_dir()/excal/scratch`.
pub fn resolve_scratch_dir(xdg_data_home: Option<&OsStr>, home: Option<&OsStr>) -> PathBuf {
    if let Some(xdg) = xdg_data_home.filter(|v| !v.is_empty()) {
        let candidate = Path::new(xdg);
        if candidate.is_absolute() {
            return candidate.join("excal").join("scratch");
        }
    }
    if let Some(home_dir) = home.filter(|v| !v.is_empty()) {
        return Path::new(home_dir)
            .join(".local")
            .join("share")
            .join("excal")
            .join("scratch");
    }
    std::env::temp_dir().join("excal").join("scratch")
}

/// Pick the next unused scratch file path under `scratch_dir` for `timestamp`
/// (`YYYYMMDD-HHMMSS`), adding `-2`, `-3`, ... when the path already exists on
/// disk or was previously allocated by this process. Does not create the file.
pub fn next_scratch_path(
    scratch_dir: &Path,
    timestamp: &str,
    allocated: &mut HashSet<PathBuf>,
) -> PathBuf {
    let mut suffix: u32 = 1;
    loop {
        let filename = if suffix == 1 {
            format!("untitled-{timestamp}.excalidraw")
        } else {
            format!("untitled-{timestamp}-{suffix}.excalidraw")
        };
        let candidate = scratch_dir.join(filename);
        if !candidate.exists() && !allocated.contains(&candidate) {
            allocated.insert(candidate.clone());
            return candidate;
        }
        suffix += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn parse_initial_path_returns_none_without_file_args() {
        let cwd = Path::new("/work/repo");
        assert_eq!(parse_initial_path(["excal"], cwd), None);
        assert_eq!(parse_initial_path(["excal", "--verbose", "-d"], cwd), None);
        assert_eq!(parse_initial_path(["excal", "--"], cwd), None);
    }

    #[test]
    fn parse_initial_path_resolves_relative_and_normalizes() {
        let cwd = Path::new("/work/repo/sub");
        assert_eq!(
            parse_initial_path(["excal", "--flag", "../diagrams/./arch.excalidraw"], cwd),
            Some(PathBuf::from("/work/repo/diagrams/arch.excalidraw"))
        );
    }

    #[test]
    fn parse_initial_path_keeps_absolute_path() {
        let cwd = Path::new("/work/repo");
        assert_eq!(
            parse_initial_path(["excal", "/tmp/demo.excalidraw"], cwd),
            Some(PathBuf::from("/tmp/demo.excalidraw"))
        );
    }

    #[test]
    fn parse_initial_path_respects_double_dash_for_leading_hyphen() {
        let cwd = Path::new("/work/repo");
        assert_eq!(
            parse_initial_path(["excal", "--", "-sketch.excalidraw"], cwd),
            Some(PathBuf::from("/work/repo/-sketch.excalidraw"))
        );
    }

    #[test]
    fn resolve_scratch_dir_prefers_absolute_xdg_data_home() {
        let dir = resolve_scratch_dir(
            Some(OsStr::new("/custom/data")),
            Some(OsStr::new("/home/alice")),
        );
        assert_eq!(dir, PathBuf::from("/custom/data/excal/scratch"));
    }

    #[test]
    fn resolve_scratch_dir_ignores_relative_xdg_and_uses_home() {
        let dir = resolve_scratch_dir(
            Some(OsStr::new("relative/data")),
            Some(OsStr::new("/home/alice")),
        );
        assert_eq!(dir, PathBuf::from("/home/alice/.local/share/excal/scratch"));
    }

    #[test]
    fn resolve_scratch_dir_falls_back_to_home_when_xdg_unset_or_empty() {
        let dir = resolve_scratch_dir(Some(OsStr::new("")), Some(OsStr::new("/home/alice")));
        assert_eq!(dir, PathBuf::from("/home/alice/.local/share/excal/scratch"));
    }

    #[test]
    fn next_scratch_path_adds_numeric_suffix_on_disk_or_memory_collision() {
        let dir = tempdir().expect("tempdir");
        let existing = dir.path().join("untitled-20261213-160000.excalidraw");
        fs::write(&existing, "{}").expect("write existing");

        let mut allocated = HashSet::new();
        let first = next_scratch_path(dir.path(), "20261213-160000", &mut allocated);
        assert_eq!(
            first,
            dir.path().join("untitled-20261213-160000-2.excalidraw")
        );
        assert!(!first.exists(), "must not create the scratch file");

        let second = next_scratch_path(dir.path(), "20261213-160000", &mut allocated);
        assert_eq!(
            second,
            dir.path().join("untitled-20261213-160000-3.excalidraw")
        );
        assert!(!second.exists());
    }
}
