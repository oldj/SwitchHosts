//! Window lifecycle plumbing for the v5 main window.
//!
//! Phase 2.A scope:
//!
//! - Persist main window geometry into `internal/state.json` and
//!   restore it on the next launch.
//! - Treat the close button as "hide", the menu Quit / Cmd+Q as
//!   "exit", coordinated through `AppState::is_will_quit`.
//! - Honour `hide_dock_icon` on macOS without changing main-window visibility.
//!
//! Tray and find window plumbing land in P2.B / P2.D and will reuse
//! the same persistence helpers.

#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicU64;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{
    webview::WebviewWindowBuilder, AppHandle, EventId, Listener, LogicalPosition, LogicalSize,
    Manager, Monitor, Runtime, Theme, WebviewUrl, WebviewWindow, WindowEvent,
};

use crate::storage::{
    state::{StateFile, WindowGeometry},
    AppState, StorageError,
};
use crate::window_theme::{background_color_for_theme, configured_theme};

#[cfg(target_os = "macos")]
use objc2::{class, msg_send, runtime::AnyObject, MainThreadMarker};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSPoint, NSSize};

#[cfg(target_os = "macos")]
pub(crate) mod macos_placement;

/// Minimum interval between two geometry persists driven by
/// Moved/Resized events, in milliseconds. macOS fires these events
/// continuously during a drag (60 Hz), so we coalesce to at most
/// 5 writes per second. CloseRequested / quit_app / ExitRequested
/// all bypass this throttle to guarantee the final position lands.
const GEOMETRY_PERSIST_THROTTLE_MS: u64 = 200;

pub const MAIN_WINDOW_LABEL: &str = "main";
const MAIN_WINDOW_READY_EVENT: &str = "main_window_ready";

/// Marker flag the autostart plugin appends to the OS login-start entry
/// (macOS LaunchAgent plist / Windows run key / Linux autostart desktop
/// file). Its presence in a process's argv is what distinguishes "the
/// login machinery started me" from "the user opened me" — both for the
/// current process (see `begin_login_launch_show_suppression`) and for a
/// duplicate instance reporting in through the single-instance plugin
/// (see `focus_main_on_second_instance`).
pub const LOGIN_LAUNCH_ARG: &str = "--launched-at-login";

/// Passed when `switchhosts-cli` finishes a mutation so the owning GUI
/// instance reloads list/tray views without requiring a full quit/restart.
pub const CLI_STORAGE_CHANGED_ARG: &str = "--swh-cli-storage-changed";

/// How long after a hidden login launch the main window ignores macOS
/// `Reopen` events. Right after login, loginwindow's window-restore and
/// stale login items "open" the already-running app, which AppKit
/// delivers as the same reopen Apple Event a Dock click produces (#997).
/// Those system pings land within the login storm, so a generous grace
/// window starting at process launch covers them; a real user can always
/// summon the window from the tray, which bypasses — and permanently
/// clears — the suppression.
const LOGIN_LAUNCH_SHOW_SUPPRESS_WINDOW: Duration = Duration::from_secs(30);

/// Deadline before which reopen-driven shows are ignored. Armed once
/// from `lib.rs::setup` when a login-launched session keeps the main
/// window uncreated under `hide_at_launch`; never armed for manual
/// launches, so Dock clicks in ordinary sessions are unaffected.
/// Cleared by the first `show_main_window` from any explicit-intent
/// path (tray, renderer command, menu).
static LOGIN_LAUNCH_SHOW_SUPPRESS_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

/// How long the lazy-rebuild path waits for the renderer's
/// `main_window_ready` event before falling back to showing the window
/// anyway. Five seconds matches the existing first-show fallback in
/// `lib.rs::setup`, which is sized for cold-load of the hosts manifest.
const MAIN_WINDOW_READY_FALLBACK_MS: u64 = 5000;

/// Per-window state for the renderer-ready gate used by the
/// lightweight-mode rebuild path. A new instance is installed every
/// time `show_main_window` rebuilds a destroyed main window; on
/// re-create we `abandon()` the previous one so its listener and
/// fallback timer become no-ops and can't accidentally show an
/// unrelated window. Mirrors `FindGate` in `find.rs`.
pub(crate) struct MainGate {
    did_show: Arc<AtomicBool>,
    listener_id: Arc<Mutex<Option<EventId>>>,
    #[cfg(target_os = "macos")]
    work_area: Arc<Mutex<Option<objc2_foundation::NSRect>>>,
}

impl MainGate {
    pub(crate) fn abandon<R: Runtime>(&self, app: &AppHandle<R>) {
        self.did_show.store(true, Ordering::SeqCst);
        if let Some(id) = self
            .listener_id
            .lock()
            .expect("main listener mutex poisoned")
            .take()
        {
            app.unlisten(id);
        }
    }

