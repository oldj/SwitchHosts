//! System tray for the v5 main app.
//!
//! Phase 2.B.1 scope:
//!
//! - Tray icon present on every platform. macOS uses the template
//!   variant so the OS recolours it for light/dark menu bars.
//! - Right-click (or any-click on Linux) opens a context menu with a
//!   main-window item, a disabled version label, an optional macOS-only
//!   Dock toggle, and a quit item.
//! - On Linux, where that menu is the only interaction surface, it also
//!   lists every hosts entry as a check item for quick switching.
//! - Left-click on macOS/Windows shows the main window directly. The
//!   tray mini-window (`/tray` route) is deferred to P2.B.2.
//! - `update_tray_title` command (in commands.rs) walks the manifest
//!   and sets the tray title text on macOS, mirroring Electron's
//!   `show_title_on_tray` behaviour.
//!
//! Tray menu ids start with `tray-` so the global `on_menu_event`
//! handler in `lib.rs` can route them in the same dispatch table as
//! `popup_menu_item_*` events.

use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(target_os = "macos")]
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;
use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};
#[cfg(not(target_os = "macos"))]
use tauri::{Monitor, PhysicalPosition, Rect as TauriRect};

use crate::i18n::menu_labels;
use crate::lifecycle;
use crate::storage::{AppState, StorageError};

pub mod window;
pub use window::TRAY_WINDOW_LABEL;
use window::TRAY_WINDOW_MAX_HEIGHT;
#[cfg(not(target_os = "macos"))]
use window::TRAY_WINDOW_WIDTH;

#[cfg(target_os = "macos")]
type TrayAnchor = Option<window::panel::StatusItemAnchor>;
#[cfg(target_os = "macos")]
static MENU_WORK_AREA: Mutex<Option<objc2_foundation::NSRect>> = Mutex::new(None);
#[cfg(target_os = "macos")]
pub(crate) fn remember_menu_work_area(area: Option<objc2_foundation::NSRect>) {
    *MENU_WORK_AREA
        .lock()
        .expect("tray menu placement mutex poisoned") = area;
}
#[cfg(not(target_os = "macos"))]
type TrayAnchor = (PhysicalPosition<f64>, TauriRect);

// Use AppKit's named masks so pointer motion cannot accidentally become a
// dismissal event (NSEventType::MouseMoved is 5, OtherMouseDown is 25).
#[cfg(target_os = "macos")]
const TRAY_DISMISS_MOUSE_EVENTS: objc2_app_kit::NSEventMask = {
    use objc2_app_kit::NSEventMask;
    NSEventMask::LeftMouseDown
        .union(NSEventMask::RightMouseDown)
        .union(NSEventMask::OtherMouseDown)
};

pub const TRAY_ID: &str = "main-tray";

/// Click-toggle dedupe window, in milliseconds.
///
/// Some platforms can deliver a tray-window auto-hide before the tray
/// icon's click handler when the user clicks the icon while the mini
/// window is open. Without this dedupe, the auto-hide path hides the
/// window and the click handler immediately shows it again — turning a
/// "click to dismiss" into a no-op flicker. Recording the auto-hide
/// timestamp and skipping `show` when the click arrives within this
/// window gives us toggle semantics.
const TRAY_TOGGLE_DEDUPE_MS: u64 = 300;

/// macOS can deliver the status-item mouse-down to our global
/// click-outside monitor after the tray click handler has already
/// scheduled or shown the mini window. Suppress global auto-hide for a
/// very short window after an icon-triggered show so the opening click
/// can't immediately dismiss the window it just requested, while still
/// allowing an intentional outside click right after opening to close it.
#[cfg(target_os = "macos")]
const TRAY_GLOBAL_HIDE_SUPPRESS_AFTER_ICON_CLICK_MS: u64 = 150;

/// Windows/Linux dismiss the tray mini window from its `Focused(false)`
/// event. A freshly shown window briefly loses then regains focus while
/// the compositor settles — and because the triggering click lands on
/// the tray icon rather than the window, that settle can deliver a
/// spurious focus-loss the instant the window appears. When dismissal
/// only hid the window this was self-correcting (the next click re-
/// showed it), but now that dismissal *closes* (destroys) the window it
/// would tear the window down the moment it opens, looping forever.
/// Ignore focus loss for a short window after an icon-triggered show.
/// Mirrors macOS's `TRAY_GLOBAL_HIDE_SUPPRESS_AFTER_ICON_CLICK_MS`.
#[cfg(not(target_os = "macos"))]
const TRAY_FOCUS_LOSS_SUPPRESS_AFTER_SHOW_MS: u64 = 250;

/// Wall-clock millis of the last auto-hide of the tray window. 0 means
/// "never". `AtomicU64` keeps it lock-free and safe to read/write from
/// any thread.
static LAST_TRAY_AUTO_HIDE_MS: AtomicU64 = AtomicU64::new(0);

