//! After a headless mutation, nudge the running GUI so it reloads storage.

use std::process::Stdio;

use crate::lifecycle::CLI_STORAGE_CHANGED_ARG;

/// Best-effort: if SwitchHosts is already running, its single-instance handler
/// receives the marker arg and refreshes the open window/tray.
pub fn notify_gui_storage_changed() {
    if spawn_bundled_gui().is_ok() {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .args(["-a", "SwitchHosts", "--args", CLI_STORAGE_CHANGED_ARG])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
}

fn spawn_bundled_gui() -> Result<(), ()> {
    let current = std::env::current_exe().map_err(|_| ())?;
    let dir = current.parent().ok_or(())?;
    let gui_name = if cfg!(windows) {
        "SwitchHosts.exe"
    } else {
        "SwitchHosts"
    };
    let gui = dir.join(gui_name);
    if gui == current || !gui.is_file() {
        return Err(());
    }
    std::process::Command::new(&gui)
        .arg(CLI_STORAGE_CHANGED_ARG)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ())?;
    Ok(())
}