    fn is_pending(&self) -> bool {
        !self.did_show.load(Ordering::SeqCst)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn retarget(&self, work_area: Option<objc2_foundation::NSRect>) {
        if self.is_pending() && work_area.is_some() {
            *self.work_area.lock().expect("main placement mutex poisoned") = work_area;
        }
    }
}

static MAIN_GATE: Mutex<Option<MainGate>> = Mutex::new(None);

/// Long-lived semantic state: `true` while the main window is in the
/// "hide-to-tray" state — its webview process does not currently
/// exist, but the app remains alive in the tray and the next user-
/// initiated show is expected to rebuild it.
///
/// Two entry points set this flag:
/// - `install_main_window_handlers::CloseRequested` when a
///   lightweight-mode close lets the webview be destroyed.
/// - `enter_hidden_to_tray_state` from `lib.rs::setup` when
///   `hide_at_launch` is on, so the main window is skipped at
///   startup and its webview never loads until the user asks for it.
///
/// Both cases share the same downstream behaviour: a subsequent
/// last-window close (e.g. dismissing a find / tray-mini window) must
/// still be prevented so the app stays in the tray rather than
/// silently exiting.
///
/// Cleared by `show_main_window` only after the main window has been
/// successfully rebuilt and rewired. Not cleared by `quit_app`
/// because `is_will_quit` takes priority downstream.
static MAIN_WINDOW_LIGHTWEIGHT_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Short-lived guard armed by `arm_lightweight_exit_guard_if_last_window`
/// when a window's `CloseRequested` is about to leave the app with no
/// webview windows while still in the lightweight-hidden state. Consumed
/// (swap-take) by `ExitRequested` to decide whether to `prevent_exit`.
///
/// Why two flags? `MAIN_WINDOW_LIGHTWEIGHT_HIDDEN` is the long-lived
/// truth ("the main window is hidden to tray"); `EXPECT_LIGHTWEIGHT_EXIT`
/// is the per-close cue tied to a specific imminent `ExitRequested`.
/// Using only the long flag would force us to prevent every
/// `ExitRequested` while hidden — including Dock → Quit and system
/// shutdown — because `code: None` is shared by both implicit
/// last-window exits and direct user-interaction exits, so neither
/// `is_will_quit` nor `code` alone can tell them apart. Tying the
/// prevent decision to a guard that only a close handler can arm
/// solves that.
static EXPECT_LIGHTWEIGHT_EXIT: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
static MAIN_WINDOW_USER_HIDE_GENERATION: AtomicU64 = AtomicU64::new(0);

#[cfg(target_os = "macos")]
static RELAUNCH_ON_LOGIN_DISABLED: AtomicBool = AtomicBool::new(false);

// ---- main-window event handlers --------------------------------------------

/// Install all of the v5 main-window handlers:
///
/// - Moved / Resized: throttled geometry persist so a drag on macOS
///   doesn't hammer state.json at 60 Hz.
/// - CloseRequested: unthrottled persist followed by hide-instead-of-close
///   unless `is_will_quit` has been flipped by `quit_app`.
pub fn install_main_window_handlers<R: Runtime>(window: &WebviewWindow<R>) {
    let window_clone = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            let app = window_clone.app_handle().clone();
            let app_state = app.state::<AppState>();
            maybe_persist_window_geometry(&window_clone, app_state.inner());
        }
        WindowEvent::CloseRequested { api, .. } => {
            let app = window_clone.app_handle().clone();
            let app_state = app.state::<AppState>();

            // Unthrottled persist so the final position lands even
            // if the last drag event was within the throttle window.
            persist_window_geometry(&window_clone, app_state.inner());

            if app_state.is_will_quit.load(Ordering::SeqCst) {
                // Real quit path — let Tauri close the window normally.
                return;
            }

            // Quit-on-close: when the user opts in (a Windows-style
            // habit) closing the main window terminates the app instead
            // of staying resident in the tray / menu bar. Checked before
            // the lightweight branch so it wins regardless of that mode.
            let quit_on_close = app_state
                .config
                .lock()
                .map(|cfg| cfg.quit_on_close)
                .unwrap_or(false);
            if quit_on_close {
                quit_app(&app);
                return;
            }

            let lightweight = app_state
                .config
                .lock()
                .map(|cfg| cfg.lightweight_mode)
                .unwrap_or(false);

            if lightweight {
                // Lightweight mode: let Tauri close the window so the
                // underlying webview process is destroyed and its memory
                // released. Mark the main window as lightweight-hidden
                // — that state persists until the main window is
                // rebuilt or the user explicitly quits, so a subsequent
                // close of any auxiliary window (find, tray mini) still
                // gets recognised as "stay in tray" rather than exit.
                //
                // We don't arm EXPECT_LIGHTWEIGHT_EXIT here: the
                // `RunEvent::WindowEvent::CloseRequested` hook in
                // `lib.rs::run` does that, and it runs after this
                // per-window handler (per tauri-runtime-wry), so the
                // long-flag write above is visible by then.
                MAIN_WINDOW_LIGHTWEIGHT_HIDDEN.store(true, Ordering::SeqCst);
                return;
            }

            // Default close-button behaviour: hide instead of close.
            api.prevent_close();
            mark_main_window_user_hide();
            let _ = window_clone.hide();
        }
        _ => {}
    });
}

#[cfg(target_os = "macos")]
pub fn mark_main_window_user_hide() {
    MAIN_WINDOW_USER_HIDE_GENERATION.fetch_add(1, Ordering::Relaxed);
}

#[cfg(not(target_os = "macos"))]
pub fn mark_main_window_user_hide() {}

#[cfg(target_os = "macos")]
pub fn hide_app_from_menu<R: Runtime>(app: &AppHandle<R>) {
    mark_main_window_user_hide();
    hide_app_after_restoring_window_hide_policy(app);
}

/// Arm the login-launch grace window. Only `lib.rs::setup` calls this,
/// and only when this process was started by the OS login machinery
/// (`LOGIN_LAUNCH_ARG` in argv) *and* `hide_at_launch` skipped creating
/// the main window — the one state where a post-login reopen ping must
/// not be mistaken for a user's Dock click.
pub fn begin_login_launch_show_suppression() {
    *LOGIN_LAUNCH_SHOW_SUPPRESS_UNTIL
        .lock()
        .expect("login-launch suppression mutex poisoned") =
        Some(Instant::now() + LOGIN_LAUNCH_SHOW_SUPPRESS_WINDOW);
}

#[cfg(target_os = "macos")]
fn login_launch_show_suppressed() -> bool {
    LOGIN_LAUNCH_SHOW_SUPPRESS_UNTIL
        .lock()
        .expect("login-launch suppression mutex poisoned")
        .map(|deadline| Instant::now() < deadline)
        .unwrap_or(false)
}

fn clear_login_launch_show_suppression() {
    LOGIN_LAUNCH_SHOW_SUPPRESS_UNTIL
        .lock()
        .expect("login-launch suppression mutex poisoned")
        .take();
}

pub fn show_main_window<R: Runtime + 'static>(app: &AppHandle<R>) {
    show_main_window_impl(
        app,
        #[cfg(target_os = "macos")]
        None,
    );
}

