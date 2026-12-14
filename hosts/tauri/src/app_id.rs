//! The window's Wayland app_id.
//!
//! GNOME pairs a window with its launcher by the Wayland app_id: it must equal
//! the .desktop file ID (`dev.excal.app`) or its `StartupWMClass`, or the dock
//! shows a generic icon and does not group the window under excal.
//!
//! GTK sends `g_get_prgname()` as the app_id when no GApplication ID is
//! registered. Tauri registers one only with `app.enableGTKAppId`, which also
//! makes GTK single-instance over D-Bus: a second launch would hand over to
//! the first process, which breaks this host's one-process-per-file model
//! (`openWindow` spawns a process). Without either, the app_id is the
//! executable's file name (`excal` once installed), which matches no
//! .desktop file. So the host sets the GLib program name to the bundle
//! identifier before GTK starts.

/// Set the GLib program name, and with it the Wayland app_id (and the X11
/// WM_CLASS instance), to `identifier`. Call before Tauri initializes GTK.
#[cfg(target_os = "linux")]
pub fn set_gtk_program_name(identifier: &str) {
    glib::set_prgname(Some(identifier));
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    fn manifest_file(relative: &str) -> String {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
    }

    fn tauri_identifier() -> String {
        let conf: serde_json::Value =
            serde_json::from_str(&manifest_file("tauri.conf.json")).unwrap();
        conf["identifier"]
            .as_str()
            .expect("identifier in tauri.conf.json")
            .to_owned()
    }

    fn desktop_key(desktop: &str, key: &str) -> Option<String> {
        desktop
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{key}=")).map(str::to_owned))
    }

    #[test]
    fn identifier_matches_the_installed_desktop_file() {
        let identifier = tauri_identifier();
        let desktop_path = format!("../../desktop/{identifier}.desktop");
        let desktop = manifest_file(&desktop_path);
        assert_eq!(
            desktop_key(&desktop, "StartupWMClass").as_deref(),
            Some(identifier.as_str())
        );
    }

    #[test]
    fn desktop_exec_passes_files_after_double_dash() {
        // The host reads the first argument after "--" as the file
        // (paths::parse_initial_path); the launcher must pass it that way.
        let desktop = manifest_file("../../desktop/dev.excal.app.desktop");
        assert_eq!(
            desktop_key(&desktop, "Exec").as_deref(),
            Some("excal -- %F")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn sets_the_glib_program_name_to_the_identifier() {
        let identifier = tauri_identifier();
        super::set_gtk_program_name(&identifier);
        assert_eq!(glib::prgname().as_deref(), Some(identifier.as_str()));
    }
}