/// Wall-clock millis of the last tray-icon click that requested a
/// mini-window show. Used only to dedupe macOS global-monitor events
/// from the same physical click.
#[cfg(target_os = "macos")]
static LAST_TRAY_ICON_SHOW_CLICK_MS: AtomicU64 = AtomicU64::new(0);

/// Wall-clock millis of the last tray mini-window show on Windows/Linux.
/// Drives the post-show focus-loss suppression described on
/// `TRAY_FOCUS_LOSS_SUPPRESS_AFTER_SHOW_MS`.
#[cfg(not(target_os = "macos"))]
static LAST_TRAY_SHOW_MS: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub const MENU_ID_SHOW_MAIN: &str = "tray-show-main";
pub const MENU_ID_VERSION: &str = "tray-version";
#[cfg(target_os = "macos")]
pub const MENU_ID_TOGGLE_DOCK: &str = "tray-toggle-dock";
pub const MENU_ID_QUIT: &str = "tray-quit";
/// Prefix of the per-entry quick-switch items; the hosts id follows it.
const MENU_ID_HOSTS_PREFIX: &str = "tray-hosts:";
/// Shown for entries the user never named. Not localised: the menu labels
/// table has no equivalent and this is a rare fallback.
const UNTITLED_LABEL: &str = "Untitled";

#[cfg(target_os = "macos")]
const TRAY_ICON: &[u8] = include_bytes!("../icons/tray-mac.png");
#[cfg(not(target_os = "macos"))]
const TRAY_ICON: &[u8] = include_bytes!("../icons/tray.png");

const VERSION_LABEL: &str = env!("SWH_VERSION_LABEL");

#[cfg(target_os = "macos")]
fn captures_menu_screen(button: MouseButton, state: MouseButtonState) -> bool {
    // tray-icon opens the context menu on Control-click but reports Left/Down
    // without modifiers. Remember both possible presses before menu selection.
    state == MouseButtonState::Down && matches!(button, MouseButton::Left | MouseButton::Right)
}

/// Build and install the system tray. Called once from `lib.rs::run`
/// inside the Builder's setup hook, after the main window exists.
pub fn install_tray<R: Runtime>(app: &AppHandle<R>) -> Result<(), tauri::Error> {
    let menu = build_menu(app)?;

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("SwitchHosts");

    // Linux GTK status icons don't deliver discrete click events the
    // way macOS / Windows do — the only reliable interaction surface
    // is the menu. So we let the menu open on every click on Linux,
    // and use the click handler for "left click → show main window
    // or mini window" on the other two platforms.
    #[cfg(not(target_os = "linux"))]
    let builder = builder
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state,
                position,
                rect,
                ..
            } = event
            {
                let left_up = button == MouseButton::Left && button_state == MouseButtonState::Up;
                #[cfg(target_os = "macos")]
                let capture_screen = captures_menu_screen(button, button_state);
                #[cfg(not(target_os = "macos"))]
                let capture_screen = false;
                if !left_up && !capture_screen {
                    return;
                }
                #[cfg(target_os = "macos")]
                let anchor = tray
                    .with_inner_tray_icon(move |icon| {
                        let item = icon.ns_status_item()?;
                        let button = item.button(objc2::MainThreadMarker::new()?)?;
                        let scale = button.window()?.backingScaleFactor();
                        window::panel::status_item_anchor(rect, position, scale)
                    })
                    .ok()
                    .flatten();
                #[cfg(not(target_os = "macos"))]
                let anchor = (position, rect);
                #[cfg(target_os = "macos")]
                if capture_screen {
                    // Capture before the native menu opens. Its selection may
                    // arrive after the cursor has moved to another display.
                    remember_menu_work_area(anchor.map(|a| a.work_area));
                    return;
                }
                handle_left_click(tray.app_handle(), anchor);
            }
        });

    build_tray_icon(app, builder)?;

    #[cfg(target_os = "macos")]
    install_dismiss_monitors(app);

    Ok(())
}