#[cfg(target_os = "macos")]
pub fn show_main_window_on_screen<R: Runtime + 'static>(
    app: &AppHandle<R>,
    work_area: Option<objc2_foundation::NSRect>,
) {
    let app_for_show = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        show_main_window_impl(&app_for_show, work_area);
    }) {
        log::warn!("failed to schedule main window show: {e}");
    }
}

fn show_main_window_impl<R: Runtime + 'static>(
    app: &AppHandle<R>,
    #[cfg(target_os = "macos")] work_area: Option<objc2_foundation::NSRect>,
) {
    // Reaching here means an explicit show intent (tray, renderer
    // command, menu) or a gate-approved system signal — either way the
    // login-launch grace window is over for good.
    clear_login_launch_show_suppression();

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        #[cfg(target_os = "macos")]
        {
            if let Some(area) = work_area {
                if let Err(e) = macos_placement::move_to_screen(&window, area) {
                    log::warn!("failed to position main window on tray screen: {e}");
                }
            }
            let _ = app.show();
        }
        // If a previous rebuild is still waiting on `main_window_ready`,
        // let its listener / fallback do the show — pre-empting them
        // would reintroduce a white flash on the unready webview.
        let pending = MAIN_GATE
            .lock()
            .expect("main gate mutex poisoned")
            .as_ref()
            .map(|g| {
                let pending = g.is_pending();
                #[cfg(target_os = "macos")]
                g.retarget(work_area);
                pending
            })
            .unwrap_or(false);
        if pending {
            return;
        }
        show_main_window_now(&window);
        return;
    }

    #[cfg(target_os = "macos")]
    let _ = app.show();

    // Window was destroyed (lightweight_mode close). Rebuild it.
    {
        let mut slot = MAIN_GATE.lock().expect("main gate mutex poisoned");
        if let Some(old) = slot.take() {
            old.abandon(app);
        }
    }

    let app_state = app.state::<AppState>();
    let window = match create_main_window(app, app_state.inner()) {
        Ok(w) => w,
        Err(e) => {
            // Leave MAIN_WINDOW_LIGHTWEIGHT_HIDDEN set: we still have
            // no main window, so subsequent last-window closes should
            // still keep the app alive in the tray. A future
            // show_main_window attempt will retry.
            log::warn!("failed to rebuild main window: {e}");
            return;
        }
    };
    install_main_window_handlers(&window);
    let gate = install_main_window_ready_handlers(
        app,
        &window,
        #[cfg(target_os = "macos")]
        work_area,
    );
    *MAIN_GATE.lock().expect("main gate mutex poisoned") = Some(gate);
    // Only clear the hide-to-tray state once the new main window is
    // fully wired up — handlers + ready gate in place. If any step
    // above failed and returned early, the flag stays true.
    MAIN_WINDOW_LIGHTWEIGHT_HIDDEN.store(false, Ordering::SeqCst);
}

fn show_main_window_now<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn show_main_window_once<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    did_show: &Arc<AtomicBool>,
    listener_id: &Arc<Mutex<Option<EventId>>>,
    #[cfg(target_os = "macos")] work_area: &Arc<Mutex<Option<objc2_foundation::NSRect>>>,
) {
    let app_for_show = app.clone();
    let window = window.clone();
    let did_show = did_show.clone();
    let listener_id = listener_id.clone();
    #[cfg(target_os = "macos")]
    let work_area = work_area.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        // `compare_exchange` doubles as the "abandoned" check: when a newer
        // window supersedes this gate, `MainGate::abandon` forces `did_show`
        // to true, so this exchange returns Err and we exit without touching
        // anything.
        if did_show
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        #[cfg(target_os = "macos")]
        if let Some(area) = *work_area.lock().expect("main placement mutex poisoned") {
            // Tauri queues a position correction during build. Apply the
            // tray's target after that correction, immediately before show.
            if let Err(e) = macos_placement::move_to_screen(&window, area) {
                log::warn!("failed to position rebuilt main window on tray screen: {e}");
            }
        }
        show_main_window_now(&window);
        unlisten_main_window_ready(&app_for_show, &listener_id);
    }) {
        log::warn!("failed to schedule ready main window show: {e}");
    }
}

fn unlisten_main_window_ready<R: Runtime>(
    app: &AppHandle<R>,
    listener_id: &Arc<Mutex<Option<EventId>>>,
) {
    if let Some(id) = listener_id
        .lock()
        .expect("main listener mutex poisoned")
        .take()
    {
        app.unlisten(id);
    }
}

pub(crate) fn install_main_window_ready_handlers<R: Runtime + 'static>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    #[cfg(target_os = "macos")] work_area: Option<objc2_foundation::NSRect>,
) -> MainGate {
    let did_show = Arc::new(AtomicBool::new(false));
    let listener_id = Arc::new(Mutex::new(None));
    #[cfg(target_os = "macos")]
    let work_area = Arc::new(Mutex::new(work_area));

    let ready_app = app.clone();
    let ready_window = window.clone();
    let ready_flag = did_show.clone();
    let ready_listener_id = listener_id.clone();
    #[cfg(target_os = "macos")]
    let ready_work_area = work_area.clone();
    let id = app.listen(MAIN_WINDOW_READY_EVENT, move |event| {
        show_main_window_once(
            &ready_app,
            &ready_window,
            &ready_flag,
            &ready_listener_id,
            #[cfg(target_os = "macos")]
            &ready_work_area,
        );
        ready_app.unlisten(event.id());
    });
    *listener_id.lock().expect("main listener mutex poisoned") = Some(id);

    let fallback_app = app.clone();
    let fallback_window = window.clone();
    let fallback_flag = did_show.clone();
    let fallback_listener_id = listener_id.clone();
    #[cfg(target_os = "macos")]
    let fallback_work_area = work_area.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(MAIN_WINDOW_READY_FALLBACK_MS));
        if fallback_flag.load(Ordering::SeqCst) {
            return;
        }

        let app = fallback_app.clone();
        let window = fallback_window.clone();
        let flag = fallback_flag.clone();
        let listener_id = fallback_listener_id.clone();
        // Show the exact window this gate was created for, never
        // `app.get_webview_window(LABEL)` — after a fast close-then-
        // reopen the label can resolve to a newer window whose renderer
        // hasn't emitted ready yet, and showing it would reintroduce
        // the flash. If the captured window has been destroyed, the
        // show call simply fails silently.
        let _ = fallback_app.run_on_main_thread(move || {
            show_main_window_once(
                &app,
                &window,
                &flag,
                &listener_id,
                #[cfg(target_os = "macos")]
                &fallback_work_area,
            );
        });
    });

    MainGate {
        did_show,
        listener_id,
        #[cfg(target_os = "macos")]
        work_area,
    }
}

