//! Watch the v5 data directory for changes made outside this process (CLI,
//! manual edits) and broadcast the same reload events the renderer already
//! handles when the in-app backend mutates storage.

use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::storage::{config::AppConfig, AppState, V5Paths};
use crate::tray;
use crate::http_api;

const DEBOUNCE: Duration = Duration::from_millis(300);

fn should_publish(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
    )
}

fn is_relevant_path(path: &Path, paths: &V5Paths) -> bool {
    path == paths.manifest_file
        || path == paths.trashcan_file
        || path == paths.config_file
        || path.starts_with(&paths.entries_dir)
        || path.starts_with(&paths.histories_dir)
}

fn publish_reload<R: Runtime>(app: &AppHandle<R>, paths: &V5Paths) {
    if let Some(state) = app.try_state::<AppState>() {
        let state = state.inner();
        *state.config.lock().expect("config mutex poisoned") =
            AppConfig::load(&paths.config_file);
        if let Ok(manifest) = state.read_manifest() {
            for node in http_api::flatten_manifest(&manifest.root) {
                let Some(id) = node.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                let on = node.get("on").and_then(|v| v.as_bool()).unwrap_or(false);
                let _ = app.emit(
                    "set_hosts_on_status",
                    json!({ "_args": [id, on] }),
                );
            }
        }
        if let Err(error) = tray::refresh_title(app, state) {
            log::warn!("failed to refresh tray title after external storage change: {error}");
        }
        let _ = app.emit("config_updated", json!({ "_args": [] }));
    }
    let _ = app.emit("reload_list", json!({ "_args": [] }));
    let _ = app.emit("tray_list_updated", json!({ "_args": [] }));
    let _ = app.emit("system_hosts_updated", json!({ "_args": [] }));
    log::info!(
        "external storage change under {}; reloaded UI views",
        paths.root.display()
    );
}

/// Ask the running GUI process to reload list/tray/system views (single-instance ping).
pub fn request_reload<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let paths = state.inner().paths.clone();
    let app_on_main = app.clone();
    let app_for_callback = app.clone();
    let _ = app_on_main.run_on_main_thread(move || publish_reload(&app_for_callback, &paths));
}

/// Start a background watcher for the active data directory. No-op when paths
/// are missing (e.g. early test harness). Errors are logged; startup continues.
pub fn start<R: Runtime>(app: AppHandle<R>, paths: V5Paths) {
    if !paths.root.is_dir() {
        return;
    }

    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel();
        let mut watcher = match RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            notify::Config::default(),
        ) {
            Ok(w) => w,
            Err(error) => {
                log::warn!("storage watch unavailable: {error}");
                return;
            }
        };

        for file in [
            &paths.manifest_file,
            &paths.trashcan_file,
            &paths.config_file,
        ] {
            if file.is_file() {
                if let Err(error) = watcher.watch(file, RecursiveMode::NonRecursive) {
                    log::warn!("cannot watch {}: {error}", file.display());
                }
            }
        }
        for (path, recursive) in [
            (&paths.root, RecursiveMode::NonRecursive),
            (&paths.entries_dir, RecursiveMode::Recursive),
            (&paths.internal, RecursiveMode::Recursive),
            (&paths.histories_dir, RecursiveMode::Recursive),
        ] {
            if path.is_dir() {
                if let Err(error) = watcher.watch(path, recursive) {
                    log::warn!("cannot watch {}: {error}", path.display());
                }
            }
        }

        loop {
            let Ok(Ok(event)) = rx.recv() else {
                break;
            };
            if !event.paths.iter().any(|p| is_relevant_path(p, &paths)) || !should_publish(&event.kind)
            {
                continue;
            }

            let deadline = Instant::now() + DEBOUNCE;
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                match rx.recv_timeout(remaining) {
                    Ok(Ok(ev))
                        if ev.paths.iter().any(|p| is_relevant_path(p, &paths))
                            && should_publish(&ev.kind) => {}
                    Ok(_) => {}
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }

            let app_on_main = app.clone();
            let app_for_callback = app.clone();
            let paths = paths.clone();
            let _ = app_on_main.run_on_main_thread(move || publish_reload(&app_for_callback, &paths));
        }
    });
}