fn handle_left_click<R: Runtime + 'static>(app: &AppHandle<R>, anchor: TrayAnchor) {
    let (mini_enabled, in_recovery) = {
        let state = app.state::<AppState>();
        let mini = state
            .config
            .lock()
            .map(|cfg| cfg.tray_mini_window)
            .unwrap_or(false);
        (mini, state.data_dir_recovery.is_some())
    };
    // While the data directory is unavailable (it went missing, or its
    // pointer is corrupt) we've fallen back to the default root only to
    // surface the recovery dialog. Never open the tray mini window then — it
    // would load the fallback data and let the user switch hosts from it,
    // bypassing the recovery prompt. Funnel the click to the main window
    // (which shows the recovery dialog) instead.
    if mini_enabled && !in_recovery {
        // Toggle semantics: a click on the icon while the mini window
        // is open should dismiss it. Tray icon clicks and auto-hide
        // paths can interleave differently across platforms, so handle
        // both:
        //
        //   (a) the tray window is still visible here; hide it
        //       explicitly.
        //   (b) an auto-hide path already hid it and stamped
        //       LAST_TRAY_AUTO_HIDE_MS; skip re-showing so the
        //       dismissal sticks.
        if let Some(window) = app.get_webview_window(TRAY_WINDOW_LABEL) {
            if window::is_visible(&window) {
                // Destroy rather than hide so the webview process is
                // released; `show_tray_window` lazy-recreates the window
                // on the next icon click.
                close_tray_window(&window);
                return;
            }
        }
        let last_hide = LAST_TRAY_AUTO_HIDE_MS.load(Ordering::Relaxed);
        if last_hide != 0 && now_ms().saturating_sub(last_hide) < TRAY_TOGGLE_DEDUPE_MS {
            return;
        }
        show_tray_window_from_tray_click(app, anchor);
    } else {
        #[cfg(target_os = "macos")]
        lifecycle::show_main_window_on_screen(app, anchor.map(|a| a.work_area));
        #[cfg(not(target_os = "macos"))]
        show_main_window(app);
    }
}

fn show_tray_window_from_tray_click<R: Runtime + 'static>(app: &AppHandle<R>, anchor: TrayAnchor) {
    #[cfg(target_os = "macos")]
    {
        LAST_TRAY_ICON_SHOW_CLICK_MS.store(now_ms(), Ordering::Relaxed);
        let app_for_show = app.clone();
        if let Err(e) = app.run_on_main_thread(move || {
            if let Err(e) = show_tray_window(&app_for_show, anchor) {
                log::warn!("failed to show mini window: {e}");
            }
        }) {
            log::warn!("failed to schedule mini window show: {e}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Err(e) = show_tray_window(app, anchor) {
            log::warn!("failed to show mini window: {e}");
        }
    }
}

pub fn build_tray_icon<R: Runtime>(
    app: &AppHandle<R>,
    builder: TrayIconBuilder<R>,
) -> tauri::Result<tauri::tray::TrayIcon<R>> {
    let image = Image::from_bytes(TRAY_ICON)?;
    #[cfg(target_os = "macos")]
    {
        // Keep all 32 pixels of the @2x artwork. Tauri's default conversion
        // assumes 1x, so tray-icon would enlarge it to the 22 pt height cap.
        let icon = tray_icon::Icon::from_rgba_with_scale(
            image.rgba().to_vec(),
            image.width(),
            image.height(),
            2.0,
        )?;
        let tray = builder.build(app)?;
        tray.with_inner_tray_icon(move |inner| inner.set_icon_templated(Some(icon)))??;
        Ok(tray)
    }
    #[cfg(not(target_os = "macos"))]
    builder.icon_templated(image).build(app)
}

fn build_menu<R: Runtime>(app: &AppHandle<R>) -> Result<Menu<R>, tauri::Error> {
    let labels = menu_labels(app);
    let show_main =
        MenuItemBuilder::with_id(MENU_ID_SHOW_MAIN, labels.show_main_window).build(app)?;
    let version = MenuItemBuilder::with_id(MENU_ID_VERSION, VERSION_LABEL)
        .enabled(false)
        .build(app)?;
    let quit = MenuItemBuilder::with_id(MENU_ID_QUIT, labels.quit).build(app)?;

    let mut menu_builder = MenuBuilder::new(app);

    // Linux has no tray mini window (GTK status icons only expose a menu),
    // so the menu itself is the quick-switch surface: one check item per
    // hosts entry, above the fixed items.
    if cfg!(target_os = "linux") {
        let entries = quick_switch_entries(app);
        for entry in &entries {
            let item = CheckMenuItemBuilder::with_id(
                format!("{MENU_ID_HOSTS_PREFIX}{}", entry.id),
                &entry.label,
            )
            .checked(entry.on)
            .build(app)?;
            menu_builder = menu_builder.item(&item);
        }
        if !entries.is_empty() {
            menu_builder = menu_builder.separator();
        }
    }

    let menu_builder = menu_builder.item(&show_main).item(&version).separator();

    #[cfg(target_os = "macos")]
    let menu_builder = {
        let hide_dock = read_hide_dock_icon(app);
        let label = if hide_dock {
            labels.show_dock_icon
        } else {
            labels.hide_dock_icon
        };
        let toggle = MenuItemBuilder::with_id(MENU_ID_TOGGLE_DOCK, label).build(app)?;
        menu_builder.item(&toggle).separator()
    };

    menu_builder.item(&quit).build()
}

#[derive(Debug, PartialEq, Eq)]
struct QuickSwitchEntry {
    id: String,
    label: String,
    on: bool,
}