// ---- geometry persistence --------------------------------------------------

/// Snapshot the window's current outer position + inner size into
/// `internal/state.json`. Failures are logged and swallowed because
/// losing window geometry is annoying but never user-data damaging.
///
/// The caller is responsible for rate-limiting; see
/// `maybe_persist_window_geometry` for the throttled variant used by
/// Moved/Resized handlers.
pub fn persist_window_geometry<R: Runtime>(window: &WebviewWindow<R>, app_state: &AppState) {
    let geometry = match read_geometry(window) {
        Ok(g) => g,
        Err(e) => {
            log::warn!("failed to read main window geometry: {e}");
            return;
        }
    };

    let _guard = match app_state.lock_store() {
        Ok(guard) => guard,
        Err(error) => {
            log::warn!("cannot persist geometry before storage recovery: {error}");
            return;
        }
    };
    let mut state_file = StateFile::load(&app_state.paths.state_file);
    state_file.window.main = Some(geometry);
    if let Err(e) = state_file.save(&app_state.paths.state_file) {
        log::warn!("failed to persist main window geometry: {e}");
        return;
    }

    // Stamp the last-persist marker so the throttle in
    // `maybe_persist_window_geometry` skips near-duplicates for the
    // next 200 ms.
    app_state
        .last_geometry_persist_ms
        .store(now_ms(), Ordering::Relaxed);
}

/// Throttled wrapper for the Moved/Resized hot path. At most one
/// write every `GEOMETRY_PERSIST_THROTTLE_MS` milliseconds. The
/// CloseRequested / ExitRequested / quit_app paths all bypass this
/// by calling `persist_window_geometry` directly, so the user's final
/// position before exit always lands on disk.
fn maybe_persist_window_geometry<R: Runtime>(window: &WebviewWindow<R>, app_state: &AppState) {
    let now = now_ms();
    let last = app_state.last_geometry_persist_ms.load(Ordering::Relaxed);
    if now.saturating_sub(last) < GEOMETRY_PERSIST_THROTTLE_MS {
        return;
    }
    persist_window_geometry(window, app_state);
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_geometry<R: Runtime>(window: &WebviewWindow<R>) -> Result<WindowGeometry, String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let maximized = window.is_maximized().unwrap_or(false);

    let logical_pos: LogicalPosition<f64> = pos.to_logical(scale);
    let logical_size: LogicalSize<f64> = size.to_logical(scale);

    Ok(WindowGeometry {
        x: logical_pos.x.round() as i32,
        y: logical_pos.y.round() as i32,
        width: logical_size.width.round().max(1.0) as u32,
        height: logical_size.height.round().max(1.0) as u32,
        maximized,
    })
}

// ---- main window creation --------------------------------------------------

/// Create the main window programmatically, starting it hidden so any
/// saved geometry can be applied before the compositor gets a visible
/// first frame. We deliberately *don't* declare the main window in
/// `tauri.conf.json` — doing it there means the window is created with
/// the conf-level defaults (centered, default size), and a subsequent
/// `set_position` call from `setup` can't avoid a one-frame flash
/// between the default position and the restored position.
///
/// Called once from `lib.rs::run` inside the Builder's setup hook.
/// Returns the freshly-created main window; the caller installs
/// event handlers on it.
pub fn create_main_window<R: Runtime>(
    app: &AppHandle<R>,
    app_state: &AppState,
) -> Result<WebviewWindow<R>, StorageError> {
    let state = StateFile::load(&app_state.paths.state_file);
    let saved = state.window.main;

    let monitors = app.available_monitors().unwrap_or_default();
    let saved_on_screen = saved
        .as_ref()
        .map(|g| geometry_is_visible_on_monitors(&monitors, g))
        .unwrap_or(false);

    let theme_pref = configured_theme(app_state);
    let initial_theme = theme_pref.unwrap_or(Theme::Light);
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::App("/".into()))
        .title("SwitchHosts")
        .min_inner_size(300.0, 200.0)
        .resizable(true)
        .theme(theme_pref)
        .background_color(background_color_for_theme(initial_theme))
        .visible(false)
        // Without this Tauri's OS-level drag-drop handler swallows
        // dragstart inside the webview, breaking the hosts tree's
        // HTML5 DnD reordering on the frontend.
        .disable_drag_drop_handler();

    #[cfg(target_os = "macos")]
    let mut builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // Tao's inset sizes the native titlebar; it is not the button center.
        // 22pt places the 14pt buttons at y=13..27, centered in the renderer's
        // 40px --swh-top-bar-height (including after resize/title changes).
        .traffic_light_position(tauri::LogicalPosition::new(12.0, 22.0));
    #[cfg(not(target_os = "macos"))]
    let mut builder = builder.decorations(false).shadow(true);

    if saved_on_screen {
        let geom = saved.as_ref().unwrap();
        builder = builder
            .position(geom.x as f64, geom.y as f64)
            .inner_size(geom.width as f64, geom.height as f64);
    } else {
        if saved.is_some() {
            log::info!(
                "saved main window geometry is off-screen — falling back to centered default"
            );
        }
        builder = builder.inner_size(800.0, 480.0).center();
    }

    let window = builder.build().map_err(|e| StorageError::Io {
        path: MAIN_WINDOW_LABEL.to_string(),
        reason: e.to_string(),
    })?;

    #[cfg(target_os = "macos")]
    disable_window_state_restoration(&window);

    // After build, ask the actual OS theme so users on `system` get the
    // real light/dark colour rather than the Light fallback above.
    if let Ok(theme) = window.theme() {
        let _ = window.set_background_color(Some(background_color_for_theme(theme)));
    }

    if let Some(geom) = saved {
        if saved_on_screen {
            apply_restored_geometry_before_show(&window, &geom, &monitors);
            if geom.maximized {
                let _ = window.maximize();
            }
        }
    }

    Ok(window)
}

