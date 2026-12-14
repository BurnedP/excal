//! WebKitGTK environment defaults, applied before GTK and WebKit start.
//!
//! WebKitGTK's DMA-BUF renderer often draws a blank window on NVIDIA's
//! proprietary driver under Wayland, so the host turns it off there. On other
//! GPUs it stays on: on zenbook (Intel Iris Xe, Mesa, scale 2) turning it off
//! makes pointer-to-frame about 6 times slower (docs/zenbook-tauri.md).
//! An explicit `WEBKIT_DISABLE_DMABUF_RENDERER` in the environment always wins.

use std::path::Path;

pub const DMABUF_VAR: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// True when NVIDIA's proprietary kernel driver is loaded on the system
/// whose filesystem root is `root` (`/` outside tests).
pub fn nvidia_driver_loaded(root: &Path) -> bool {
    root.join("proc/driver/nvidia/version").exists() || root.join("sys/module/nvidia").exists()
}

/// Whether the host should set `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
pub fn should_disable_dmabuf(var_already_set: bool, nvidia: bool) -> bool {
    !var_already_set && nvidia
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn no_nvidia_markers_means_no_nvidia() {
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("sys/module/i915")).unwrap();
        assert!(!nvidia_driver_loaded(root.path()));
    }

    #[test]
    fn proc_driver_nvidia_means_nvidia() {
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("proc/driver/nvidia")).unwrap();
        fs::write(
            root.path().join("proc/driver/nvidia/version"),
            "NVRM version",
        )
        .unwrap();
        assert!(nvidia_driver_loaded(root.path()));
    }

    #[test]
    fn sys_module_nvidia_means_nvidia() {
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("sys/module/nvidia")).unwrap();
        assert!(nvidia_driver_loaded(root.path()));
    }

    #[test]
    fn disables_dmabuf_only_on_nvidia_without_an_explicit_choice() {
        assert!(should_disable_dmabuf(false, true));
        assert!(!should_disable_dmabuf(false, false));
        assert!(!should_disable_dmabuf(true, true));
        assert!(!should_disable_dmabuf(true, false));
    }
}