/// Entries for the Linux quick-switch menu. Empty while the data directory
/// is unavailable: the fallback root must not be switchable from the tray
/// (same rule as the mini window in `handle_left_click`).
fn quick_switch_entries<R: Runtime>(app: &AppHandle<R>) -> Vec<QuickSwitchEntry> {
    let state = app.state::<AppState>();
    if state.data_dir_recovery.is_some() {
        return Vec::new();
    }
    match state.read_manifest() {
        Ok(manifest) => {
            let mut entries = Vec::new();
            collect_quick_switch_entries(&manifest.root, 0, &mut entries);
            entries
        }
        Err(error) => {
            log::warn!("failed to read hosts list for tray menu: {error}");
            Vec::new()
        }
    }
}

/// Flatten the tree in display order. Folders stay toggleable like in the
/// main list, so they are items too and their children are indented below.
fn collect_quick_switch_entries(
    nodes: &[serde_json::Value],
    depth: usize,
    out: &mut Vec<QuickSwitchEntry>,
) {
    for node in nodes {
        let Some(id) = node.get("id").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let title = node
            .get("title")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|title| !title.is_empty())
            .unwrap_or(UNTITLED_LABEL);
        // `&` marks a mnemonic in native menus; double it to show it literally.
        let label = format!("{}{}", "    ".repeat(depth), title.replace('&', "&&"));
        out.push(QuickSwitchEntry {
            id: id.to_string(),
            label,
            on: node
                .get("on")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false),
        });
        if let Some(children) = node.get("children").and_then(serde_json::Value::as_array) {
            collect_quick_switch_entries(children, depth + 1, out);
        }
    }
}

/// The hosts id carried by a quick-switch menu item id, if it is one.
pub fn hosts_id_of_menu_id(menu_id: &str) -> Option<&str> {
    menu_id.strip_prefix(MENU_ID_HOSTS_PREFIX)
}