/// Apply restored geometry while the main window is still hidden.
/// On macOS, Tauri's public `set_position` path queues an async
/// `setFrameTopLeftPoint:` call; `show()` can then win the race and
/// paint one frame on the default screen. Calling AppKit synchronously
/// here keeps the first visible frame on the restored display.
#[cfg(target_os = "macos")]
fn apply_restored_geometry_before_show<R: Runtime>(
    window: &WebviewWindow<R>,
    geom: &WindowGeometry,
    monitors: &[Monitor],
) {
    if MainThreadMarker::new().is_none() {
        log::warn!("cannot synchronously restore main window geometry off the main thread");
        apply_restored_geometry_fallback(window, geom);
        return;
    }

    let ns_window = match window.ns_window() {
        Ok(ptr) => ptr as *mut AnyObject,
        Err(e) => {
            log::warn!("failed to get native main window handle for geometry restore: {e}");
            apply_restored_geometry_fallback(window, geom);
            return;
        }
    };

    let Some((x, y)) =
        macos_top_left_coordinates_from_monitors(geom.x as f64, geom.y as f64, monitors)
    else {
        log::warn!("cannot synchronously restore main window geometry without monitor bounds");
        apply_restored_geometry_fallback(window, geom);
        return;
    };

    let size = NSSize::new(geom.width as f64, geom.height as f64);
    let point = NSPoint::new(x, y);
    unsafe {
        let _: () = msg_send![ns_window, setContentSize: size];
        let _: () = msg_send![ns_window, setFrameTopLeftPoint: point];
    }
}

#[cfg(not(target_os = "macos"))]
fn apply_restored_geometry_before_show<R: Runtime>(
    window: &WebviewWindow<R>,
    geom: &WindowGeometry,
    _monitors: &[Monitor],
) {
    apply_restored_geometry_fallback(window, geom);
}

fn apply_restored_geometry_fallback<R: Runtime>(window: &WebviewWindow<R>, geom: &WindowGeometry) {
    let _ = window.set_size(LogicalSize::new(geom.width as f64, geom.height as f64));
    let _ = window.set_position(LogicalPosition::new(geom.x as f64, geom.y as f64));
}

#[cfg(target_os = "macos")]
fn disable_window_state_restoration<R: Runtime>(window: &WebviewWindow<R>) {
    let window_for_task = window.clone();
    if let Err(e) = window.run_on_main_thread(move || {
        let ns_window = match window_for_task.ns_window() {
            Ok(ptr) => ptr as *mut AnyObject,
            Err(e) => {
                log::warn!("failed to get native main window handle for restoration policy: {e}");
                return;
            }
        };
        unsafe {
            let _: () = msg_send![ns_window, setRestorable: false];
        }
    }) {
        log::warn!("failed to schedule main window restoration policy: {e}");
    }
}

/// Bounds in the same top-left coordinate space that Tauri/tao's
/// `outer_position` and `set_position` use on macOS. This is not
/// exactly the same as AppKit `NSScreen::frame` points on Retina
/// displays, so keep native restore math tied to this helper.
#[derive(Clone, Copy, Debug, PartialEq)]
struct TauriMonitorBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn tauri_monitor_bounds(monitor: &Monitor) -> Option<TauriMonitorBounds> {
    let scale = monitor.scale_factor();
    let pos = monitor.position();
    let size = monitor.size();
    tauri_monitor_bounds_from_physical(pos.x, pos.y, size.width, size.height, scale)
}

fn tauri_monitor_bounds_from_physical(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
) -> Option<TauriMonitorBounds> {
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }

    Some(TauriMonitorBounds {
        x: x as f64 / scale,
        y: y as f64 / scale,
        width: width as f64 / scale,
        height: height as f64 / scale,
    })
}

fn geometry_overlaps_monitor_bounds(bounds: TauriMonitorBounds, geom: &WindowGeometry) -> bool {
    let overlaps_x = (geom.x as f64) < bounds.x + bounds.width
        && ((geom.x as f64) + geom.width as f64) > bounds.x;
    let overlaps_y = (geom.y as f64) < bounds.y + bounds.height
        && ((geom.y as f64) + geom.height as f64) > bounds.y;
    overlaps_x && overlaps_y
}

#[cfg(any(target_os = "macos", test))]
fn primary_tauri_screen_height_from_bounds(bounds: &[TauriMonitorBounds]) -> Option<f64> {
    bounds
        .iter()
        .copied()
        .find(|b| b.x <= 0.0 && 0.0 < b.x + b.width && b.y <= 0.0 && 0.0 < b.y + b.height)
        .map(|b| b.height)
}

#[cfg(target_os = "macos")]
fn primary_tauri_screen_height(monitors: &[Monitor]) -> Option<f64> {
    let bounds = monitors
        .iter()
        .filter_map(tauri_monitor_bounds)
        .collect::<Vec<_>>();
    primary_tauri_screen_height_from_bounds(&bounds)
}

#[cfg(any(target_os = "macos", test))]
fn macos_top_left_coordinates_from_tauri_height(
    x: f64,
    y: f64,
    primary_tauri_height: f64,
) -> (f64, f64) {
    (x, primary_tauri_height - y)
}

#[cfg(target_os = "macos")]
fn macos_top_left_coordinates_from_monitors(
    x: f64,
    y: f64,
    monitors: &[Monitor],
) -> Option<(f64, f64)> {
    primary_tauri_screen_height(monitors)
        .map(|height| macos_top_left_coordinates_from_tauri_height(x, y, height))
}