/// Toggle a hosts entry picked from the tray menu. Pinned to `Wry` because
/// the shared toggle path is (see `http_api.rs`).
pub fn toggle_hosts_from_menu(app: &AppHandle<tauri::Wry>, hosts_id: &str) {
    let app = app.clone();
    let hosts_id = hosts_id.to_string();
    tauri::async_runtime::spawn(async move {
        let result = crate::http_api::toggle_by_id(&app, &hosts_id).await;
        log::info!("tray toggle {hosts_id}: {result}");
        // GTK flips the check mark on click before we know the outcome.
        // Redraw from the stored state so a cancelled or failed toggle
        // doesn't leave a stale mark.
        refresh_menu(&app);
        // These need the user in the main window (write-mode picker,
        // recovery dialog); a silent no-op in the menu would be confusing.
        if matches!(result, "write mode not set." | "recovery required.") {
            let app_for_show = app.clone();
            if let Err(e) =
                app.run_on_main_thread(move || lifecycle::show_main_window(&app_for_show))
            {
                log::warn!("failed to schedule main window show: {e}");
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn read_hide_dock_icon<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<AppState>();
    state
        .config
        .lock()
        .map(|cfg| cfg.hide_dock_icon)
        .unwrap_or(false)
}

// ---- menu event dispatch ---------------------------------------------------

/// Called from the global `on_menu_event` handler in `lib.rs` when an
/// id starts with `tray-`. Returns `true` if the id was handled here.
pub fn handle_menu_event<R: Runtime + 'static>(app: &AppHandle<R>, id: &str) -> bool {
    #[cfg(target_os = "macos")]
    let menu_work_area = MENU_WORK_AREA
        .lock()
        .expect("tray menu placement mutex poisoned")
        .take();
    match id {
        MENU_ID_SHOW_MAIN => {
            #[cfg(target_os = "macos")]
            lifecycle::show_main_window_on_screen(app, menu_work_area);
            #[cfg(not(target_os = "macos"))]
            show_main_window(app);
            true
        }
        MENU_ID_QUIT => {
            quit_app(app);
            true
        }
        #[cfg(target_os = "macos")]
        MENU_ID_TOGGLE_DOCK => {
            toggle_dock_icon(app);
            true
        }
        // The version label is disabled, but the OS still surfaces a
        // click event for it on some platforms — swallow it silently.
        MENU_ID_VERSION => true,
        _ => false,
    }
}

#[cfg(not(target_os = "macos"))]
fn show_main_window<R: Runtime + 'static>(app: &AppHandle<R>) {
    lifecycle::show_main_window(app);
}

/// Use the real panel's screen, not the hidden Tauri host or a cursor that
/// may already have moved to another display while IPC was being delivered.
pub fn show_main_window_from_panel<R: Runtime + 'static>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    {
        let app_for_show = app.clone();
        if let Err(e) = app.run_on_main_thread(move || {
            let area = app_for_show
                .get_webview_window(TRAY_WINDOW_LABEL)
                .and_then(|window| window::panel::get(&window))
                .and_then(|panel| panel.screen())
                .map(|screen| screen.visibleFrame());
            lifecycle::show_main_window_on_screen(&app_for_show, area);
        }) {
            log::warn!("failed to schedule tray panel main window show: {e}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    lifecycle::show_main_window(app);
}

fn quit_app<R: Runtime>(app: &AppHandle<R>) {
    lifecycle::quit_app(app);
}

#[cfg(target_os = "macos")]
fn toggle_dock_icon<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    // Serialize with `commit_config_patch` writers — without this guard
    // a concurrent Preferences toggle racing this tray click can both
    // observe the same `cfg`, flip it, and clobber each other's save.
    let _commit_guard = match state.config_write_lock.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let new_value = {
        let mut cfg = match state.config.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        cfg.hide_dock_icon = !cfg.hide_dock_icon;
        cfg.hide_dock_icon
    };
    if let Err(e) = state.persist_config() {
        log::warn!("failed to persist hide_dock_icon: {e}");
    }
    lifecycle::apply_dock_icon_policy(app, new_value);
    refresh_menu(app);
    if let Err(e) = app.emit(
        "config_updated",
        json!({ "_args": [{ "hide_dock_icon": new_value }] }),
    ) {
        log::warn!("failed to emit hide_dock_icon config update: {e}");
    }
}

/// Rebuild and reattach the tray menu. Cheap — only a few items.
/// Called whenever an item label depends on config that just changed.
pub fn refresh_menu<R: Runtime>(app: &AppHandle<R>) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_menu(app) {
        Ok(menu) => {
            if let Err(e) = tray.set_menu(Some(menu)) {
                log::warn!("failed to set tray menu: {e}");
            }
        }
        Err(e) => {
            log::warn!("failed to rebuild tray menu: {e}");
        }
    }
}

// ---- title --------------------------------------------------------------

/// Compute and apply the tray title from the current manifest + config.
pub fn refresh_title<R: Runtime>(app: &AppHandle<R>, state: &AppState) -> Result<(), StorageError> {
    // Every list or on/off change funnels through here, so this is also
    // where the Linux quick-switch menu is kept in sync.
    if cfg!(target_os = "linux") {
        refresh_menu(app);
    }
    let show = {
        let cfg = state.config.lock().expect("config mutex poisoned");
        cfg.show_title_on_tray
    };
    let title = match state.application_recovery.snapshot(|| {
        let _ = app.emit("tray_list_updated", json!({ "_args": [] }));
    }) {
        Some(recovery) => compute_recovery_title(&recovery, show),
        None => compute_tray_title(&state.read_manifest()?.root, show),
    };
    set_tray_title(app, title.as_deref());
    Ok(())
}

fn compute_recovery_title(
    recovery: &crate::hosts_apply::recovery::RecoveryView,
    show: bool,
) -> Option<String> {
    match recovery {
        crate::hosts_apply::recovery::RecoveryView::Applied { list } => {
            compute_tray_title(list, show)
        }
        crate::hosts_apply::recovery::RecoveryView::Unknown => show.then(|| "?".to_string()),
    }
}

/// Compute the tray title text from the manifest list, mirroring
/// `src/main/actions/updateTrayTitle.ts`. Returns `None` when
/// `show_title_on_tray` is false (caller should clear the title).
pub fn compute_tray_title(list: &[serde_json::Value], show: bool) -> Option<String> {
    if !show {
        return None;
    }
    let mut titles: Vec<String> = Vec::new();
    collect_on_titles(list, &mut titles);
    let mut joined = titles.join(",");
    if joined.chars().count() > 20 {
        let truncated: String = joined.chars().take(17).collect();
        joined = format!("{truncated}...");
    }
    Some(joined)
}

fn collect_on_titles(nodes: &[serde_json::Value], out: &mut Vec<String>) {
    for node in nodes {
        let on = node
            .get("on")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        if on {
            if let Some(title) = node.get("title").and_then(serde_json::Value::as_str) {
                out.push(title.to_string());
            }
        }
        if let Some(children) = node.get("children").and_then(serde_json::Value::as_array) {
            collect_on_titles(children, out);
        }
    }
}

fn title_for_tray_api(title: Option<&str>) -> &str {
    title.unwrap_or("")
}

/// Apply a freshly-computed title to the tray icon. Safe to call from
/// anywhere — does nothing if the tray hasn't been installed yet.
pub fn set_tray_title<R: Runtime>(app: &AppHandle<R>, title: Option<&str>) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let title = title_for_tray_api(title);
        if let Err(e) = tray.set_title(Some(title)) {
            log::warn!("failed to set tray title: {e}");
        }
    }
}

// ---- mini window (`/tray` route) ------------------------------------------