/// Conservative on-screen check: any monitor whose Tauri-coordinate
/// bounds overlap the saved geometry counts as "visible". Multi-
/// monitor disconnects / DPI changes between launches are the main
/// reason this matters — we don't want to restore a window onto a
/// monitor that's no longer plugged in.
fn geometry_is_visible_on_monitors(monitors: &[Monitor], geom: &WindowGeometry) -> bool {
    monitors
        .iter()
        .filter_map(tauri_monitor_bounds)
        .any(|bounds| geometry_overlaps_monitor_bounds(bounds, geom))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: f64, y: f64, width: f64, height: f64) -> TauriMonitorBounds {
        TauriMonitorBounds {
            x,
            y,
            width,
            height,
        }
    }

    fn geometry(x: i32, y: i32, width: u32, height: u32) -> WindowGeometry {
        WindowGeometry {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    #[test]
    fn retina_monitor_bounds_match_tauri_position_units() {
        // tao's macOS MonitorHandle::size() is built from
        // CGDisplay::pixels_wide/high as logical units, then converted
        // to PhysicalSize with the monitor scale factor. After Tauri
        // callers convert it back with that same scale factor, the
        // value matches tao's top-left position height.
        let primary =
            tauri_monitor_bounds_from_physical(0, 0, 5760, 3600, 2.0).expect("valid monitor scale");

        assert_eq!(primary, bounds(0.0, 0.0, 2880.0, 1800.0));
        assert_eq!(
            primary_tauri_screen_height_from_bounds(&[primary]),
            Some(1800.0)
        );
        assert_eq!(
            macos_top_left_coordinates_from_tauri_height(40.0, 1020.0, primary.height),
            (40.0, 780.0)
        );
    }

    #[test]
    fn macos_restore_keeps_negative_global_y_for_monitor_above_primary() {
        let primary = bounds(0.0, 0.0, 1440.0, 900.0);
        let above = bounds(0.0, -700.0, 1440.0, 700.0);
        let geom = geometry(100, -120, 800, 500);

        assert!(geometry_overlaps_monitor_bounds(above, &geom));
        assert_eq!(
            primary_tauri_screen_height_from_bounds(&[above, primary]),
            Some(900.0)
        );
        assert_eq!(
            macos_top_left_coordinates_from_tauri_height(100.0, -120.0, primary.height),
            (100.0, 1020.0)
        );
    }

    #[test]
    fn macos_restore_keeps_positive_global_y_for_monitor_below_primary() {
        let primary = bounds(0.0, 0.0, 1440.0, 900.0);
        let below = bounds(0.0, 900.0, 1440.0, 700.0);
        let geom = geometry(100, 950, 800, 500);

        assert!(geometry_overlaps_monitor_bounds(below, &geom));
        assert_eq!(
            primary_tauri_screen_height_from_bounds(&[below, primary]),
            Some(900.0)
        );
        assert_eq!(
            macos_top_left_coordinates_from_tauri_height(100.0, 950.0, primary.height),
            (100.0, -50.0)
        );
    }

    #[test]
    fn primary_height_is_none_when_no_monitor_contains_global_origin() {
        let detached = bounds(2000.0, 1000.0, 1440.0, 900.0);

        assert_eq!(primary_tauri_screen_height_from_bounds(&[detached]), None);
    }
}

// ---- macOS dock icon -------------------------------------------------------

/// Honour `hide_dock_icon`. Only meaningful on macOS — toggles the
/// Dock icon without changing the main window's visibility. Safe to
/// call at runtime because P2.B installed a tray icon as a permanent
/// way to summon the window back.
#[cfg(target_os = "macos")]
pub fn apply_dock_icon_policy<R: Runtime>(app: &AppHandle<R>, hide: bool) {
    let main_window_state = capture_main_window_dock_policy_state(app);
    if let Err(e) = app.set_dock_visibility(!hide) {
        log::warn!("failed to set dock visibility: {e}");
        return;
    }
    if !hide {
        set_webview_windows_can_hide(app, true);
    }
    restore_main_window_after_dock_policy(app, main_window_state);
    schedule_main_window_restore_after_dock_policy(app, main_window_state);
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
struct MainWindowDockPolicyState {
    user_hide_generation: u64,
    app_was_hidden: bool,
    was_visible: bool,
    was_minimized: bool,
    was_focused: bool,
}

#[cfg(target_os = "macos")]
impl MainWindowDockPolicyState {
    fn should_restore(self) -> bool {
        !self.app_was_hidden && self.was_visible && !self.was_minimized
    }
}

#[cfg(target_os = "macos")]
fn capture_main_window_dock_policy_state<R: Runtime>(
    app: &AppHandle<R>,
) -> MainWindowDockPolicyState {
    let user_hide_generation = MAIN_WINDOW_USER_HIDE_GENERATION.load(Ordering::Relaxed);
    let app_was_hidden = is_application_hidden(app);
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return MainWindowDockPolicyState {
            user_hide_generation,
            app_was_hidden,
            was_visible: false,
            was_minimized: false,
            was_focused: false,
        };
    };

    MainWindowDockPolicyState {
        user_hide_generation,
        app_was_hidden,
        was_visible: window.is_visible().unwrap_or(false),
        was_minimized: window.is_minimized().unwrap_or(false),
        was_focused: window.is_focused().unwrap_or(false),
    }
}

#[cfg(target_os = "macos")]
fn is_application_hidden<R: Runtime>(app: &AppHandle<R>) -> bool {
    if MainThreadMarker::new().is_some() {
        return is_application_hidden_on_main_thread();
    }

    let (tx, rx) = std::sync::mpsc::channel();
    if let Err(e) = app.run_on_main_thread(move || {
        let _ = tx.send(is_application_hidden_on_main_thread());
    }) {
        log::warn!("failed to schedule application hidden-state read: {e}");
        return false;
    }

    match rx.recv_timeout(Duration::from_millis(500)) {
        Ok(hidden) => hidden,
        Err(e) => {
            log::warn!("failed to read application hidden state from main thread: {e}");
            false
        }
    }
}

#[cfg(target_os = "macos")]
fn is_application_hidden_on_main_thread() -> bool {
    unsafe {
        let app: *mut AnyObject = msg_send![class!(NSRunningApplication), currentApplication];
        let hidden: bool = msg_send![app, isHidden];
        hidden
    }
}

#[cfg(target_os = "macos")]
fn restore_main_window_after_dock_policy<R: Runtime>(
    app: &AppHandle<R>,
    state: MainWindowDockPolicyState,
) {
    if !state.should_restore() {
        return;
    }
    let _ = app.show();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        if state.was_focused {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        } else {
            order_main_window_front_without_focus(&window);
        }
    }
}

#[cfg(target_os = "macos")]
fn order_main_window_front_without_focus<R: Runtime>(window: &WebviewWindow<R>) {
    let window_for_task = window.clone();
    let _ = window.run_on_main_thread(move || {
        let ns_window = match window_for_task.ns_window() {
            Ok(ptr) => ptr as *mut AnyObject,
            Err(e) => {
                log::warn!("failed to get native main window handle for dock policy restore: {e}");
                return;
            }
        };
        unsafe {
            let _: () = msg_send![ns_window, orderFront: std::ptr::null::<AnyObject>()];
        }
    });
}

#[cfg(target_os = "macos")]
fn set_webview_windows_can_hide<R: Runtime>(app: &AppHandle<R>, can_hide: bool) {
    for (label, window) in app.webview_windows() {
        let window_for_task = window.clone();
        let label_for_task = label.clone();
        if let Err(e) = window.run_on_main_thread(move || {
            let ns_window = match window_for_task.ns_window() {
                Ok(ptr) => ptr as *mut AnyObject,
                Err(e) => {
                    log::warn!(
                        "failed to get native window handle for canHide restore ({label_for_task}): {e}"
                    );
                    return;
                }
            };
            unsafe {
                let _: () = msg_send![ns_window, setCanHide: can_hide];
            }
        }) {
            log::warn!("failed to schedule canHide restore for {label}: {e}");
        }
    }
}

#[cfg(target_os = "macos")]
fn hide_app_after_restoring_window_hide_policy<R: Runtime>(app: &AppHandle<R>) {
    let app_for_task = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        for (label, window) in app_for_task.webview_windows() {
            let ns_window = match window.ns_window() {
                Ok(ptr) => ptr as *mut AnyObject,
                Err(e) => {
                    log::warn!(
                        "failed to get native window handle for app menu hide ({label}): {e}"
                    );
                    continue;
                }
            };
            unsafe {
                let _: () = msg_send![ns_window, setCanHide: true];
            }
        }
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, hide: std::ptr::null::<AnyObject>()];
        }
    }) {
        log::warn!("failed to schedule app menu hide: {e}");
    }
}

#[cfg(target_os = "macos")]
fn schedule_main_window_restore_after_dock_policy<R: Runtime>(
    app: &AppHandle<R>,
    state: MainWindowDockPolicyState,
) {
    if !state.should_restore() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        let user_hide_generation = MAIN_WINDOW_USER_HIDE_GENERATION.load(Ordering::Relaxed);
        if user_hide_generation != state.user_hide_generation {
            return;
        }
        if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            if window.is_minimized().unwrap_or(false) {
                return;
            }
        }
        restore_main_window_after_dock_policy(&app, state);
    });
}

// ---- single instance handler -----------------------------------------------

/// Callback registered with `tauri-plugin-single-instance`. A second
/// invocation of SwitchHosts focuses the existing main window instead
/// of creating a duplicate.
///
/// Exception (#997): when macOS login restore and the login LaunchAgent
/// race, whichever process loses the single-instance race arrives here —
/// and if that loser is the LaunchAgent's, its argv carries
/// `LOGIN_LAUNCH_ARG`. That signal comes from the login machinery, not
/// the user, so honouring it would pop the main window a hide_at_launch
/// user asked to keep hidden. A user-initiated second launch (Finder,
/// `open -n`, desktop shortcut) never carries the marker and still
/// focuses the window immediately, at any time.
pub fn on_second_instance<R: Runtime + 'static>(
    app: &AppHandle<R>,
    args: Vec<String>,
    cwd: String,
) {
    if args.iter().any(|arg| arg == CLI_STORAGE_CHANGED_ARG) {
        crate::storage_watch::request_reload(app);
        return;
    }
    focus_main_on_second_instance(app, args, cwd);
}

pub fn focus_main_on_second_instance<R: Runtime + 'static>(
    app: &AppHandle<R>,
    args: Vec<String>,
    _cwd: String,
) {
    if args.iter().any(|arg| arg == LOGIN_LAUNCH_ARG) {
        log::info!(
            "ignoring duplicate login-launch instance — the login machinery started it, not the user"
        );
        return;
    }
    show_main_window(app);
}

/// Show path for macOS `RunEvent::Reopen`. A Dock click on an app whose
/// main window is hidden must re-show it — but right after a hidden
/// login launch, loginwindow's restore machinery delivers the exact same
/// reopen Apple Event (#997), and AppKit gives us nothing to tell them
/// apart. The login-launch grace window armed at setup is that signal:
/// inside it, reopen pings are system noise; outside it (or in any
/// manually-started session, where it is never armed) a reopen is a real
/// user action and shows the window immediately.
#[cfg(target_os = "macos")]
pub fn show_main_on_reopen<R: Runtime + 'static>(app: &AppHandle<R>) {
    if login_launch_show_suppressed() {
        log::info!("ignoring macOS reopen during the login-launch grace window");
        return;
    }
    show_main_window(app);
}