/// Show the mini tray window. Lazy-creates the window on first call,
/// computes a position next to the tray icon, and brings it forward.
/// Subsequent calls reuse the existing webview.
fn show_tray_window<R: Runtime>(app: &AppHandle<R>, anchor: TrayAnchor) -> Result<(), String> {
    let window = match app.get_webview_window(TRAY_WINDOW_LABEL) {
        Some(w) => w,
        None => create_tray_window(app).map_err(|e| e.to_string())?,
    };

    #[cfg(target_os = "macos")]
    window::panel::show(&window, anchor)?;
    #[cfg(not(target_os = "macos"))]
    {
        let height = window
            .inner_size()
            .map_err(|e| e.to_string())?
            .to_logical::<f64>(window.scale_factor().map_err(|e| e.to_string())?)
            .height;
        let (cursor, icon_rect) = anchor;
        if let Some(point) = compute_position(app, cursor, icon_rect, height) {
            window.set_position(point).map_err(|e| e.to_string())?;
        }
        // Stamp the show *before* show()/set_focus() so the suppression
        // window already covers the whole display+focus phase. If the
        // compositor delivers a transient Focused(false) synchronously
        // during these calls (or before the post-call store lands), the
        // handler would otherwise still read a stale timestamp — 0 on the
        // first show — fall through the suppression check, and destroy the
        // window the instant it appears.
        LAST_TRAY_SHOW_MS.store(now_ms(), Ordering::Relaxed);
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn create_tray_window<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<tauri::WebviewWindow<R>, tauri::Error> {
    let height = match app.state::<AppState>().read_manifest() {
        Ok(manifest) => window::initial_height(&manifest.root),
        Err(error) => {
            log::warn!("failed to read tray list for initial size: {error}");
            TRAY_WINDOW_MAX_HEIGHT
        }
    };
    let window = window::create(app, height)?;

    #[cfg(not(target_os = "macos"))]
    {
        let window_for_handler = window.clone();
        window.on_window_event(move |event| {
            // Close (destroy) on focus loss so the popover behaves like
            // a real tray mini-window: click outside → it disappears
            // and its webview process is released.
            if let tauri::WindowEvent::Focused(false) = event {
                // Ignore the focus flicker that fires right after an
                // icon-triggered show (see
                // TRAY_FOCUS_LOSS_SUPPRESS_AFTER_SHOW_MS) — closing here
                // would destroy the window the instant it opens and loop.
                let last_show = LAST_TRAY_SHOW_MS.load(Ordering::Relaxed);
                if last_show != 0
                    && now_ms().saturating_sub(last_show) < TRAY_FOCUS_LOSS_SUPPRESS_AFTER_SHOW_MS
                {
                    return;
                }
                // Only stamp the auto-hide timestamp + call close when the
                // window is still visible -- otherwise this is the trailing
                // blur from a close we already performed in
                // handle_left_click, and re-stamping would freeze the next
                // click out of show via the dedupe window.
                if window_for_handler.is_visible().unwrap_or(false) {
                    LAST_TRAY_AUTO_HIDE_MS.store(now_ms(), Ordering::Relaxed);
                    let _ = window_for_handler.close();
                }
            }
        });
    }

    Ok(window)
}

fn close_tray_window<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    if let Err(error) = window::close(window) {
        log::warn!("failed to close tray window: {error}");
    }
}

/// Anchor to the taskbar icon and clamp to its monitor in physical pixels.
#[cfg(not(target_os = "macos"))]
fn compute_position<R: Runtime>(
    app: &AppHandle<R>,
    cursor: PhysicalPosition<f64>,
    icon_rect: TauriRect,
    height: f64,
) -> Option<PhysicalPosition<f64>> {
    let monitor = pick_monitor_for_cursor(app, cursor, icon_rect)?;

    let scale = monitor.scale_factor();
    let work_area = monitor.work_area();
    let work_x = work_area.position.x as f64;
    let work_y = work_area.position.y as f64;
    let work_w = work_area.size.width as f64;
    let work_h = work_area.size.height as f64;

    let icon_phys_pos = icon_rect.position.to_physical::<f64>(scale);
    let icon_phys_size = icon_rect.size.to_physical::<f64>(scale);
    let icon_x = icon_phys_pos.x;
    let icon_y = icon_phys_pos.y;
    let icon_w = icon_phys_size.width;
    let icon_h = icon_phys_size.height;

    // The window size is in logical units; scale to this
    // monitor's physical pixels so the math below stays consistent.
    let win_w = TRAY_WINDOW_WIDTH * scale;
    let win_h = height * scale;

    // X: centre under the icon
    let mut x = icon_x + icon_w / 2.0 - win_w / 2.0;
    if x < work_x {
        x = work_x;
    }
    if x + win_w > work_x + work_w {
        x = work_x + work_w - win_w;
    }

    // Y: below the icon if the icon is in the top half of the screen
    // (macOS menu bar at top), otherwise above (Windows taskbar at
    // bottom is the common case).
    let icon_centre_y = icon_y + icon_h / 2.0;
    let monitor_centre_y = work_y + work_h / 2.0;
    let mut y = if icon_centre_y < monitor_centre_y {
        icon_y + icon_h
    } else {
        icon_y - win_h - 2.0 * scale
    };
    if y < work_y {
        y = work_y;
    }
    if y + win_h > work_y + work_h {
        y = work_y + work_h - win_h;
    }

    Some(PhysicalPosition::new(x, y))
}

#[cfg(not(target_os = "macos"))]
fn pick_monitor_for_cursor<R: Runtime>(
    app: &AppHandle<R>,
    cursor: PhysicalPosition<f64>,
    icon_rect: TauriRect,
) -> Option<Monitor> {
    let monitors = app.available_monitors().ok()?;

    let contains = |m: &Monitor, x: f64, y: f64| {
        let pos = m.position();
        let size = m.size();
        let mx = pos.x as f64;
        let my = pos.y as f64;
        let mw = size.width as f64;
        let mh = size.height as f64;
        x >= mx && x < mx + mw && y >= my && y < my + mh
    };

    if let Some(m) = monitors.iter().find(|m| contains(m, cursor.x, cursor.y)) {
        return Some(m.clone());
    }

    // The icon rect from tray-icon is already physical, in the same
    // coord frame as the monitors. Centre of the icon is a safer probe
    // than the cursor when the click lands on the very top edge.
    let icon_phys_pos = icon_rect.position.to_physical::<f64>(1.0);
    let icon_phys_size = icon_rect.size.to_physical::<f64>(1.0);
    let icon_cx = icon_phys_pos.x + icon_phys_size.width / 2.0;
    let icon_cy = icon_phys_pos.y + icon_phys_size.height / 2.0;
    if let Some(m) = monitors.iter().find(|m| contains(m, icon_cx, icon_cy)) {
        return Some(m.clone());
    }

    app.primary_monitor().ok().flatten()
}

// ---- macOS click-outside dismiss ------------------------------------------
//
// Tauri's `Focused(false)` event is unreliable as a click-outside signal
// for the tray window when the main window is also visible: the tray
// often never actually becomes the key window in that case (Cocoa keeps
// key on the previously-key window of the same app, or set_focus races
// with status-item activation), so resignKey notifications never fire
// and the existing focus-loss handler stays inert.
//
// Instead, register `NSEvent` global + local mouse-down monitors and
// dismiss the tray ourselves whenever a click lands outside its bounds.
// This bypasses the focus path entirely and works regardless of which
// window currently holds key status.
//
// Both monitors are installed once at app boot and live for the app's
// lifetime; their handlers no-op when the tray window isn't visible.

#[cfg(target_os = "macos")]
fn install_dismiss_monitors<R: Runtime>(app: &AppHandle<R>) {
    use std::sync::OnceLock;

    use block2::RcBlock;
    use objc2::{class, msg_send, runtime::AnyObject};

    static INSTALLED: OnceLock<()> = OnceLock::new();
    if INSTALLED.set(()).is_err() {
        return;
    }

    // Global monitor: clicks anywhere outside our app — other apps,
    // the desktop, the menu bar (incl. the tray icon itself).
    let app_for_global = app.clone();
    let global_block = RcBlock::new(move |_event: *mut AnyObject| {
        hide_tray_if_visible_unless_recent_icon_show(&app_for_global);
    });

    // Local monitor: clicks inside our app — fires for the tray window
    // too, so check the click's NSWindow against the tray's and only
    // dismiss when the click landed on a different window (e.g. the
    // main window).
    let app_for_local = app.clone();
    let local_block = RcBlock::new(move |event: *mut AnyObject| -> *mut AnyObject {
        unsafe {
            let click_window: *mut AnyObject = msg_send![event, window];
            let tray_ns = app_for_local
                .get_webview_window(TRAY_WINDOW_LABEL)
                .and_then(|w| window::panel::get(&w))
                .map(|panel| objc2::rc::Retained::as_ptr(&panel).cast::<AnyObject>())
                .unwrap_or(std::ptr::null());
            let click_ptr = click_window.cast_const();
            if !click_ptr.is_null() && click_ptr != tray_ns {
                hide_tray_if_visible(&app_for_local);
            }
        }
        // Returning the event passes it through to its target unchanged;
        // returning nil here would swallow the click.
        event
    });

    unsafe {
        let cls = class!(NSEvent);
        let _: *mut AnyObject = msg_send![
            cls,
            addGlobalMonitorForEventsMatchingMask: TRAY_DISMISS_MOUSE_EVENTS,
            handler: &*global_block,
        ];
        let _: *mut AnyObject = msg_send![
            cls,
            addLocalMonitorForEventsMatchingMask: TRAY_DISMISS_MOUSE_EVENTS,
            handler: &*local_block,
        ];
    }

    // Cocoa keeps the monitors alive but only borrows the blocks; if we
    // drop them the next click crashes the app. Leak them — install
    // runs once per process, so this is bounded.
    std::mem::forget(global_block);
    std::mem::forget(local_block);
}

#[cfg(target_os = "macos")]
fn hide_tray_if_visible_unless_recent_icon_show<R: Runtime>(app: &AppHandle<R>) {
    let last_icon_show = LAST_TRAY_ICON_SHOW_CLICK_MS.load(Ordering::Relaxed);
    if last_icon_show != 0
        && now_ms().saturating_sub(last_icon_show) < TRAY_GLOBAL_HIDE_SUPPRESS_AFTER_ICON_CLICK_MS
    {
        return;
    }
    hide_tray_if_visible(app);
}

#[cfg(target_os = "macos")]
fn hide_tray_if_visible<R: Runtime>(app: &AppHandle<R>) {
    if let Some(tray) = app.get_webview_window(TRAY_WINDOW_LABEL) {
        if window::is_visible(&tray) {
            LAST_TRAY_AUTO_HIDE_MS.store(now_ms(), Ordering::Relaxed);
            // Destroy rather than hide so the webview process is
            // released; the next tray click recreates it via
            // `show_tray_window`.
            close_tray_window(&tray);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(target_os = "macos")]
    #[test]
    fn menu_screen_is_captured_on_right_click_and_control_click() {
        use MouseButton::{Left, Middle, Right};
        use MouseButtonState::{Down, Up};

        assert!(captures_menu_screen(Right, Down));
        assert!(captures_menu_screen(Left, Down));
        assert!(!captures_menu_screen(Left, Up));
        assert!(!captures_menu_screen(Right, Up));
        assert!(!captures_menu_screen(Middle, Down));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dismiss_monitor_accepts_only_mouse_button_presses() {
        use objc2_app_kit::NSEventType;

        // Check the mask against event types, including motion, drags,
        // releases, scrolling and keyboard input, rather than source text.
        for event_type in 0..=63 {
            let should_dismiss = [
                NSEventType::LeftMouseDown.0,
                NSEventType::RightMouseDown.0,
                NSEventType::OtherMouseDown.0,
            ]
            .contains(&event_type);
            assert_eq!(
                TRAY_DISMISS_MOUSE_EVENTS.bits() & (1u64 << event_type) != 0,
                should_dismiss,
                "unexpected dismissal subscription for NSEvent type {event_type}",
            );
        }
    }

    #[test]
    fn recovery_title_uses_applied_order_or_explicit_unknown_state() {
        use crate::hosts_apply::recovery::RecoveryView;
        let recovery = RecoveryView::Applied {
            list: vec![
                json!({"id":"b", "title":"B", "on":true}),
                json!({"id":"a", "title":"A", "on":true}),
            ],
        };
        assert_eq!(compute_recovery_title(&recovery, true), Some("B,A".into()));
        assert_eq!(
            compute_recovery_title(&RecoveryView::Unknown, true),
            Some("?".into())
        );
        assert_eq!(compute_recovery_title(&RecoveryView::Unknown, false), None);
    }

    #[test]
    fn quick_switch_entries_flatten_tree_with_indent_and_escaped_labels() {
        let list = vec![
            json!({"id": "a", "title": "Dev & Test", "on": true}),
            json!({
                "id": "f",
                "title": "Folder",
                "on": false,
                "children": [{"id": "c", "title": " ", "on": true}],
            }),
            json!({"title": "no id"}),
        ];
        let mut entries = Vec::new();
        collect_quick_switch_entries(&list, 0, &mut entries);
        let entry = |id: &str, label: &str, on| QuickSwitchEntry {
            id: id.into(),
            label: label.into(),
            on,
        };
        assert_eq!(
            entries,
            vec![
                entry("a", "Dev && Test", true),
                entry("f", "Folder", false),
                entry("c", "    Untitled", true),
            ]
        );
        assert_eq!(hosts_id_of_menu_id("tray-hosts:a"), Some("a"));
        assert_eq!(hosts_id_of_menu_id(MENU_ID_QUIT), None);
    }

    #[test]
    fn compute_tray_title_returns_none_when_hidden() {
        let list = vec![json!({
            "title": "Development",
            "on": true,
        })];

        assert_eq!(compute_tray_title(&list, false), None);
    }

    #[test]
    fn compute_tray_title_collects_enabled_titles_including_nested_nodes() {
        let list = vec![
            json!({
                "title": "Dev",
                "on": true,
            }),
            json!({
                "title": "Folder",
                "on": false,
                "children": [
                    {
                        "title": "Alpha",
                        "on": true,
                    },
                    {
                        "title": "Beta",
                        "on": false,
                    }
                ],
            }),
            json!({
                "title": "API",
                "on": true,
            }),
        ];

        assert_eq!(
            compute_tray_title(&list, true).as_deref(),
            Some("Dev,Alpha,API")
        );
    }

    #[test]
    fn compute_tray_title_truncates_long_titles_to_twenty_chars() {
        let list = vec![json!({
            "title": "123456789012345678901",
            "on": true,
        })];

        assert_eq!(
            compute_tray_title(&list, true).as_deref(),
            Some("12345678901234567...")
        );
    }

    #[test]
    fn title_for_tray_api_clears_missing_title_with_empty_string() {
        assert_eq!(title_for_tray_api(None), "");
        assert_eq!(title_for_tray_api(Some("Development")), "Development");
    }
}