/// One-time migration for existing users (#997): LaunchAgent plists
/// written before `LOGIN_LAUNCH_ARG` existed start the app with a bare
/// argv, so neither the duplicate-instance marker check nor the grace
/// window can engage. If the agent file is live but predates the marker,
/// rewrite it through the autostart plugin — idempotent: same label,
/// same path, args now included.
#[cfg(target_os = "macos")]
pub fn ensure_launch_agent_carries_login_launch_arg<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_autostart::ManagerExt;

    let Some(home) = dirs::home_dir() else {
        return;
    };
    let plist = home
        .join("Library")
        .join("LaunchAgents")
        .join(format!("{}.plist", app.package_info().name));
    let needs_marker = match std::fs::read_to_string(&plist) {
        Ok(contents) => !contents.contains(LOGIN_LAUNCH_ARG),
        // No agent file — launch-at-login is off (or was turned off in
        // System Settings); nothing to migrate.
        Err(_) => false,
    };
    if !needs_marker {
        return;
    }
    match app.autolaunch().enable() {
        Ok(()) => log::info!("rewrote the login LaunchAgent to carry the login-launch marker"),
        Err(e) => {
            log::warn!("failed to rewrite the login LaunchAgent with the login-launch marker: {e}")
        }
    }
}

/// When SwitchHosts is configured to start through a macOS LaunchAgent,
/// prevent AppKit's logout/login restoration from launching a second copy.
/// Dock `Reopen` remains a user action and still flows through
/// `focus_main_on_second_instance` immediately.
pub fn apply_launch_at_login_relaunch_policy<R: Runtime>(
    app: &AppHandle<R>,
    launch_at_login: bool,
) {
    #[cfg(target_os = "macos")]
    {
        let previous = RELAUNCH_ON_LOGIN_DISABLED.swap(launch_at_login, Ordering::SeqCst);
        if previous == launch_at_login {
            return;
        }

        if let Err(e) = set_relaunch_on_login_disabled(app, launch_at_login) {
            RELAUNCH_ON_LOGIN_DISABLED.store(previous, Ordering::SeqCst);
            log::warn!("failed to apply macOS relaunch-on-login policy: {e}");
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, launch_at_login);
    }
}

#[cfg(target_os = "macos")]
fn set_relaunch_on_login_disabled<R: Runtime>(
    app: &AppHandle<R>,
    disabled: bool,
) -> Result<(), tauri::Error> {
    if MainThreadMarker::new().is_some() {
        set_relaunch_on_login_disabled_on_main_thread(disabled);
        return Ok(());
    }

    app.run_on_main_thread(move || {
        set_relaunch_on_login_disabled_on_main_thread(disabled);
    })
}

#[cfg(target_os = "macos")]
fn set_relaunch_on_login_disabled_on_main_thread(disabled: bool) {
    unsafe {
        let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        if disabled {
            let _: () = msg_send![ns_app, disableRelaunchOnLogin];
        } else {
            let _: () = msg_send![ns_app, enableRelaunchOnLogin];
        }
    }
}

// ---- run-event hook for Cmd+Q / system shutdown ---------------------------

/// Hook registered with `app.run` so that geometry is persisted on
/// every exit-request path, even the ones that bypass our explicit
/// quit_app command (Cmd+Q on macOS, log-off / shutdown sequences).
pub fn persist_on_exit_requested<R: Runtime>(app: &AppHandle<R>) {
    let app_state = app.state::<AppState>();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        persist_window_geometry(&window, app_state.inner());
    }
}

/// Shared "user explicitly asked to quit" path used by the renderer's
/// `quit_app` command, the tray Quit item, and the application menu's
/// Quit item. Sets `is_will_quit` so the `CloseRequested` handler stops
/// intercepting closes as "hide" and the `ExitRequested` hook stops
/// preventing the exit, then asks Tauri to terminate.
pub fn quit_app<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        persist_window_geometry(&window, state.inner());
    }
    state.is_will_quit.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Mark the main window as hidden-to-tray without going through a
/// close event. Called from `lib.rs::setup` when `hide_at_launch` is
/// on so the main window is skipped at startup entirely — its webview
/// process never loads until the user explicitly brings it up from
/// the tray. From that point on the flag behaves exactly the same as
/// when a lightweight-mode close sets it: `show_main_window`'s
/// rebuild path is the canonical clear point, and the exit-guard
/// machinery in `RunEvent::WindowEvent::CloseRequested` /
/// `RunEvent::ExitRequested` keeps the app alive in the tray across
/// auxiliary-window closes.
pub fn enter_hidden_to_tray_state() {
    MAIN_WINDOW_LIGHTWEIGHT_HIDDEN.store(true, Ordering::SeqCst);
}

/// Called from `RunEvent::WindowEvent::CloseRequested` for every
/// webview the runtime is about to close. If the main window is in
/// the hide-to-tray state *and* the window being closed is currently
/// the last live webview, arm the short-lived exit guard so the
/// imminent `ExitRequested` can be `prevent_exit`-ed without also
/// blocking unrelated exit signals (Dock → Quit, shutdown).
///
/// Per-window `on_window_event` listeners run before
/// `RunEvent::WindowEvent` (see tauri-runtime-wry `on_close_requested`),
/// so when this is called for the main window, the lightweight-hidden
/// state has already been set by `install_main_window_handlers`.
pub fn arm_lightweight_exit_guard_if_last_window<R: Runtime>(
    app: &AppHandle<R>,
    closing_label: &str,
) {
    if !MAIN_WINDOW_LIGHTWEIGHT_HIDDEN.load(Ordering::SeqCst) {
        return;
    }
    let other_alive = app
        .webview_windows()
        .keys()
        .any(|label| label.as_str() != closing_label);
    if !other_alive {
        EXPECT_LIGHTWEIGHT_EXIT.store(true, Ordering::SeqCst);
    }
}

/// Swap-take the short-lived exit guard set by
/// `arm_lightweight_exit_guard_if_last_window`. Used by the
/// `ExitRequested` run-event hook.
pub fn take_expecting_lightweight_exit() -> bool {
    EXPECT_LIGHTWEIGHT_EXIT.swap(false, Ordering::SeqCst)
}
