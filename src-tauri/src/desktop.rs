// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

mod audio;
mod config;
mod correction;
mod db;
mod groq;
mod hotkey;
mod inject;
#[cfg(target_os = "windows")]
mod keyboard_hook;
#[cfg(target_os = "windows")]
mod mouse_hook;
mod command_mode;
mod local_models;
mod local_stt;
mod model_config;
mod stt;
#[cfg(target_os = "linux")]
mod linux_env;
mod feedback;
mod telemetry;
mod uia;
mod window_info;

use crate::audio::Recorder;
use crate::config::{CleanupMode, Config};
use crate::hotkey::{HotkeyEvent, HotkeySet, ParsedHotkey};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use minisign_verify::{PublicKey, Signature};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
#[cfg(not(target_os = "macos"))]
use tauri::LogicalPosition;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_notification::NotificationExt;

const OVERLAY_WIDTH: f64 = 240.0;
const OVERLAY_HEIGHT: f64 = 48.0;
// Gap between the pill and the top of the taskbar / work area.
const OVERLAY_BOTTOM_MARGIN: f64 = 4.0;
// Gap from the left/right screen edge for the "left"/"right" side docks —
// wider than OVERLAY_BOTTOM_MARGIN since a side inset needs to clear other
// taskbar-anchored icons/widgets, not just sit slightly above the
// taskbar's own top edge.
const OVERLAY_SIDE_MARGIN: f64 = 16.0;
// Side-dock ("vertical") window footprint. Unlike bottom mode — which
// resizes live for the language dropdown (see set_overlay_height) — this
// is a fixed bounding box sized to fit every internal state (idle
// capsule, hover icon-stack, active expanded pill, open dropdown) via
// flex layout inside it, so switching between those states never needs a
// live backend resize; only switching anchor (bottom/left/right) does.
// 220 was too tight: the language dropdown (needs ~44px clearance off
// the docked edge + its own 160px width, see Overlay.css) had nowhere
// left to go and got clipped against the window's own opposite edge —
// windows never paint past their own bounds regardless of which screen
// edge they're docked to. 260 leaves real margin on both sides.
const OVERLAY_V_WIDTH: f64 = 260.0;
const OVERLAY_V_HEIGHT: f64 = 300.0;
// This is the same public updater key embedded in tauri.conf.json. Keeping
// it here lets a cached package be verified again before an installation
// after a shutdown, rather than trusting application-cache contents.
const UPDATER_PUBLIC_KEY_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRCMEQ1M0FFRUNEQkJEQ0IKUldUTHZkdnNybE1OUzRMUXZzS08wM1Q4a0YrNWpaMXM3S2l5VTRsS1ptWVBjZDArMXF4bTJnS3QK";

pub struct AppState {
    config: Arc<Mutex<Config>>,
    hotkeys: Arc<Mutex<HotkeySet>>,
    /// Sender feeding the orchestrator. Stored so that re-registering
    /// shortcuts after a settings change reuses the same channel.
    hotkey_tx: std::sync::mpsc::Sender<HotkeyEvent>,
    /// Status of each transform slot hotkey (filled after every
    /// re-registration). The Transforms UI reads this to label cards.
    transform_slot_statuses: Arc<Mutex<Vec<hotkey::TransformSlotStatus>>>,
    icons: Arc<IconVariants>,
    db: db::Db,
    /// Cached compiled dictionary + snippet regexes. Saves ~50ms per
    /// dictation vs. recompiling from the DB row each time. Invalidated
    /// whenever a CRUD command on those tables runs.
    regex_cache: Arc<db::RegexCache>,
    /// Mode-B auto-update slot. The background watcher (see
    /// `spawn_update_watcher`) downloads new installers into here on
    /// discovery. The frontend banner reads `version` to render, and the
    /// "Install & restart" button consumes the `Update` to run the
    /// installer. When `Some`, an update is sitting on disk waiting to
    /// be applied — the user picks the moment.
    staged_update: Arc<Mutex<Option<StagedUpdate>>>,
    /// While `Some((offset_x, offset_y))`, a drag-to-reposition gesture on
    /// the overlay pill is in progress: the offset is the grab point
    /// relative to the window's top-left at drag start (logical px), so
    /// the window can be moved to follow the cursor without snapping its
    /// origin under the pointer. `None` means no drag is active — this
    /// doubles as the flag the hover-watcher polling loop checks every
    /// tick to decide whether to drive the window itself (dragging) or
    /// run its normal hover/click-through logic (not dragging).
    overlay_drag: Arc<Mutex<Option<(f64, f64)>>>,
}

/// A downloaded-but-not-yet-installed update. Holds the Tauri `Update`
/// handle (so we can call `install` later) alongside the already-downloaded
/// installer bytes and a stable version string for the UI.
pub struct StagedUpdate {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
    pub version: String,
}

/// The signed release identity stored next to a verified package in the
/// per-user cache. The package itself is never installed until this
/// signature verifies again on a later launch.
#[derive(Debug, Serialize, Deserialize)]
struct PersistedUpdate {
    version: String,
    signature: String,
}

fn pending_update_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("updates"))
        .map_err(|e| format!("update cache path: {e}"))
}

fn pending_update_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let dir = pending_update_dir(app)?;
    Ok((dir.join("pending-update.bin"), dir.join("pending-update.json")))
}

fn pending_update_exists(app: &AppHandle) -> bool {
    pending_update_paths(app)
        .map(|(package, metadata)| package.is_file() && metadata.is_file())
        .unwrap_or(false)
}

fn clear_persisted_update(app: &AppHandle) {
    let Ok((package, metadata)) = pending_update_paths(app) else {
        return;
    };
    let _ = std::fs::remove_file(package);
    let _ = std::fs::remove_file(metadata);
}

fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    let temporary = path.with_extension("next");
    let mut file = std::fs::File::create(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);

    // Windows does not replace an existing destination during rename. The
    // destination is a fixed, private cache path; losing an older staged
    // package here is safe because the signed release can be fetched again.
    if path.exists() {
        std::fs::remove_file(path)?;
    }
    std::fs::rename(temporary, path)
}

fn verify_update_package(bytes: &[u8], signature_b64: &str) -> Result<(), String> {
    let public_key_text = BASE64
        .decode(UPDATER_PUBLIC_KEY_B64)
        .map_err(|e| format!("decode updater public key: {e}"))?;
    let public_key_text = std::str::from_utf8(&public_key_text)
        .map_err(|e| format!("read updater public key: {e}"))?;
    let public_key = PublicKey::decode(public_key_text)
        .map_err(|e| format!("parse updater public key: {e}"))?;
    let signature_text = BASE64
        .decode(signature_b64)
        .map_err(|e| format!("decode update signature: {e}"))?;
    let signature_text = std::str::from_utf8(&signature_text)
        .map_err(|e| format!("read update signature: {e}"))?;
    let signature = Signature::decode(signature_text)
        .map_err(|e| format!("parse update signature: {e}"))?;

    public_key
        .verify(bytes, &signature, true)
        .map_err(|e| format!("update signature verification failed: {e}"))
}

fn persist_verified_update(
    app: &AppHandle,
    version: &str,
    signature: &str,
    bytes: &[u8],
) -> Result<(), String> {
    // `Update::download` verifies this too. Repeating it here keeps this
    // persistence boundary explicit: no unverified bytes enter the cache.
    verify_update_package(bytes, signature)?;

    let (package, metadata) = pending_update_paths(app)?;
    let dir = package
        .parent()
        .ok_or_else(|| "update cache package has no parent directory".to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("create update cache: {e}"))?;

    let record = serde_json::to_vec(&PersistedUpdate {
        version: version.to_owned(),
        signature: signature.to_owned(),
    })
    .map_err(|e| format!("serialize cached update: {e}"))?;
    write_atomically(&package, bytes).map_err(|e| format!("cache update package: {e}"))?;
    if let Err(e) = write_atomically(&metadata, &record) {
        let _ = std::fs::remove_file(&package);
        return Err(format!("cache update metadata: {e}"));
    }
    Ok(())
}

fn load_persisted_update(app: &AppHandle) -> Result<Option<(PersistedUpdate, Vec<u8>)>, String> {
    let (package, metadata) = pending_update_paths(app)?;
    if !package.exists() && !metadata.exists() {
        return Ok(None);
    }
    if !package.is_file() || !metadata.is_file() {
        clear_persisted_update(app);
        return Err("incomplete cached update discarded".into());
    }

    let record = std::fs::read(&metadata).map_err(|e| format!("read cached update metadata: {e}"))?;
    let record = serde_json::from_slice::<PersistedUpdate>(&record)
        .map_err(|e| format!("parse cached update metadata: {e}"))?;
    let bytes = std::fs::read(&package).map_err(|e| format!("read cached update package: {e}"))?;
    Ok(Some((record, bytes)))
}

struct PendingDictation {
    started_at: Instant,
    foreground_app: Option<String>,
    foreground_app_display: Option<String>,
    language: String,
    mode: CleanupMode,
    /// Started from the command hotkey: on release the recording is run as a
    /// command (command_mode::run) instead of being transcribed as dictation.
    command: bool,
}

struct IconVariants {
    active: OwnedIcon,
    no_key: OwnedIcon,
    // Shown in the tray while a dictation is in flight — the Wayland
    // "listening" cue, since the overlay pill can't render there. Teal-
    // tinted so it reads as "live" and never collides with the red
    // no-key state. Only ever read on Linux/Wayland; built everywhere to
    // keep the struct uniform.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    recording: OwnedIcon,
}

#[derive(Clone)]
struct OwnedIcon {
    rgba: Vec<u8>,
    width: u32,
    height: u32,
}

impl OwnedIcon {
    fn from_image(img: &Image<'_>) -> Self {
        Self {
            rgba: img.rgba().to_vec(),
            width: img.width(),
            height: img.height(),
        }
    }
    fn to_image(&self) -> Image<'static> {
        Image::new_owned(self.rgba.clone(), self.width, self.height)
    }
    fn tinted_red(&self) -> Self {
        let mut rgba = self.rgba.clone();
        for chunk in rgba.chunks_exact_mut(4) {
            if chunk[3] == 0 {
                continue;
            }
            // Pull each opaque pixel toward a muted red.
            chunk[0] = (((chunk[0] as u32) + 220 * 2) / 3) as u8;
            chunk[1] = ((chunk[1] as u32) / 3) as u8;
            chunk[2] = ((chunk[2] as u32) / 3) as u8;
        }
        Self {
            rgba,
            width: self.width,
            height: self.height,
        }
    }
    /// Pull each opaque pixel toward the brand teal (#5EC8C0). Used for
    /// the Wayland tray "listening" cue — a live/active colour that stays
    /// distinct from the red no-key state.
    fn tinted_accent(&self) -> Self {
        let mut rgba = self.rgba.clone();
        for chunk in rgba.chunks_exact_mut(4) {
            if chunk[3] == 0 {
                continue;
            }
            chunk[0] = (((chunk[0] as u32) + 0x5e * 2) / 3) as u8;
            chunk[1] = (((chunk[1] as u32) + 0xc8 * 2) / 3) as u8;
            chunk[2] = (((chunk[2] as u32) + 0xc0 * 2) / 3) as u8;
        }
        Self {
            rgba,
            width: self.width,
            height: self.height,
        }
    }
}

#[derive(Clone, Serialize)]
struct StatusPayload {
    state: &'static str,
    message: Option<String>,
}

fn emit_status(app: &AppHandle, state: &'static str, message: Option<String>) {
    tracing::debug!("emit_status: state={state}");
    let _ = app.emit(
        "bulbul-status",
        StatusPayload {
            state,
            message: message.clone(),
        },
    );
    // Respect the user's "hide tray icon" mode: when on, the overlay
    // window is hidden during idle and shown only while a dictation is
    // in flight. When off (default), the overlay stays visible across
    // every state.
    apply_overlay_visibility_for_state(app, state);
    // Wayland has no overlay pill, so mirror the dictation state onto the
    // system tray icon (or a one-shot notification when there's no tray).
    // No-op everywhere else.
    set_tray_activity(app, state);
    // Force the overlay above Bulbul's own main window when an active state
    // begins. `always_on_top: true` was set at window creation but Windows
    // doesn't reliably honour that between same-process windows — we have
    // to call SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE) ourselves, and
    // dispatch it to the UI thread (some Win32 calls are flaky cross-thread).
    if matches!(state, "listening" | "processing" | "injecting") {
        let app_for_top = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(overlay) = app_for_top.get_webview_window("overlay") {
                bring_overlay_to_top(&overlay);
            } else {
                tracing::warn!("emit_status: no overlay window found for state={state}");
            }
        });
    }
    // After a terminal state, fall back to idle so the overlay shrinks.
    // Re-enter emit_status (not just app.emit) so the visibility logic
    // fires on the idle transition too.
    if matches!(state, "done" | "error") {
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1100)).await;
            emit_status(&app_clone, "idle", None);
        });
    }
}

/// Show or hide the overlay window based on the current dictation state
/// and the user's `hide_tray` preference. When `hide_tray` is on, the
/// overlay is hidden during `idle` so the screen is clean, and shown for
/// every active state so the user always gets visual feedback while
/// dictating. When `hide_tray` is off, the overlay stays visible at all
/// times (idle just shows the small pill).
fn apply_overlay_visibility_for_state(app: &AppHandle, state: &str) {
    // Mirrors the current dictation state for the idle working-set
    // trimmer (see `spawn_idle_working_set_trimmer`), which must never
    // fire while a dictation is in flight. `emit_status` runs this on
    // every single state transition, so this is as current as the
    // dictation pipeline itself.
    RECORDING_ACTIVE.store(state != "idle", std::sync::atomic::Ordering::Relaxed);

    let hide_tray = app.state::<AppState>().config.lock().hide_tray;
    let Some(overlay) = app.get_webview_window("overlay") else { return; };
    let should_show = !hide_tray || state != "idle";
    let result = if should_show { show_overlay(&overlay) } else { hide_overlay(&overlay) };
    if let Err(e) = result {
        tracing::warn!("overlay visibility toggle failed (state={state}): {e}");
    }
    // Idle memory: the pill is visible most of the time (unless hide_tray
    // is on) but only actually *doing* anything during listening/
    // processing/injecting. Trim it the rest of the time; restore full
    // performance the moment a dictation state starts.
    set_webview_memory_level(&overlay, state == "idle");
    // X11 window managers re-place a window every time it's mapped, so the
    // position set at creation is thrown away on the next show and the pill
    // reappears wherever the WM likes (seen on Cinnamon: mid-screen, and
    // somewhere new after each hide/unhide). Re-assert it on every show —
    // cheap, and a no-op when it's already in the right spot.
    if should_show {
        position_overlay(app);
    }
}

fn show_overlay(overlay: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    return overlay.run_on_main_thread(|| {
        if let Some(panel) = mac_overlay_panel() {
            panel.orderFrontRegardless();
        }
    });
    #[cfg(not(target_os = "macos"))]
    overlay.show()
}

fn hide_overlay(overlay: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    return overlay.run_on_main_thread(|| {
        if let Some(panel) = mac_overlay_panel() {
            panel.orderOut(None);
        }
    });
    #[cfg(not(target_os = "macos"))]
    overlay.hide()
}

/// Ask WebView2 to trim a window's memory footprint while it's hidden or
/// idle (`low = true`), or restore full performance right before it needs
/// to be responsive again (`low = false`). This is Microsoft's own
/// officially documented API for exactly this — WebView2 Runtime
/// ≥114.0.1823.32's `ICoreWebView2_19::SetMemoryUsageTargetLevel` (see
/// https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.memoryusagetargetlevel).
/// Unlike destroying/recreating a window (real state loss, real reload
/// cost) or lazily building one (previously caused a WebView white-screen
/// hang — see the comment on `setup_scratchpad_window`), this leaves the
/// WebView, its JS state, and any live listeners completely untouched:
/// "Low" just tells the engine's own memory manager it can be more
/// aggressive about trimming caches; scripts keep running. That also
/// makes a missed or misordered call here safe by construction — the
/// window still works normally, it just holds onto some reclaimable
/// memory a little longer.
///
/// `with_webview` runs the closure on the main thread and is a no-op if
/// the window is already gone; an older WebView2 Runtime without this API
/// (or a version-mismatched COM cast) is likewise a silent no-op, not an
/// error — see `WebViewExtWindows::set_memory_usage_level`'s own doc
/// comment in wry, which this mirrors since Tauri doesn't expose the
/// underlying `wry::WebView` itself, only `PlatformWebview`'s
/// `controller()`/`environment()` accessors.
#[cfg(target_os = "windows")]
fn set_webview_memory_level(window: &tauri::WebviewWindow, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL, ICoreWebView2_19,
    };
    use windows_core::Interface;

    let level = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL(if low { 1 } else { 0 });
    let _ = window.with_webview(move |pw| {
        let controller = pw.controller();
        unsafe {
            let Ok(webview) = controller.CoreWebView2() else { return; };
            let Ok(webview19) = webview.cast::<ICoreWebView2_19>() else { return; };
            let _ = webview19.SetMemoryUsageTargetLevel(level);
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn set_webview_memory_level(_window: &tauri::WebviewWindow, _low: bool) {}

/// Pull the overlay to the very top of the system z-order without taking
/// focus. We do this via raw FFI to avoid a HWND type mismatch between
/// Tauri's bundled `windows` crate version and our own.
fn bring_overlay_to_top(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::c_void;
        type HwndPtr = *mut c_void;
        const HWND_TOPMOST: HwndPtr = -1isize as HwndPtr;
        const SWP_NOMOVE: u32 = 0x0002;
        const SWP_NOSIZE: u32 = 0x0001;
        const SWP_NOACTIVATE: u32 = 0x0010;
        const SWP_SHOWWINDOW: u32 = 0x0040;

        #[link(name = "user32")]
        extern "system" {
            fn SetWindowPos(
                h_wnd: HwndPtr,
                h_wnd_insert_after: HwndPtr,
                x: i32,
                y: i32,
                cx: i32,
                cy: i32,
                u_flags: u32,
            ) -> i32;
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn GetLastError() -> u32;
        }

        let hwnd = match window.hwnd() {
            Ok(h) => h.0 as HwndPtr,
            Err(e) => {
                tracing::warn!("could not get overlay HWND: {e:#}");
                return;
            }
        };
        let result = unsafe {
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
        };
        if result == 0 {
            let err = unsafe { GetLastError() };
            tracing::warn!("SetWindowPos(TOPMOST) failed: GetLastError={err}, hwnd={hwnd:?}");
        } else {
            tracing::info!("SetWindowPos(TOPMOST) ok for overlay hwnd={hwnd:?}");
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

/// True for the two anchors that dock the pill to a screen edge with a
/// vertical internal layout ("left"/"right"), false for "bottom-center"
/// (or anything unrecognized, which falls back to bottom-center rather
/// than leaving the pill off-screen — a stale value from a future
/// version, a hand-edited config).
fn is_vertical_anchor(anchor: &str) -> bool {
    matches!(anchor, "left" | "right")
}

/// Target (x, y, width, height) for the overlay window given its anchor.
/// "left"/"right" vertically center a narrow window against that screen
/// edge; anything else bottom-centers the familiar horizontal pill.
fn overlay_geometry(anchor: &str, logical_w: f64, logical_h: f64, anchor_bottom: f64) -> (f64, f64, f64, f64) {
    match anchor {
        "left" => {
            let y = (logical_h - OVERLAY_V_HEIGHT) / 2.0;
            (OVERLAY_SIDE_MARGIN, y, OVERLAY_V_WIDTH, OVERLAY_V_HEIGHT)
        }
        "right" => {
            let y = (logical_h - OVERLAY_V_HEIGHT) / 2.0;
            let x = logical_w - OVERLAY_V_WIDTH - OVERLAY_SIDE_MARGIN;
            (x, y, OVERLAY_V_WIDTH, OVERLAY_V_HEIGHT)
        }
        _ => {
            let x = (logical_w - OVERLAY_WIDTH) / 2.0;
            let y = anchor_bottom - OVERLAY_HEIGHT - OVERLAY_BOTTOM_MARGIN;
            (x, y, OVERLAY_WIDTH, OVERLAY_HEIGHT)
        }
    }
}

/// Nearest of the three canonical dock points to a window whose current
/// (logical) center sits at (cx, cy) — used both to preview the drop
/// target live while dragging and to decide where a released drag
/// actually snaps. Plain nearest-neighbor against each anchor's own
/// resting center point, not a hand-tuned threshold grid, so "drag
/// further right" monotonically favors "right" with no dead zones.
fn nearest_overlay_zone(cx: f64, cy: f64, logical_w: f64, logical_h: f64) -> &'static str {
    let candidates: [(&'static str, f64, f64); 3] = [
        ("bottom-center", logical_w / 2.0, logical_h),
        ("left", 0.0, logical_h / 2.0),
        ("right", logical_w, logical_h / 2.0),
    ];
    candidates
        .into_iter()
        .min_by(|a, b| {
            let da = (a.1 - cx).powi(2) + (a.2 - cy).powi(2);
            let db = (b.1 - cx).powi(2) + (b.2 - cy).powi(2);
            da.total_cmp(&db)
        })
        .map(|(name, _, _)| name)
        .unwrap_or("bottom-center")
}

#[cfg(not(target_os = "macos"))]
fn overlay_monitor(window: &tauri::WebviewWindow) -> Option<tauri::Monitor> {
    window.primary_monitor().ok().flatten()
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.available_monitors().ok()?.into_iter().next())
}

#[cfg(target_os = "macos")]
fn position_overlay(app: &AppHandle) {
    place_mac_overlay(app, MacOverlayPlacement::Pointer, None, true);
    let anchor = app.state::<AppState>().config.lock().overlay_position.clone();
    let _ = app.emit("overlay-position-changed", anchor);
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
enum MacOverlayPlacement {
    Startup,
    FollowPointer,
    Current,
    Pointer,
}

#[cfg(target_os = "macos")]
fn place_mac_overlay(app: &AppHandle, placement: MacOverlayPlacement, height: Option<f64>, reset_size: bool) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen, NSWindow};
    let Some(mtm) = MainThreadMarker::new() else {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            place_mac_overlay(&handle, placement, height, reset_size);
        });
        return;
    };
    let Some(overlay) = app.get_webview_window("overlay") else { return };
    let Ok(ptr) = overlay.ns_window() else { return };
    let Some(window) = mac_overlay_panel() else { return };
    // Mirror geometry on Tauri's hidden window for its monitor and drag APIs.
    let tauri_window = unsafe { &*ptr.cast::<NSWindow>() };
    if !reset_size && height.is_none()
        && (!window.isVisible()
            || RECORDING_ACTIVE.load(std::sync::atomic::Ordering::Relaxed)
            || app.state::<AppState>().overlay_drag.lock().is_some())
    {
        return;
    }
    let screens = NSScreen::screens(mtm);
    let mouse = NSEvent::mouseLocation();
    let pointer_screen = screens.iter().find(|screen| {
        let frame = screen.frame();
        (frame.origin.x..frame.origin.x + frame.size.width).contains(&mouse.x)
            && (frame.origin.y..frame.origin.y + frame.size.height).contains(&mouse.y)
    });
    // Remember the pointer's display at launch so a pointer already on an
    // external display doesn't pull the pill away from the main screen.
    thread_local! {
        static LAST_POINTER_SCREEN: std::cell::Cell<Option<objc2_foundation::NSRect>> =
            const { std::cell::Cell::new(None) };
    }
    let pointer_frame = pointer_screen.as_ref().map(|screen| screen.frame());
    let target = match placement {
        MacOverlayPlacement::Startup => {
            LAST_POINTER_SCREEN.set(pointer_frame);
            screens.iter().next()
        }
        MacOverlayPlacement::FollowPointer if LAST_POINTER_SCREEN.replace(pointer_frame) == pointer_frame => {
            window.screen().or(pointer_screen)
        }
        MacOverlayPlacement::Current => window.screen().or(pointer_screen),
        MacOverlayPlacement::FollowPointer | MacOverlayPlacement::Pointer => pointer_screen,
    }.or_else(|| screens.iter().next());
    let Some(screen) = target else { return };
    // visibleFrame excludes the Dock and menu bar on this particular display.
    let area = screen.visibleFrame();
    let anchor = app.state::<AppState>().config.lock().overlay_position.clone();
    let current = window.frame();
    let height = height.or_else(|| (!reset_size).then_some(current.size.height));
    let frame = mac_overlay_frame(&anchor, area, height);
    if current != frame {
        window.setFrame_display(frame, true);
    }
    if tauri_window.frame() != frame {
        tauri_window.setFrame_display(frame, false);
    }
}

#[cfg(target_os = "macos")]
fn mac_overlay_frame(
    anchor: &str,
    area: objc2_foundation::NSRect,
    height: Option<f64>,
) -> objc2_foundation::NSRect {
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let (x, y, width, default_height) =
        overlay_geometry(anchor, area.size.width, area.size.height, area.size.height);
    let height = height.unwrap_or(default_height);
    let bottom = if is_vertical_anchor(anchor) {
        area.size.height - y - height
    } else {
        OVERLAY_BOTTOM_MARGIN
    };
    NSRect::new(
        NSPoint::new(area.origin.x + x, area.origin.y + bottom),
        NSSize::new(width, height),
    )
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn mac_overlay_respects_secondary_display_work_area() {
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    let area = NSRect::new(NSPoint::new(-1600.0, 85.0), NSSize::new(1600.0, 950.0));
    let resting = mac_overlay_frame("bottom-center", area, None);
    let expanded = mac_overlay_frame("bottom-center", area, Some(220.0));
    assert_eq!(resting.origin.x + resting.size.width / 2.0, -800.0);
    assert_eq!(resting.origin.y, 85.0 + OVERLAY_BOTTOM_MARGIN);
    assert_eq!(expanded.origin, resting.origin);
    assert_eq!(expanded.size.height, 220.0);
    let left = mac_overlay_frame("left", area, None);
    assert_eq!(left.origin.x, -1600.0 + OVERLAY_SIDE_MARGIN);
}

#[cfg(not(target_os = "macos"))]
fn position_overlay(app: &AppHandle) {
    let Some(window) = app.get_webview_window("overlay") else {
        return;
    };
    let Some(monitor) = overlay_monitor(&window) else {
        tracing::warn!("overlay: no monitor resolved — leaving the pill where the compositor put it");
        return;
    };
    let scale = monitor.scale_factor();
    let size = monitor.size();
    let logical_w = size.width as f64 / scale;
    let logical_h = size.height as f64 / scale;

    // Anchor to the bottom of the monitor's work area (i.e. just above the
    // taskbar or dock) when we can resolve it, otherwise fall back to the
    // full monitor bottom.
    let anchor_bottom = work_area_bottom_logical(scale).unwrap_or(logical_h);

    let anchor = app.state::<AppState>().config.lock().overlay_position.clone();
    let (x, y, w, h) = overlay_geometry(&anchor, logical_w, logical_h, anchor_bottom);
    let _ = window.set_size(tauri::LogicalSize::new(w, h));
    if let Err(e) = window.set_position(LogicalPosition::new(x, y)) {
        tracing::warn!("overlay: set_position({x}, {y}) failed: {e}");
        return;
    }
    // Broadcast (not just to "overlay"): the dashboard and scratchpad each
    // hold their own local snapshot of Config fetched once at mount, and
    // any of them saving an unrelated setting later would otherwise spread
    // that stale snapshot back over whatever the pill was just dragged to
    // — the drag/Settings-picker path updates the backend correctly, but
    // without this, a stale window's *next* save could silently undo it.
    let _ = app.emit("overlay-position-changed", anchor.clone());

    // set_position returning Ok does NOT mean the pill actually moved: X11
    // window managers (Muffin/Cinnamon especially) run their own placement
    // policy when a window maps and can quietly ignore the position we asked
    // for. The only way to know is to read back where it really landed — so
    // log the monitor geometry, what we wanted, and what we got, then
    // re-assert once if the WM relocated us. Without this the pill drifts to
    // mid-screen with no error anywhere.
    #[cfg(target_os = "linux")]
    {
        let (want_px_x, want_px_y) = (x * scale, y * scale);
        match window.outer_position() {
            Ok(got) => {
                let dx = (got.x as f64 - want_px_x).abs();
                let dy = (got.y as f64 - want_px_y).abs();
                tracing::info!(
                    "overlay: monitor {}x{} scale={scale} | want logical ({x:.0},{y:.0}) = px ({want_px_x:.0},{want_px_y:.0}) | got px ({},{}) | off by ({dx:.0},{dy:.0})",
                    size.width, size.height, got.x, got.y
                );
                if dx > 8.0 || dy > 8.0 {
                    tracing::warn!("overlay: the WM moved the pill — re-asserting position once");
                    let _ = window.set_position(LogicalPosition::new(x, y));
                }
            }
            Err(e) => tracing::warn!("overlay: couldn't read back position: {e}"),
        }
    }
}

/// Hover-aware click-through: a polling thread that watches the cursor.
/// When the cursor enters a small zone near the pill, click-through is
/// disabled (so satellite buttons can be clicked) and a "hovered" event is
/// emitted to the frontend. Larger exit zone gives hysteresis so the
/// expanded UI doesn't flicker as the cursor moves between buttons.
///
/// Windows uses GetCursorPos; macOS uses CGEventCreate(NULL) +
/// CGEventGetLocation (cheaper than NSEvent.mouseLocation per-poll
/// because it skips the objc2 round-trip). Linux is unimplemented —
/// X11 could use XQueryPointer but Wayland has no global cursor query
/// at all (privacy/security policy), so Linux ships without
/// hover-expand for v1.1.0 and the satellite buttons aren't
/// cursor-reachable on Linux.
#[cfg(target_os = "windows")]
fn spawn_hover_watcher(app: AppHandle) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    thread::spawn(move || {
        let mut last_hovered = false;
        let mut last_drag_zone: Option<&'static str> = None;
        loop {
            thread::sleep(Duration::from_millis(50));
            let Some(overlay) = app.get_webview_window("overlay") else {
                continue;
            };
            let Ok(pos) = overlay.outer_position() else { continue; };
            let Ok(size) = overlay.outer_size() else { continue; };

            let mut p = POINT::default();
            if unsafe { GetCursorPos(&mut p) }.is_err() {
                continue;
            }

            // While a drag-to-reposition gesture is in progress (see
            // start_overlay_drag/end_overlay_drag), this loop drives the
            // window itself instead of its normal hover/click-through
            // logic — reusing the exact same 50ms cursor poll rather than
            // spinning up a second timer thread just for dragging.
            let drag_offset = app.state::<AppState>().overlay_drag.lock().clone();
            if let Some((offset_x, offset_y)) = drag_offset {
                let Ok(scale) = overlay.scale_factor() else { continue; };
                let new_x = p.x as f64 - offset_x * scale;
                let new_y = p.y as f64 - offset_y * scale;
                let _ = overlay.set_position(tauri::PhysicalPosition::new(new_x, new_y));

                if let Ok(Some(monitor)) = overlay.primary_monitor() {
                    let mscale = monitor.scale_factor();
                    let msize = monitor.size();
                    let logical_w = msize.width as f64 / mscale;
                    let logical_h = msize.height as f64 / mscale;
                    let cx = (new_x + size.width as f64 / 2.0) / mscale;
                    let cy = (new_y + size.height as f64 / 2.0) / mscale;
                    let zone = nearest_overlay_zone(cx, cy, logical_w, logical_h);
                    if last_drag_zone != Some(zone) {
                        last_drag_zone = Some(zone);
                        let _ = app.emit_to("overlay", "overlay-drag-zone", zone);
                    }
                }
                continue;
            }
            last_drag_zone = None;

            let x0 = pos.x;
            let y0 = pos.y;
            let w = size.width as i32;
            let h = size.height as i32;
            // The resting pill's on-screen hotspot depends on the current
            // dock: bottom mode centers it horizontally near the window's
            // bottom edge; side-dock mode (see Overlay.css's .vertical)
            // instead centers it vertically and flushes it to whichever
            // edge is anchored to the screen. Approximate, not pixel
            // -exact — entry_w/entry_h below are generous enough that it
            // doesn't need to be.
            let anchor = app.state::<AppState>().config.lock().overlay_position.clone();
            let (cx, cy) = match anchor.as_str() {
                "left" => (x0 + 20, y0 + h / 2),
                "right" => (x0 + w - 20, y0 + h / 2),
                _ => (x0 + w / 2, y0 + h - 24), // bottom-center
            };

            // Entry zone (small, near the dot): triggers expansion.
            let entry_w = 100;
            let entry_h = 40;
            let in_entry = (p.x - cx).abs() < entry_w / 2
                && (p.y - cy).abs() < entry_h / 2;

            // Exit zone (full window): keeps expansion active.
            let in_exit = p.x >= x0 && p.x < x0 + w && p.y >= y0 && p.y < y0 + h;

            let new_hovered = if last_hovered { in_exit } else { in_entry };
            if new_hovered != last_hovered {
                last_hovered = new_hovered;
                let _ = overlay.set_ignore_cursor_events(!new_hovered);
                let _ = app.emit("overlay-hover", new_hovered);
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn spawn_hover_watcher(app: AppHandle) {
    use core_foundation::base::CFTypeRef;
    use core_graphics::geometry::CGPoint;

    // Quartz Event Services lets us query the cursor location every
    // 50ms without going through NSEvent (which would need an objc2
    // round-trip per poll). Coordinates are in top-left logical points
    // — Tauri's PhysicalPosition / PhysicalSize need to be divided by
    // the scale factor before comparing.
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: CFTypeRef) -> CFTypeRef;
        fn CGEventGetLocation(event: CFTypeRef) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: CFTypeRef);
    }

    thread::spawn(move || {
        let mut last_hovered = false;
        let mut last_drag_zone: Option<&'static str> = None;
        let mut last_placement_check = Instant::now();
        loop {
            thread::sleep(Duration::from_millis(50));
            let Some(overlay) = app.get_webview_window("overlay") else {
                continue;
            };
            if !last_hovered
                && !RECORDING_ACTIVE.load(std::sync::atomic::Ordering::Relaxed)
                && app.state::<AppState>().overlay_drag.lock().is_none()
                && last_placement_check.elapsed() >= Duration::from_millis(250)
            {
                last_placement_check = Instant::now();
                place_mac_overlay(&app, MacOverlayPlacement::FollowPointer, None, false);
            }
            let Ok(pos) = overlay.outer_position() else { continue; };
            let Ok(size) = overlay.outer_size() else { continue; };
            let scale = overlay.scale_factor().unwrap_or(1.0);

            // CGEventCreate(NULL) returns an event with no source whose
            // sole useful payload is the cursor location at creation
            // time. SAFETY: we CFRelease the +1 retained event before
            // the next iteration so there's no leak.
            let event = unsafe { CGEventCreate(std::ptr::null()) };
            if event.is_null() {
                continue;
            }
            let mouse = unsafe { CGEventGetLocation(event) };
            unsafe { CFRelease(event) };
            let cursor_x = mouse.x;
            let cursor_y = mouse.y;

            // Convert window geometry to logical points to match the
            // CGEvent coordinate space.
            let x0 = pos.x as f64 / scale;
            let y0 = pos.y as f64 / scale;
            let w = size.width as f64 / scale;
            let h = size.height as f64 / scale;

            // While a drag-to-reposition gesture is in progress (see
            // start_overlay_drag/end_overlay_drag), this loop drives the
            // window itself instead of its normal hover/click-through
            // logic — mirrors the Windows implementation above, reusing
            // this same 50ms CGEvent poll. This block was missing entirely
            // until a real Mac test (2026-09-15) found dragging silently
            // did nothing: start_overlay_drag/end_overlay_drag are both
            // already platform-generic, but nothing on macOS ever read
            // `overlay_drag` to actually move the window mid-gesture.
            let drag_offset = app.state::<AppState>().overlay_drag.lock().clone();
            if let Some((offset_x, offset_y)) = drag_offset {
                let new_x = cursor_x - offset_x;
                let new_y = cursor_y - offset_y;
                let _ = overlay.set_position(tauri::LogicalPosition::new(new_x, new_y));
                let _ = app.run_on_main_thread(move || {
                    use objc2_app_kit::NSScreen;
                    use objc2_foundation::NSPoint;

                    let Some(mtm) = objc2::MainThreadMarker::new() else { return };
                    let Some(screen) = NSScreen::screens(mtm).iter().next() else { return };
                    if let Some(panel) = mac_overlay_panel() {
                        panel.setFrameTopLeftPoint(NSPoint::new(new_x, screen.frame().size.height - new_y));
                    }
                });

                // Judge the drop against the screen the pill is on now, with
                // coordinates relative to that screen's own top-left.
                let monitor = overlay
                    .current_monitor()
                    .ok()
                    .flatten()
                    .or_else(|| overlay.primary_monitor().ok().flatten());
                if let Some(monitor) = monitor {
                    let mscale = monitor.scale_factor();
                    let msize = monitor.size();
                    let logical_mw = msize.width as f64 / mscale;
                    let logical_mh = msize.height as f64 / mscale;
                    let mpos = monitor.position();
                    let cx = new_x + w / 2.0 - mpos.x as f64 / mscale;
                    let cy = new_y + h / 2.0 - mpos.y as f64 / mscale;
                    let zone = nearest_overlay_zone(cx, cy, logical_mw, logical_mh);
                    if last_drag_zone != Some(zone) {
                        last_drag_zone = Some(zone);
                        let _ = app.emit_to("overlay", "overlay-drag-zone", zone);
                    }
                }
                continue;
            }
            last_drag_zone = None;

            // The resting pill's hotspot depends on the current dock, and
            // these numbers must match the Windows watcher above exactly:
            // bottom mode centers the pill horizontally near the window's
            // bottom edge, side-dock mode centers it vertically and flushes it
            // to whichever edge is anchored to the screen. This branch was
            // missing here until a real Mac test (2026-09-18) found left/right
            // docks never expanding on hover — the bottom-center formula put
            // the hotspot in the empty bottom-middle of the 260x300 side-dock
            // window, nowhere near the 9x40 pill flushed to its edge. Second
            // time these two watchers have drifted (the drag-follow block
            // above was the first) — keep them in lockstep.
            let anchor = app.state::<AppState>().config.lock().overlay_position.clone();
            let (cx, cy) = match anchor.as_str() {
                "left" => (x0 + 20.0, y0 + h / 2.0),
                "right" => (x0 + w - 20.0, y0 + h / 2.0),
                _ => (x0 + w / 2.0, y0 + h - 24.0),
            };

            let entry_w = 100.0;
            let entry_h = 40.0;
            let in_entry = (cursor_x - cx).abs() < entry_w / 2.0
                && (cursor_y - cy).abs() < entry_h / 2.0;

            let in_exit = cursor_x >= x0
                && cursor_x < x0 + w
                && cursor_y >= y0
                && cursor_y < y0 + h;

            let new_hovered = if last_hovered { in_exit } else { in_entry };
            if new_hovered != last_hovered {
                last_hovered = new_hovered;
                let _ = app.run_on_main_thread(move || {
                    if let Some(panel) = mac_overlay_panel() {
                        panel.setIgnoresMouseEvents(!new_hovered);
                    }
                });
                let _ = app.emit("overlay-hover", new_hovered);
            }
        }
    });
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn spawn_hover_watcher(_app: AppHandle) {
    // Linux: X11 could use XQueryPointer; Wayland has no global cursor
    // query. Deferred — the pill renders fine, the satellite buttons just
    // aren't cursor-reachable on Linux yet.
}


/// Saves a verified package for both the current session and the next launch.
/// A cache failure must not turn an available update into a dead end: the
/// in-memory copy still powers the explicit "Install & restart" action.
fn stage_downloaded_update(
    app: &AppHandle,
    state: &tauri::State<'_, AppState>,
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
) {
    let version = update.version.clone();
    if let Err(e) = persist_verified_update(app, &version, &update.signature, &bytes) {
        tracing::warn!("could not persist verified update v{version}: {e}");
    }
    *state.staged_update.lock() = Some(StagedUpdate {
        update,
        bytes,
        version: version.clone(),
    });
    let _ = app.emit("update-staged", version);
}

/// Background loop that polls GitHub Releases for newer Bulbul versions,
/// verifies and stores the installer in the per-user cache, then keeps a
/// current-session copy for the UI. A cached update is checked again against
/// the signed release metadata on the next launch before it is installed.
///
/// Cadence:
/// - 10s grace after boot so we don't fight with first-dictation traffic
/// - Re-check every 6 hours while the app stays open
/// - Skip checks while an update is already staged (no double-downloads)
fn spawn_update_watcher(app: AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(10)).await;
        loop {
            // Skip if an update is already sitting in the slot — the user
            // hasn't restarted yet and re-downloading is wasted bandwidth.
            // Clone the Arc out of State before locking so the lifetime
            // chain from `app.state()` doesn't trip the borrow checker.
            let staged_arc = app.state::<AppState>().staged_update.clone();
            let already_staged = staged_arc.lock().is_some();
            if !already_staged {
                match app.updater() {
                    Ok(updater) => match updater.check().await {
                        Ok(Some(update)) => {
                            let version = update.version.clone();
                            tracing::info!("update watcher: v{version} available, downloading…");
                            match update.download(|_chunk, _len| {}, || {}).await {
                                Ok(bytes) => {
                                    let state = app.state::<AppState>();
                                    stage_downloaded_update(&app, &state, update, bytes);
                                    tracing::info!(
                                        "update watcher: v{version} downloaded and persisted for next launch"
                                    );
                                }
                                Err(e) => {
                                    tracing::warn!("update download failed: {e:#}");
                                }
                            }
                        }
                        Ok(None) => {
                            tracing::debug!("update watcher: already up to date");
                        }
                        Err(e) => {
                            tracing::debug!("update watcher check failed: {e:#}");
                        }
                    },
                    Err(e) => {
                        tracing::debug!("update watcher: updater not available: {e:#}");
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
        }
    });
}

/// If an update is staged, run the installer synchronously before exit.
/// Called from the tray Quit handler — turns "Quit" into "Quit and install".
/// On the happy path the installer kills our process mid-call and the
/// function never returns; on failure we log and let the normal exit
/// continue.
fn install_update_and_restart(app: &AppHandle, staged: StagedUpdate) -> Result<(), String> {
    // Consume the durable cache before starting the installer. If install
    // returns an error, the normal watcher can safely fetch a fresh package
    // instead of repeatedly attempting the same failed artifact.
    clear_persisted_update(app);
    staged
        .update
        .install(staged.bytes)
        .map_err(|e| format!("install update v{}: {e}", staged.version))?;
    // Windows' installer exits this process itself. macOS and Linux return
    // after replacing the bundle/package, so restart explicitly there too.
    app.restart()
}

fn install_staged_if_present(app: &AppHandle) {
    let slot = app.state::<AppState>().staged_update.clone();
    let staged = slot.lock().take();
    let Some(staged) = staged else {
        return;
    };
    tracing::info!("quit: installing staged update v{}", staged.version);
    if let Err(e) = install_update_and_restart(app, staged) {
        tracing::warn!("staged-update install failed on quit: {e:#}");
    }
}

/// Returns only when Bulbul should continue its normal launch. A successful
/// installation restarts (or, on Windows, exits into) the updater instead.
async fn apply_persisted_update_on_launch(app: &AppHandle) {
    use tauri_plugin_updater::UpdaterExt;

    let (cached, bytes) = match load_persisted_update(app) {
        Ok(Some(cached)) => cached,
        Ok(None) => return,
        Err(e) => {
            tracing::warn!("cached update is unusable: {e}");
            clear_persisted_update(app);
            return;
        }
    };

    if let Err(e) = verify_update_package(&bytes, &cached.signature) {
        tracing::warn!("cached update v{} failed verification: {e}", cached.version);
        clear_persisted_update(app);
        return;
    }

    // Re-check the release endpoint before installing. This binds the cached
    // package to the currently announced version and signature, preventing a
    // stale cache entry from being applied after a newer release supersedes it.
    let update = match app.updater() {
        Ok(updater) => match tokio::time::timeout(Duration::from_secs(12), updater.check()).await {
            Err(_) => {
                // Never leave the app invisible on a captive portal or an
                // unavailable network. The verified cache remains for a
                // later launch, while this launch continues normally.
                tracing::info!("defer cached update: startup check timed out");
                return;
            }
            Ok(Err(e)) => {
                // Keep a verified package for the next launch; launching the
                // current version is preferable to making offline startup fail.
                tracing::info!("defer cached update until network is available: {e}");
                return;
            }
            Ok(Ok(Some(update))) => update,
            Ok(Ok(None)) => {
                // The running app is already current, so this is leftover
                // cache from a completed install or a rolled-back release.
                clear_persisted_update(app);
                return;
            }
        },
        Err(e) => {
            tracing::info!("updater unavailable during startup: {e}");
            return;
        }
    };

    if update.version != cached.version || update.signature != cached.signature {
        tracing::info!(
            "discarding cached update v{}; release metadata now points to v{}",
            cached.version,
            update.version
        );
        clear_persisted_update(app);
        return;
    }

    tracing::info!("installing persisted update v{} before launch", cached.version);
    clear_persisted_update(app);
    if let Err(e) = update.install(&bytes) {
        tracing::warn!("persisted update install failed: {e:#}");
        return;
    }
    // Windows' updater exits the process inside install(). macOS and Linux
    // return after replacing the application, so restart in all returning
    // cases to run the new binary.
    app.restart();
}

fn reveal_interface_after_pending_update(app: &AppHandle) {
    let config = app.state::<AppState>().config.clone();
    let (hide_tray, show_dashboard) = {
        let cfg = config.lock();
        (!cfg.hide_tray, !cfg.can_transcribe() || cfg.open_dashboard_on_launch)
    };
    if hide_tray {
        if let Some(overlay) = app.get_webview_window("overlay") {
            let _ = show_overlay(&overlay);
            set_webview_memory_level(&overlay, true);
        }
    }
    if show_dashboard {
        show_settings(app);
    }
}

/// Logical y-coordinate of the bottom of the screen's work area (just
/// above the taskbar/dock). The overlay pill anchors itself there.
///
/// Phase 7 will swap the Mac arm in for NSScreen.visibleFrame. Until
/// then Mac returns None and the caller falls back to the full monitor
/// bottom — the pill sits flush with the screen edge instead of above
/// the dock.
#[cfg(target_os = "windows")]
fn work_area_bottom_logical(scale: f64) -> Option<f64> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETWORKAREA, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut rect = RECT::default();
    let res = unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut rect as *mut _ as *mut std::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    res.ok()?;
    Some(rect.bottom as f64 / scale)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn work_area_bottom_logical(_scale: f64) -> Option<f64> {
    None
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
}

fn update_tray_icon(app: &AppHandle, has_key: bool) {
    let Some(tray) = app.tray_by_id("bulbul-tray") else {
        return;
    };
    // On Mac the tray icon is a template image set once at build time.
    // tray.set_icon would replace the underlying NSImage and lose the
    // template flag, so we skip the icon swap there and let the
    // tooltip carry the missing-key state instead. Win/Linux still
    // swap to the tinted-red variant.
    #[cfg(not(target_os = "macos"))]
    {
        let state = app.state::<AppState>();
        let icon = if has_key {
            state.icons.active.to_image()
        } else {
            state.icons.no_key.to_image()
        };
        let _ = tray.set_icon(Some(icon));
    }
    let tooltip = if has_key {
        "Bulbul — hold your hotkey to dictate"
    } else {
        "Bulbul — set your Groq API key in Settings"
    };
    let _ = tray.set_tooltip(Some(tooltip));
}

/// Wayland-only "listening" cue routed through the system tray, because
/// the overlay pill can't render on Wayland (no global window
/// positioning; Mutter doesn't implement layer-shell). While a dictation
/// is in flight we tint the tray icon teal and update its tooltip; on the
/// terminal/idle transition we revert to the normal (or no-key) icon.
///
/// No-op on X11, Windows and macOS — those all get the overlay pill, and
/// flickering the tray on every dictation there would be noise, not
/// signal. When no StatusNotifierItem host is on the bus (GNOME without
/// the AppIndicator extension) the tray icon is invisible, so we fall back
/// to a single per-session notification — enough to teach that the state
/// exists without a per-dictation notification storm.
#[cfg(target_os = "linux")]
fn set_tray_activity(app: &AppHandle, state: &str) {
    if !linux_env::is_wayland() {
        return;
    }
    let active = matches!(state, "listening" | "processing" | "injecting");

    if !linux_env::sni_host_present() {
        // No tray to tint. Fire one notification per session, on the first
        // listening transition, then stay quiet.
        static NOTIFIED: std::sync::atomic::AtomicBool =
            std::sync::atomic::AtomicBool::new(false);
        if state == "listening"
            && NOTIFIED
                .compare_exchange(
                    false,
                    true,
                    std::sync::atomic::Ordering::SeqCst,
                    std::sync::atomic::Ordering::SeqCst,
                )
                .is_ok()
        {
            notify(
                app,
                "Bulbul is listening",
                "Recording your dictation. Install the AppIndicator GNOME extension to see a live indicator in the tray.",
            );
        }
        return;
    }

    let Some(tray) = app.tray_by_id("bulbul-tray") else {
        return;
    };
    if active {
        let icon = app.state::<AppState>().icons.recording.to_image();
        let _ = tray.set_icon(Some(icon));
        let tooltip = if state == "listening" {
            "Bulbul — listening…"
        } else {
            "Bulbul — transcribing…"
        };
        let _ = tray.set_tooltip(Some(tooltip));
    } else {
        // Back to rest: restore the correct idle icon (normal / no-key).
        let has_key = app.state::<AppState>().config.lock().can_transcribe();
        update_tray_icon(app, has_key);
    }
}

#[cfg(not(target_os = "linux"))]
fn set_tray_activity(_app: &AppHandle, _state: &str) {}

#[tauri::command]
fn get_config(state: tauri::State<'_, AppState>) -> Config {
    state.config.lock().clone()
}

#[tauri::command]
fn save_config(
    new_cfg: Config,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    let (
        prev_has_key,
        prev_hotkey,
        prev_pol,
        prev_theme,
        prev_mode,
        prev_telemetry,
        prev_style,
        prev_tap_to_talk,
        prev_mouse_mode,
        prev_mouse_button,
        prev_overlay_position,
        prev_command,
    ) = {
        let cfg = state.config.lock();
        (
            cfg.can_transcribe(),
            cfg.hotkey.clone(),
            cfg.polish_hotkey.clone(),
            cfg.theme.clone(),
            cfg.mode.as_str().to_string(),
            cfg.telemetry_enabled,
            cfg.style_enabled,
            cfg.tap_to_talk,
            cfg.mouse_mode,
            cfg.mouse_button.clone(),
            cfg.overlay_position.clone(),
            (cfg.command_mode_enabled, cfg.command_hotkey.clone(), cfg.command_mouse_button.clone()),
        )
    };
    config::save(&new_cfg).map_err(|e| format!("{e:#}"))?;
    let next_has_key = new_cfg.can_transcribe();
    let next_hotkey = new_cfg.hotkey.clone();
    let next_pol = new_cfg.polish_hotkey.clone();
    let next_tap_to_talk = new_cfg.tap_to_talk;
    let next_mouse_mode = new_cfg.mouse_mode;
    let next_mouse_button = new_cfg.mouse_button.clone();
    let next_overlay_position = new_cfg.overlay_position.clone();
    let next_command = (new_cfg.command_mode_enabled, new_cfg.command_hotkey.clone(), new_cfg.command_mouse_button.clone());
    let next_command_parsed = command_mode::hotkey(&new_cfg);
    let next_command_mouse = command_mode::mouse_button(&new_cfg);
    let next_theme = new_cfg.theme.clone();
    let next_mode = new_cfg.mode.as_str().to_string();
    let next_telemetry = new_cfg.telemetry_enabled;
    let next_style = new_cfg.style_enabled;
    {
        let mut cfg = state.config.lock();
        #[cfg(target_os = "macos")]
        audio::select_input(&new_cfg.input_device);
        *cfg = new_cfg;
    }

    // Telemetry: emit one event per actual change so dashboards can count
    // which knobs people actually turn. We never send the value (e.g. the
    // specific hotkey string), only the field name. Gated on the *new*
    // value of telemetry_enabled so flipping it ON emits a final
    // confirmation event, and flipping it OFF silently stops sending.
    if next_telemetry {
        if prev_hotkey != next_hotkey {
            telemetry::track("settings_changed", serde_json::json!({"field": "hotkey"}));
        }
        if prev_pol != next_pol {
            telemetry::track("settings_changed", serde_json::json!({"field": "polish_hotkey"}));
        }
        if prev_mode != next_mode {
            telemetry::track("settings_changed", serde_json::json!({"field": "mode", "value": next_mode}));
        }
        if prev_theme != next_theme {
            telemetry::track("settings_changed", serde_json::json!({"field": "theme", "value": next_theme}));
        }
        if prev_style != next_style {
            telemetry::track("settings_changed", serde_json::json!({"field": "style_enabled", "value": next_style}));
        }
        if prev_telemetry != next_telemetry {
            telemetry::track("settings_changed", serde_json::json!({"field": "telemetry_enabled", "value": true}));
        }
    }

    if prev_has_key != next_has_key {
        update_tray_icon(&app, next_has_key);
    }
    if prev_theme != next_theme {
        // Broadcast to every window so the dashboard + scratchpad re-theme live.
        let _ = app.emit("theme-changed", next_theme);
    }
    if prev_tap_to_talk != next_tap_to_talk {
        hotkey::set_tap_to_talk_enabled(next_tap_to_talk);
    }
    if prev_mouse_mode != next_mouse_mode {
        hotkey::set_mouse_mode_enabled(next_mouse_mode);
    }
    if prev_mouse_button != next_mouse_button {
        hotkey::set_mouse_button(hotkey::MouseButton::parse(&next_mouse_button));
    }
    if prev_overlay_position != next_overlay_position {
        position_overlay(&app);
    }
    if prev_command != next_command {
        hotkey::set_command_mouse_button(next_command_mouse);
        if next_telemetry {
            telemetry::track("settings_changed", serde_json::json!({"field": "command_mode", "value": next_command.0}));
        }
    }
    if prev_hotkey != next_hotkey || prev_pol != next_pol || prev_command.0 != next_command.0 || prev_command.1 != next_command.1 {
        {
            let mut set = state.hotkeys.lock();
            set.dictation = ParsedHotkey::parse(&next_hotkey);
            set.polish_dictation = ParsedHotkey::parse(&next_pol);
            set.command = next_command_parsed;
        }
        hotkey::install_global_shortcuts(&app, state.hotkeys.clone(), state.hotkey_tx.clone());
    }
    Ok(())
}

/// Recompute the per-transform slot hotkeys and re-register them with
/// the global-shortcut plugin. Call after any transform CRUD operation.
///
/// Platform defaults:
///   - Windows / Linux : `Alt+1` … `Alt+9`
///   - macOS           : `Cmd+1` … `Cmd+9`
///
/// On Mac, ⌘+digit is the conventional accelerator users expect from
/// productivity apps; binding ⌥+digit (the cross-platform equivalent
/// of Alt) would globally capture the Option-digit combos that the OS
/// uses to type ¡™£¢∞§¶•ª. The trade-off is that ⌘+digit globally
/// preempts the tab-switching shortcut that browsers and code editors
/// use — accepted because tab-switching is rebindable per-app while
/// the special-character outputs aren't.
///
/// Failures (e.g. another app owns the combo) are reported per-slot
/// via AppState.transform_slot_statuses, which the frontend reads to
/// show "unavailable" chips.
/// Resolve the effective hotkey for transform slot `n`: the user's custom
/// combo when it parses to a registrable shortcut, else the position default.
///
/// This is the fail-safe: anything empty/invalid/unrecognised (or a
/// modifier-only chord, which slots don't support) falls back to the default,
/// so a bad custom binding can never leave a transform without a working key.
fn resolve_slot_hotkey(custom: Option<&str>, slot: u8) -> ParsedHotkey {
    custom
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ParsedHotkey::parse)
        // Registrable AND has at least one modifier — a bare-key global hotkey
        // ("P") would hijack that key in every app, so we reject it and keep
        // the default rather than break normal typing.
        .filter(|p| {
            hotkey::parsed_to_shortcut(p).is_some() && (p.ctrl || p.shift || p.alt || p.meta)
        })
        .unwrap_or_else(|| default_slot_hotkey(slot))
}

/// The default hotkey for transform slot `n` (1..=9): ⌘+n on macOS, Alt+n
/// elsewhere. Used when a transform has no valid custom hotkey.
fn default_slot_hotkey(slot: u8) -> ParsedHotkey {
    let key = ((b'0' + slot) as char).to_string();
    #[cfg(target_os = "macos")]
    {
        ParsedHotkey {
            ctrl: false,
            shift: false,
            alt: false,
            meta: true,
            key: Some(key),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        ParsedHotkey {
            ctrl: false,
            shift: false,
            alt: true,
            meta: false,
            key: Some(key),
        }
    }
}

fn refresh_transform_bindings(app: &AppHandle, state: &AppState) {
    let transforms = match db::list_transforms(&state.db) {
        Ok(t) => t,
        Err(e) => {
            tracing::warn!("could not list transforms for bindings: {e:#}");
            return;
        }
    };
    let bindings: Vec<(i64, ParsedHotkey)> = transforms
        .iter()
        .take(9)
        .enumerate()
        .map(|(idx, t)| {
            let slot = (idx + 1) as u8;
            (t.id, resolve_slot_hotkey(t.hotkey.as_deref(), slot))
        })
        .collect();
    state.hotkeys.lock().transform_bindings = bindings;

    let statuses = hotkey::install_global_shortcuts(
        app,
        state.hotkeys.clone(),
        state.hotkey_tx.clone(),
    );
    *state.transform_slot_statuses.lock() = statuses;
}

/// Settings/wizard "Test connection" for a transcription server.
#[tauri::command]
async fn test_stt_endpoint(url: String, model: String, key: String) -> Result<(), String> {
    stt::test_transcription_endpoint(url.trim(), model.trim(), key.trim())
        .await
        .map_err(|e| format!("{e:#}"))
}

/// Settings/wizard "Test connection" for a cleanup (chat) server.
#[tauri::command]
async fn test_llm_endpoint(url: String, model: String, key: String) -> Result<(), String> {
    stt::test_chat_endpoint(url.trim(), model.trim(), key.trim())
        .await
        .map_err(|e| format!("{e:#}"))
}

/// The on-device models Bulbul offers, with what's installed.
#[tauri::command]
async fn list_local_models(state: tauri::State<'_, AppState>) -> Result<Vec<local_models::LocalModelInfo>, String> {
    let cfg = state.config.lock().clone();
    local_stt::get().and_then(|l| l.list(&cfg)).map_err(|e| format!("{e:#}"))
}

/// Checks that a folder holds a model of the chosen family, before it's saved.
#[tauri::command]
async fn check_custom_model(kind: String, folder: String) -> Result<(), String> {
    local_stt::check_custom(&kind, &folder).map_err(|e| format!("{e:#}"))
}

/// Whether the on-device speech engine is installed.
#[tauri::command]
async fn local_engine_status() -> Result<local_models::EngineStatus, String> {
    let l = local_stt::get().map_err(|e| format!("{e:#}"))?;
    Ok(l.engine_status())
}

/// Downloads and installs the speech engine; progress arrives as events
/// under the id `engine`.
#[tauri::command]
async fn install_local_engine(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let telemetry = state.config.lock().telemetry_enabled;
    local_stt::get().and_then(|l| l.start_engine_install(app, telemetry)).map_err(|e| format!("{e:#}"))
}

/// Starts a background download; progress arrives as events.
#[tauri::command]
async fn download_local_model(app: AppHandle, state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let telemetry = state.config.lock().telemetry_enabled;
    local_stt::get()
        .and_then(|l| l.start_download(app, &id, telemetry))
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn cancel_local_model_download(id: String) -> Result<(), String> {
    local_stt::get().map(|l| l.cancel_download(&id)).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn delete_local_model(id: String) -> Result<(), String> {
    let l = local_stt::get().map_err(|e| format!("{e:#}"))?;
    l.delete(&id).await.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn validate_api_key(api_key: String) -> Result<(), String> {
    groq::validate_key(api_key.trim())
        .await
        .map_err(|e| format!("{e:#}"))
}

/// Validate a Cerebras key and return its available chat models. Settings
/// calls this to confirm the key and populate the model dropdown in one step;
/// an Err means the key was rejected (or the network failed).
#[tauri::command]
async fn list_cerebras_models(api_key: String) -> Result<Vec<String>, String> {
    groq::list_cerebras_models(api_key.trim())
        .await
        .map_err(|e| format!("{e:#}"))
}

/// Mark the first-run wizard as finished and persist. Called whether the
/// user completed all the steps or chose "Skip for now" — both should
/// stop the wizard from re-appearing on the next launch.
///
/// Side effect: enables "Start Bulbul with Windows" by default for fresh
/// installs. A dictation app you have to remember to launch every morning
/// is one a friend tries twice and forgets — the value compounds when
/// it's just always there in the tray. The user can flip it off any time
/// in Settings → Startup (or Sidebar → Open at startup), and existing
/// installs that already finished onboarding aren't touched.
#[tauri::command]
fn complete_onboarding(
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    let mut cfg = state.config.lock();
    cfg.onboarding_completed = true;
    // Persist the launch-at-login intent so the startup reconcile keeps it
    // registered even if this enable() fails or the entry is later lost.
    // Fresh installs default to on, matching prior behavior.
    cfg.autostart = Some(true);
    config::save(&cfg).map_err(|e| format!("{e:#}"))?;
    drop(cfg); // release the lock before the autostart write, in case it blocks
    if let Err(e) = app.autolaunch().enable() {
        // Best-effort. Common reasons it can fail: corporate-locked
        // registry, antivirus interception. We don't fail onboarding for
        // it — the user can always toggle it from Settings.
        tracing::warn!("could not enable autostart on onboarding completion: {e:#}");
    }
    Ok(())
}

/// Frontend-callable telemetry pass-through. The React side uses this for
/// events that originate in the UI (onboarding step completion, etc.). The
/// `telemetry_enabled` gate lives here so the JS caller never has to know
/// or check — flip the master toggle off and every track_event becomes a
/// no-op automatically.
#[tauri::command]
fn track_event(
    event_name: String,
    props: Option<serde_json::Value>,
    state: tauri::State<'_, AppState>,
) {
    if !state.config.lock().telemetry_enabled {
        return;
    }
    let props = props.unwrap_or_else(|| serde_json::json!({}));
    telemetry::track(&event_name, props);
}

#[tauri::command]
fn show_settings_window(app: AppHandle) {
    show_settings(&app);
}

#[tauri::command]
fn get_home_stats(state: tauri::State<'_, AppState>) -> Result<db::HomeStats, String> {
    db::home_stats(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn get_recent_dictations(
    limit: u32,
    offset: u32,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<db::DictationRow>, String> {
    let mut rows = db::recent_dictations(&state.db, limit, offset).map_err(|e| format!("{e:#}"))?;
    // Resolve the stored raw app identifier (Windows exe stem, macOS bundle ID,
    // Linux WM_CLASS) to a human-readable name for display. Preference:
    //   1. curated table  (consistent cross-platform: "VS Code", "Slack")
    //   2. OS display name captured at dictation time (macOS localizedName —
    //      fixes unmapped `com.appname.xyz`); None on older rows / other OSes
    //   3. raw id with a trailing .exe stripped (last resort)
    // The DB keeps the raw `foreground_app` — corrections and per-app Style key
    // on it — so we only resolve on the way out to the UI.
    for row in &mut rows {
        if let Some(id) = row.foreground_app.clone() {
            let resolved = config::mapped_app_name(&id)
                .or_else(|| row.foreground_app_display.clone())
                .unwrap_or_else(|| config::friendly_app_name(&id));
            row.foreground_app = Some(resolved);
        }
    }
    Ok(rows)
}

#[tauri::command]
fn delete_dictation(id: i64, state: tauri::State<'_, AppState>) -> Result<(), String> {
    db::delete_dictation(&state.db, id).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn get_insights_usage(state: tauri::State<'_, AppState>) -> Result<db::UsageStats, String> {
    db::usage_stats(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn get_voice_stats(state: tauri::State<'_, AppState>) -> Result<db::VoiceStats, String> {
    let has_key = state.config.lock().can_clean_up();
    let mut stats = db::voice_stats(&state.db, has_key).map_err(|e| format!("{e:#}"))?;
    // Same raw→friendly resolution as get_recent_dictations: show the readable
    // app name in the "peak app" stat rather than the raw exe/bundle-id/WM_CLASS.
    stats.peak_app = stats.peak_app.as_deref().map(config::friendly_app_name);
    Ok(stats)
}

/// Gather stats + samples, ask Groq for the two narrative blurbs, and persist
/// them. Shared by the manual Refresh command and the automatic refresh that
/// fires after enough new dictations.
async fn regenerate_voice_narrative(cfg: &Config, db: &db::Db) -> anyhow::Result<()> {
    let stats = db::voice_stats(db, true)?;
    let mut summary_lines = Vec::<String>::new();
    summary_lines.push(format!("Total words dictated: {}", stats.total_words));
    if let Some(w) = &stats.most_used_word {
        summary_lines.push(format!("Most used word: {}", w));
    }
    if let Some(w) = &stats.most_corrected_word {
        summary_lines.push(format!("Most corrected word: {}", w));
    }
    if let Some(p) = &stats.catchphrase {
        summary_lines.push(format!("Most repeated phrase: \"{}\"", p));
    }
    if let (Some(d), Some(h)) = (&stats.peak_day_name, &stats.peak_hour_label) {
        summary_lines.push(format!("Peak time: {} at {}", d, h));
    }
    if let Some(app) = &stats.peak_app {
        summary_lines.push(format!("Peak app: {}", app));
    }
    let stats_summary = summary_lines.join("\n");
    let samples = db::voice_profile_context(db)?;
    let (voice_narrative, peak_narrative) =
        groq::generate_voice_profile(cfg, &stats_summary, &samples).await?;
    db::save_voice_narrative(db, &voice_narrative, &peak_narrative)?;
    Ok(())
}

/// Number of new dictations (since the last generation) that triggers an
/// automatic voice-profile refresh. Kept high so the profile only refreshes
/// once a meaningful amount of new material has accrued — it's a nice-to-have
/// that spends a Groq call, not something to regenerate constantly.
const VOICE_AUTO_REFRESH_AFTER: i64 = 100;

/// Fire-and-forget background refresh of the voice profile once enough new
/// dictations have accrued. Only *refreshes* an existing profile — the first
/// generation stays a deliberate manual action so we never spend the user's
/// Groq quota unprompted.
fn maybe_auto_refresh_voice(app: &AppHandle, cfg: &Config, db: &db::Db) {
    if !cfg.can_clean_up() {
        return;
    }
    // Cheap timestamp lookup — never the full voice_stats aggregation on the
    // hot path. Only *refresh* an existing profile; first gen stays manual.
    let Some(last) = db::voice_last_generated_at(db).ok().flatten() else {
        return;
    };
    if db::dictations_since(db, last).unwrap_or(0) < VOICE_AUTO_REFRESH_AFTER {
        return;
    }
    let cfg = cfg.clone();
    let db = db.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match regenerate_voice_narrative(&cfg, &db).await {
            Ok(()) => {
                tracing::info!(
                    "voice profile auto-refreshed ({}+ new dictations)",
                    VOICE_AUTO_REFRESH_AFTER
                );
                let _ = app.emit("voice-profile-updated", ());
            }
            Err(e) => tracing::warn!("voice profile auto-refresh failed: {e:#}"),
        }
    });
}

#[tauri::command]
async fn refresh_voice_narrative(app: AppHandle) -> Result<db::VoiceStats, String> {
    let state = app.state::<AppState>();
    let cfg = state.config.lock().clone();
    let db = state.db.clone();
    if !cfg.can_clean_up() {
        return Err(cfg.llm_setup_hint().into());
    }
    regenerate_voice_narrative(&cfg, &db)
        .await
        .map_err(|e| format!("{e:#}"))?;
    db::voice_stats(&db, true).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn list_dictionary(state: tauri::State<'_, AppState>) -> Result<Vec<db::DictionaryEntry>, String> {
    db::list_dictionary(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn add_dictionary_entry(
    from_word: String,
    to_word: String,
    case_sensitive: bool,
    state: tauri::State<'_, AppState>,
) -> Result<db::DictionaryEntry, String> {
    let out = db::add_dictionary_entry(&state.db, &from_word, &to_word, case_sensitive)
        .map_err(|e| format!("{e:#}"))?;
    state.regex_cache.invalidate_dictionary();
    Ok(out)
}

#[tauri::command]
fn update_dictionary_entry(
    id: i64,
    from_word: String,
    to_word: String,
    case_sensitive: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    db::update_dictionary_entry(&state.db, id, &from_word, &to_word, case_sensitive)
        .map_err(|e| format!("{e:#}"))?;
    state.regex_cache.invalidate_dictionary();
    Ok(())
}

#[tauri::command]
fn delete_dictionary_entry(
    id: i64,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    db::delete_dictionary_entry(&state.db, id).map_err(|e| format!("{e:#}"))?;
    state.regex_cache.invalidate_dictionary();
    Ok(())
}

#[tauri::command]
fn correction_suggestions(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<db::CorrectionSuggestion>, String> {
    db::correction_suggestions(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn dismiss_correction_suggestion(
    from_word: String,
    to_word: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    db::dismiss_correction_suggestion(&state.db, &from_word, &to_word)
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn list_corrections(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<db::CorrectionHistoryRow>, String> {
    db::list_corrections(&state.db, 100).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn list_snippets(state: tauri::State<'_, AppState>) -> Result<Vec<db::Snippet>, String> {
    db::list_snippets(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn add_snippet(
    trigger: String,
    expansion: String,
    state: tauri::State<'_, AppState>,
) -> Result<db::Snippet, String> {
    let out =
        db::add_snippet(&state.db, &trigger, &expansion).map_err(|e| format!("{e:#}"))?;
    state.regex_cache.invalidate_snippets();
    Ok(out)
}

#[tauri::command]
fn update_snippet(
    id: i64,
    trigger: String,
    expansion: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    db::update_snippet(&state.db, id, &trigger, &expansion).map_err(|e| format!("{e:#}"))?;
    state.regex_cache.invalidate_snippets();
    Ok(())
}

#[tauri::command]
fn delete_snippet(id: i64, state: tauri::State<'_, AppState>) -> Result<(), String> {
    db::delete_snippet(&state.db, id).map_err(|e| format!("{e:#}"))?;
    state.regex_cache.invalidate_snippets();
    Ok(())
}

#[tauri::command]
fn list_transforms(state: tauri::State<'_, AppState>) -> Result<Vec<db::Transform>, String> {
    db::list_transforms(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn add_transform(
    name: String,
    description: String,
    system_prompt: String,
    hotkey: Option<String>,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<db::Transform, String> {
    let out = db::add_transform(&state.db, &name, &description, &system_prompt, hotkey.as_deref())
        .map_err(|e| format!("{e:#}"))?;
    refresh_transform_bindings(&app, &state);
    Ok(out)
}

#[tauri::command]
fn update_transform(
    id: i64,
    name: String,
    description: String,
    system_prompt: String,
    hotkey: Option<String>,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    db::update_transform(&state.db, id, &name, &description, &system_prompt, hotkey.as_deref())
        .map_err(|e| format!("{e:#}"))?;
    refresh_transform_bindings(&app, &state);
    Ok(())
}

#[tauri::command]
fn delete_transform(
    id: i64,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    db::delete_transform(&state.db, id).map_err(|e| format!("{e:#}"))?;
    refresh_transform_bindings(&app, &state);
    Ok(())
}

/// Run a Transform against arbitrary text (used by the Scratchpad to rewrite a
/// selection in place — no clipboard or global hotkey involved). Returns the
/// rewritten text; the caller substitutes it back into the note.
#[tauri::command]
async fn run_transform_on_text(
    transform_id: i64,
    text: String,
    app: AppHandle,
) -> Result<String, String> {
    let (cfg, db) = {
        let state = app.state::<AppState>();
        let cfg = state.config.lock().clone();
        let db = state.db.clone();
        (cfg, db)
    };
    if !cfg.can_clean_up() {
        return Err(cfg.llm_setup_hint().into());
    }
    if text.trim().is_empty() {
        return Ok(text);
    }
    let transform = db::list_transforms(&db)
        .map_err(|e| format!("{e:#}"))?
        .into_iter()
        .find(|t| t.id == transform_id)
        .ok_or_else(|| "Transform not found".to_string())?;
    let out = groq::execute_transform(&cfg, &transform.system_prompt, &text, None)
        .await
        .map_err(|e| format!("{e:#}"))?;
    let _ = db::bump_transform_hits(&db, transform_id);
    Ok(out)
}

#[tauri::command]
fn set_default_transform(
    id: i64,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    db::set_default_transform(&state.db, id).map_err(|e| format!("{e:#}"))?;
    refresh_transform_bindings(&app, &state);
    Ok(())
}

#[tauri::command]
fn reset_transforms(state: tauri::State<'_, AppState>, app: AppHandle) -> Result<(), String> {
    db::reset_transforms_to_defaults(&state.db).map_err(|e| format!("{e:#}"))?;
    refresh_transform_bindings(&app, &state);
    Ok(())
}

#[tauri::command]
fn list_transform_slot_statuses(
    state: tauri::State<'_, AppState>,
) -> Vec<hotkey::TransformSlotStatus> {
    state.transform_slot_statuses.lock().clone()
}

#[tauri::command]
fn list_notes(state: tauri::State<'_, AppState>) -> Result<Vec<db::Note>, String> {
    db::list_notes(&state.db).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn get_note(id: i64, state: tauri::State<'_, AppState>) -> Result<db::Note, String> {
    db::get_note(&state.db, id).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn create_note(
    title: String,
    body: String,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<db::Note, String> {
    let note = db::create_note(&state.db, &title, &body).map_err(|e| format!("{e:#}"))?;
    let _ = app.emit("notes-changed", ());
    Ok(note)
}

#[tauri::command]
fn update_note(
    id: i64,
    title: String,
    body: String,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    db::update_note(&state.db, id, &title, &body).map_err(|e| format!("{e:#}"))?;
    let _ = app.emit("notes-changed", ());
    Ok(())
}

#[tauri::command]
fn delete_note(
    id: i64,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    db::delete_note(&state.db, id).map_err(|e| format!("{e:#}"))?;
    let _ = app.emit("notes-changed", ());
    Ok(())
}

#[tauri::command]
fn open_scratchpad(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("scratchpad")
        .ok_or_else(|| "scratchpad window not initialized".to_string())?;
    // Hide-on-close means the window persists; just bring it back.
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    set_webview_memory_level(&window, false);
    Ok(())
}

fn setup_scratchpad_window(app: &AppHandle) -> tauri::Result<()> {
    // Pre-create the scratchpad window at startup, hidden. Creating it lazily
    // on first user click was hanging the WebView (white screen, unresponsive
    // controls) — we suspect a Tauri 2 + WebView2 quirk around lazy window
    // creation in dev mode. Building it during boot gives the WebView2 host
    // time to fully initialize before the user ever interacts with it.
    // Mac: native NSWindow chrome (traffic lights work like every
    // other Mac app), plus TitleBarStyle::Overlay + hiddenTitle so the
    // title bar strip is transparent and our content extends behind
    // it. That lets us place a small sidebar toggle at the same Y as
    // the traffic lights — the Linear / Raycast pattern.
    // Win/Linux stay borderless because their custom React SpTitleBar
    // draws its own min/close.
    #[cfg(target_os = "macos")]
    let decorations = true;
    #[cfg(not(target_os = "macos"))]
    let decorations = false;

    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(
        app,
        "scratchpad",
        WebviewUrl::App("index.html#scratchpad".into()),
    )
    .title("Bulbul Scratchpad")
    .inner_size(760.0, 540.0)
    .min_inner_size(520.0, 380.0)
    .decorations(decorations)
    .center()
    .resizable(true)
    .maximizable(false)
    .skip_taskbar(false)
    .visible(false);
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    // Linux stays opaque: WebKitGTK window transparency is unreliable
    // across stacks (and broken on some drivers/VMs), so we don't fake a
    // rounded shell here the way Mac/Windows do — an un-composited
    // transparent window just renders black/garbled corners. Borderless +
    // opaque + our custom titlebar; square corners. See the
    // `.platform-linux` note in App.css / ScratchpadWindow.css.
    let window = builder.build()?;
    // Built hidden — trim immediately rather than waiting for the first
    // hide, since most sessions never open the scratchpad at all.
    set_webview_memory_level(&window, true);

    // Intercept the close button (X on Win/Linux, red traffic light on
    // macOS) so the window persists across opens. Cmd+Q / RunEvent::
    // ExitRequested goes through a separate code path and still quits.
    let win_handle = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            // See main-window handler for the fullscreen-then-hide
            // black-Space bug — same fix applies here.
            #[cfg(target_os = "macos")]
            {
                if matches!(win_handle.is_fullscreen(), Ok(true)) {
                    let _ = win_handle.set_fullscreen(false);
                    let after = win_handle.clone();
                    std::thread::spawn(move || {
                        for _ in 0..30 {
                            std::thread::sleep(std::time::Duration::from_millis(100));
                            if matches!(after.is_fullscreen(), Ok(false)) {
                                break;
                            }
                        }
                        let _ = after.hide();
                        set_webview_memory_level(&after, true);
                    });
                    return;
                }
            }
            let _ = win_handle.hide();
            set_webview_memory_level(&win_handle, true);
        }
    });
    disable_fullscreen_mac(&window);
    Ok(())
}

/// Mac: stop a window from ever entering native fullscreen. Used for the
/// scratchpad — a small fixed-purpose 760×540 note window, not something
/// that benefits from fullscreen. In TitleBarStyle::Overlay mode its
/// content reserves a strip (see .sp-titlebar padding-left in
/// ScratchpadWindow.css) for the traffic-light cluster; if macOS enters
/// fullscreen it hides the traffic lights and leaves that strip blank
/// with no repositioning logic to compensate (the "traffic lights vanish,
/// chrome looks broken" bug). We keep the window resizable but drop the
/// FullScreenPrimary/Auxiliary collection behaviors and set
/// FullScreenNone, so the green button reverts to zoom — already disabled
/// via `maximizable: false` — and the traffic lights are always present.
///
/// The main window does NOT use this: it re-enables native maximize and
/// has its own isFullscreen detection + CSS repositioning (see App.jsx /
/// App.css) to keep its floating toggles aligned with the traffic lights
/// when maximized.
#[cfg(target_os = "macos")]
fn disable_fullscreen_mac(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;

    // NSWindowCollectionBehavior bit flags (AppKit).
    const FULLSCREEN_PRIMARY: usize = 1 << 7;
    const FULLSCREEN_AUXILIARY: usize = 1 << 8;
    const FULLSCREEN_NONE: usize = 1 << 9;

    let Ok(ns_window) = window.ns_window() else {
        return;
    };
    if ns_window.is_null() {
        return;
    }
    // SAFETY: ns_window() returns a live NSWindow pointer while the window
    // exists; we only send it AppKit selectors it responds to. Runs on the
    // main thread (Tauri setup callback), as AppKit requires.
    unsafe {
        let ns_window = ns_window as *mut AnyObject;
        let current: usize = msg_send![ns_window, collectionBehavior];
        let updated = (current & !(FULLSCREEN_PRIMARY | FULLSCREEN_AUXILIARY)) | FULLSCREEN_NONE;
        let _: () = msg_send![ns_window, setCollectionBehavior: updated];
    }
}

#[cfg(not(target_os = "macos"))]
fn disable_fullscreen_mac(_window: &tauri::WebviewWindow) {}


/// Resize the overlay window to a new logical height while keeping the
/// width constant and re-anchoring the bottom edge above the taskbar.
/// Called from the frontend when the language dropdown opens or closes.
#[tauri::command]
fn set_overlay_height(height: f64, app: AppHandle) {
    let anchor = app.state::<AppState>().config.lock().overlay_position.clone();
    if is_vertical_anchor(&anchor) {
        // Side-dock mode's window is a fixed OVERLAY_V_WIDTH x
        // OVERLAY_V_HEIGHT bounding box (see overlay_geometry) that the
        // dropdown positions itself inside of via CSS instead of growing
        // the window — nothing to resize here.
        return;
    }
    #[cfg(target_os = "macos")]
    place_mac_overlay(&app, MacOverlayPlacement::Current, Some(height), false);

    #[cfg(not(target_os = "macos"))]
    {
        let Some(window) = app.get_webview_window("overlay") else { return };
        let _ = window.set_size(tauri::LogicalSize::new(OVERLAY_WIDTH, height));
        if let Some(monitor) = overlay_monitor(&window) {
            let scale = monitor.scale_factor();
            let size = monitor.size();
            let logical_w = size.width as f64 / scale;
            let logical_h = size.height as f64 / scale;
            let bottom = work_area_bottom_logical(scale).unwrap_or(logical_h);
            let x = (logical_w - OVERLAY_WIDTH) / 2.0;
            let y = bottom - height - OVERLAY_BOTTOM_MARGIN;
            let _ = window.set_position(LogicalPosition::new(x, y));
        }
    }
}

/// Current cursor position in logical (DPI-independent) coordinates,
/// matching the units `overlay_geometry`/`nearest_overlay_zone` already
/// work in. Windows' `GetCursorPos` returns physical pixels (divided by
/// the window's own scale factor here); macOS's Quartz `CGEventGetLocation`
/// already returns logical points, matching the same CGEvent-based
/// approach `spawn_hover_watcher` uses for hover detection. Linux has no
/// global cursor query on Wayland and isn't wired up here either — same
/// gap as hover-expand.
#[cfg(target_os = "windows")]
fn global_cursor_pos_logical(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) }.is_err() {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    Some((p.x as f64 / scale, p.y as f64 / scale))
}

#[cfg(target_os = "macos")]
fn global_cursor_pos_logical(_window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    use core_foundation::base::CFTypeRef;
    use core_graphics::geometry::CGPoint;
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: CFTypeRef) -> CFTypeRef;
        fn CGEventGetLocation(event: CFTypeRef) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: CFTypeRef);
    }
    let event = unsafe { CGEventCreate(std::ptr::null()) };
    if event.is_null() {
        return None;
    }
    let p = unsafe { CGEventGetLocation(event) };
    unsafe { CFRelease(event) };
    Some((p.x, p.y))
}

#[cfg(target_os = "linux")]
fn global_cursor_pos_logical(_window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    None
}

/// Begin a drag-to-reposition gesture on the overlay pill. Called from
/// `Overlay.jsx` on `pointerdown`; the actual window-following happens in
/// `spawn_hover_watcher`'s existing 50ms cursor poll (see its
/// `overlay_drag` check) rather than a separate loop, reusing the same
/// per-platform cursor-position code hover-detection already needed.
#[tauri::command]
fn start_overlay_drag(state: tauri::State<'_, AppState>, app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("overlay")
        .ok_or_else(|| "overlay window not found".to_string())?;
    let (cx, cy) = global_cursor_pos_logical(&window)
        .ok_or_else(|| "cursor position unavailable on this platform".to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let win_x = pos.x as f64 / scale;
    let win_y = pos.y as f64 / scale;
    *state.overlay_drag.lock() = Some((cx - win_x, cy - win_y));
    Ok(())
}

/// End a drag-to-reposition gesture: stop the follow loop, snap the
/// window to whichever of the three canonical dock points its current
/// (dragged-to) center is nearest, and persist that as the new
/// `overlay_position`. Called from `Overlay.jsx` on `pointerup` — bound
/// globally (not just on the pill) so a drag that ends after the cursor
/// has left the shrinking/moving pill still gets a release.
#[tauri::command]
fn end_overlay_drag(state: tauri::State<'_, AppState>, app: AppHandle) -> Result<(), String> {
    *state.overlay_drag.lock() = None;
    let window = app
        .get_webview_window("overlay")
        .ok_or_else(|| "overlay window not found".to_string())?;
    // macOS lets the pill live on any screen, so judge the drop against the
    // one it is on, relative to that screen's own top-left. Other platforms
    // keep it on the primary monitor.
    #[cfg(target_os = "macos")]
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    #[cfg(not(target_os = "macos"))]
    let monitor = window.primary_monitor().ok().flatten();
    let Some(monitor) = monitor else {
        // No sane monitor to classify against — leave the pill wherever
        // the drag left it rather than guessing.
        return Ok(());
    };
    let scale = monitor.scale_factor();
    let msize = monitor.size();
    let logical_w = msize.width as f64 / scale;
    let logical_h = msize.height as f64 / scale;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let (pos_x, pos_y) = (
        pos.x as f64 - monitor.position().x as f64,
        pos.y as f64 - monitor.position().y as f64,
    );
    #[cfg(not(target_os = "macos"))]
    let (pos_x, pos_y) = (pos.x as f64, pos.y as f64);
    let cx = (pos_x + size.width as f64 / 2.0) / scale;
    let cy = (pos_y + size.height as f64 / 2.0) / scale;
    let zone = nearest_overlay_zone(cx, cy, logical_w, logical_h);

    {
        let mut cfg = state.config.lock();
        cfg.overlay_position = zone.to_string();
        config::save(&cfg).map_err(|e| format!("{e:#}"))?;
    }
    // Re-run unconditionally, even if the zone didn't change from before
    // the drag — the drag itself may have left the window somewhere
    // between two zones, and this is what snaps it back to the exact
    // canonical spot.
    position_overlay(&app);
    Ok(())
}

/// Self-healing autostart. The user's launch-at-login INTENT lives in
/// Config (`autostart`); the OS registration (Windows Run key / macOS
/// LaunchAgent / Linux .desktop) can drift from it — an install that skips
/// onboarding never registers, and the entry can be removed by AV / a
/// cleanup tool or left pointing at a stale exe. This runs on every startup
/// and repairs the drift; get/set persist the intent so it survives.
fn reconcile_autostart(app: &AppHandle) {
    let state = app.state::<AppState>();
    let intent = { state.config.lock().autostart };
    match intent {
        // First run since this field existed: adopt whatever the OS
        // currently says, so we never flip an existing user's choice.
        None => {
            let on = app.autolaunch().is_enabled().unwrap_or(false);
            let mut cfg = state.config.lock();
            cfg.autostart = Some(on);
            let _ = config::save(&cfg);
        }
        // Intent is ON — re-assert enable() every launch. Idempotent, and
        // it rewrites the registration with the CURRENT exe, so it fixes
        // both a missing entry and a stale/old exe path.
        Some(true) => {
            if let Err(e) = app.autolaunch().enable() {
                tracing::warn!("autostart self-heal (enable) failed: {e:#}");
            }
        }
        // Intent is OFF — the user disabled it; leave the OS alone.
        Some(false) => {}
    }
}

/// Returns the persisted launch-at-login intent (the source of truth once
/// set); falls back to the live OS registration only before the first
/// reconcile has seeded it.
#[tauri::command]
fn get_autostart(state: tauri::State<'_, AppState>, app: AppHandle) -> Result<bool, String> {
    if let Some(v) = state.config.lock().autostart {
        return Ok(v);
    }
    app.autolaunch().is_enabled().map_err(|e| format!("{e}"))
}

#[tauri::command]
fn set_autostart(
    enabled: bool,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    let mgr = app.autolaunch();
    if enabled {
        mgr.enable().map_err(|e| format!("{e}"))?;
    } else {
        mgr.disable().map_err(|e| format!("{e}"))?;
    }
    // Persist the intent so the startup reconcile keeps the OS in sync.
    let mut cfg = state.config.lock();
    cfg.autostart = Some(enabled);
    config::save(&cfg).map_err(|e| format!("{e}"))
}

/// Toggle the system-tray icon at runtime. Persists `cfg.hide_tray` so
/// the choice survives restart. We keep the tray icon allocated even
/// when hidden — toggling `set_visible(true)` later is instant, whereas
/// rebuilding the tray would mean re-wiring menus and event handlers.
#[tauri::command]
fn set_tray_visible(
    visible: bool,
    state: tauri::State<'_, AppState>,
    app: AppHandle,
) -> Result<(), String> {
    {
        let mut cfg = state.config.lock();
        cfg.hide_tray = !visible;
        config::save(&cfg).map_err(|e| format!("{e:#}"))?;
    }
    // Broadcast (not just to whichever window called this): the overlay's
    // own hide button and the Settings toggle both land here, and each
    // window holds its own local snapshot of Config fetched once at
    // mount — without this, toggling from one place left the other
    // silently stale until its next unrelated save. Mirrors
    // position_overlay's "overlay-position-changed" broadcast.
    let _ = app.emit("hide-tray-changed", !visible);
    if visible {
        if let Some(tray) = app.tray_by_id("bulbul-tray") {
            tray.set_visible(true).map_err(|e| format!("{e}"))?;
        } else {
            // Defensive fallback — the tray is now always built at startup
            // (see setup()), so this shouldn't normally be reached. Kept in
            // case that ever changes: build it now, visible.
            let has_key = { app.state::<AppState>().config.lock().can_transcribe() };
            setup_tray(&app, has_key).map_err(|e| format!("{e}"))?;
        }
    } else if let Some(tray) = app.tray_by_id("bulbul-tray") {
        tray.set_visible(false).map_err(|e| format!("{e}"))?;
    }
    // The user expects the pill to disappear the moment they toggle
    // "Hide tray" on. We don't track current dictation state here, so
    // we apply idle's visibility rule — if a dictation is in flight
    // when the user toggles, the next emit_status will re-show the
    // overlay correctly.
    if !visible {
        if let Some(overlay) = app.get_webview_window("overlay") {
            let _ = hide_overlay(&overlay);
            set_webview_memory_level(&overlay, true);
        }
    } else if let Some(overlay) = app.get_webview_window("overlay") {
        // Restore the always-visible behaviour when revealing the tray
        // again — even in idle, the pill should be back on screen.
        let _ = show_overlay(&overlay);
        set_webview_memory_level(&overlay, false);
        // Re-assert the position: X11 window managers run their own
        // placement every time a window is mapped, so a plain show() drops
        // the pill wherever the WM likes (Cinnamon: top-left). Every show()
        // site has to re-position — missing it here is why the pill landed
        // wrong after a hide/unhide but snapped back to bottom-centre on the
        // next dictation, which does go through
        // apply_overlay_visibility_for_state.
        position_overlay(&app);
    }
    Ok(())
}

/// Checks for an update and, if one exists, downloads and stages it in the
/// same `staged_update` slot `spawn_update_watcher` uses — so a manual
/// check and the background watcher are indistinguishable to the rest of
/// the app once either one finds something. That's what lets the
/// Settings "Check for updates" button turn directly into "Install &
/// restart" itself instead of just reporting availability and leaving
/// the user to find the separate dashboard banner: this command does the
/// download eagerly rather than making the user click twice (once to
/// learn an update exists, again to fetch it).
#[tauri::command]
async fn check_for_updates(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    use tauri_plugin_updater::UpdaterExt;
    // Already staged, whether by an earlier click or the background
    // watcher — reuse it instead of re-downloading the same installer.
    if let Some(staged) = state.staged_update.lock().as_ref() {
        return Ok(Some(staged.version.clone()));
    }
    let updater = app.updater().map_err(|e| format!("{e}"))?;
    let Some(update) = updater.check().await.map_err(|e| format!("{e}"))? else {
        return Ok(None);
    };
    let version = update.version.clone();
    let bytes = update
        .download(|_chunk, _len| {}, || {})
        .await
        .map_err(|e| format!("download failed: {e}"))?;
    stage_downloaded_update(&app, &state, update, bytes);
    Ok(Some(version))
}

/// If the background watcher (see `spawn_update_watcher`) has downloaded
/// a newer version, returns its version string for the UI to render in
/// the "update ready" banner. Returns None when no update is staged.
#[tauri::command]
fn get_staged_update_version(state: tauri::State<'_, AppState>) -> Option<String> {
    state.staged_update.lock().as_ref().map(|s| s.version.clone())
}

/// Install the currently-staged update. Tauri's `install` writes the
/// previously-downloaded bytes to a temp file and spawns the installer
/// (passive mode — quick progress bar, then auto-restart). Bulbul's own
/// process is killed by the installer mid-replace, so we never see the
/// `Ok(())` on the happy path — the function returns only on error.
///
/// Called both from the dashboard banner ("Install & restart") and from
/// the tray Quit handler when an update is sitting in the slot.
/// Linux-only: session facts for the dashboard's Linux-support banner
/// (Wayland vs X11, installed injection tools, desktop environment, and
/// the exact CLI-toggle command to bind). Null elsewhere — the frontend
/// only calls it when running on Linux.
#[cfg(target_os = "linux")]
#[tauri::command]
fn get_linux_support_info() -> serde_json::Value {
    linux_env::support_info()
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
fn get_linux_support_info() -> serde_json::Value {
    serde_json::Value::Null
}

/// Mac-only: query whether Bulbul currently has Accessibility permission.
/// Polled by the onboarding wizard's Permissions step to enable Continue
/// once granted. On other platforms returns true unconditionally so the
/// wizard's Mac-specific step is effectively a no-op there.
//
// RECURRING BUG (interim fix SHIPPED, root fix deferred) — on a fresh
// install the Accessibility card can stay not-green: the user enables
// Bulbul in System Settings, the toggle shows ON, yet AXIsProcessTrusted()
// here keeps returning false. There are TWO distinct walls, and they need
// DIFFERENT recoveries:
//
//   CASE 1 — first-time grant (relaunch DOES fix it). Bulbul launched
//   with AX off; the user flips it ON afterwards; macOS caches the
//   launch-time trust value, so this call stays false until restart.
//   Handled today by relaunch_app below ("Quit & Relaunch"). This is
//   also what a manual deactivate/re-enable of the grant does.
//
//   CASE 2 — stale grant from a prior install (relaunch does NOT fix it).
//   Bulbul is ad-hoc signed, so every build has a different cdhash, and
//   macOS binds the TCC Accessibility grant to the signature. A reinstall
//   / new build inherits a STALE grant — listed + toggled ON, but bound
//   to the OLD signature, so AXIsProcessTrusted() is false no matter how
//   many times the user quits, relaunches, or toggles off/on. These are
//   the "I enabled it, it's ON, relaunch does nothing" reports, and today
//   they are STRANDED with no in-app way out.
//
// Fixes, in order of root-ness:
//   1. ROOT (DEFERRED until traction — needs a paid Apple Developer ID) —
//      sign releases with a STABLE identity so a stable cdhash means the
//      grant never goes stale and Case 2 stops existing. The real fix; not
//      yet done. See memory project_v111_mac_accessibility_never_green.
//   2. INTERIM (SHIPPED) — reset_accessibility_mac below runs `tccutil
//      reset Accessibility com.bulbul.app` and re-primes; the wizard card
//      swaps "Quit & Relaunch" for "Reset permission" once a relaunch
//      hasn't cleared the false reading (Case 2 — tracked via a
//      localStorage flag in StepPermissions), so stranded users have an
//      in-app way out until the Developer ID lands.
#[cfg(target_os = "macos")]
#[tauri::command]
fn check_accessibility_status_mac() -> bool {
    // SAFETY: AXIsProcessTrusted is a pure-query function, safe from
    // any thread, no preconditions.
    unsafe { accessibility_sys::AXIsProcessTrusted() }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn check_accessibility_status_mac() -> bool {
    true
}

/// Mac-only: eagerly trigger the Accessibility TCC prompt. The
/// onboarding wizard's Permissions step calls this on mount so the
/// user sees the native "Bulbul wants to use Accessibility" dialog
/// inside the wizard — instead of Bulbul being invisible in the
/// System Settings list until first paste tries and silently fails.
///
/// Implemented by calling `Enigo::new(&Settings::default())` under the
/// hood — `Settings::default()` sets `open_prompt_to_get_permissions:
/// true`, which drives enigo's internal
/// `AXIsProcessTrustedWithOptions({kAXTrustedCheckOptionPrompt: true})`
/// call. That's what registers Bulbul with TCC AND shows the system
/// dialog. Priming and paste share the same code path, so a successful
/// prime is a strict guarantee the actual paste-time call also
/// succeeds — no double-source-of-truth risk.
///
/// Idempotent: returns Ok on repeat calls without re-prompting.
/// Returns Err with a description if AX isn't granted yet, so the
/// wizard can log-and-poll (the polling `check_accessibility_status_mac`
/// still drives the ✓/○ UI state).
#[cfg(target_os = "macos")]
#[tauri::command]
fn prime_accessibility_mac() -> Result<(), String> {
    inject::prime_enigo().map_err(|e| format!("{e:#}"))
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn prime_accessibility_mac() -> Result<(), String> {
    Ok(())
}

/// Whether Mouse mode's platform hook is actually live. Settings polls
/// this so a macOS permission wall shows up as a warning next to the
/// Mouse button row, rather than leaving an enabled-looking toggle that
/// silently does nothing. Always true off macOS.
#[tauri::command]
fn mouse_mode_available() -> bool {
    hotkey::mouse_mode_tap_ok()
}

/// Restart Bulbul cleanly. Used by the onboarding wizard's
/// Accessibility card on Mac because macOS establishes a process's
/// TCC trust state at launch — if Bulbul started while
/// Accessibility was off and the user enables it in Settings
/// afterwards, AXIsProcessTrusted() can still report false for the
/// rest of the process's lifetime. A relaunch is the reliable way
/// to refresh trust.
#[tauri::command]
fn relaunch_app(app: tauri::AppHandle) {
    app.restart();
}

/// Mac-only escape hatch for Case 2 (stale TCC grant): clear Bulbul's
/// Accessibility grant with `tccutil reset`, then re-prime. When a prior
/// ad-hoc-signed install left a grant bound to an old signature,
/// AXIsProcessTrusted() stays false even though Bulbul is listed +
/// toggled ON, and no relaunch or toggle clears it. `tccutil reset` wipes
/// the grant so a fresh, correctly-bound one can form; re-priming
/// immediately re-registers Bulbul with TCC and re-pops the grant dialog
/// so the user can grant cleanly (then a relaunch refreshes trust, as in
/// Case 1). Wired to the wizard's "Reset permission" button.
#[cfg(target_os = "macos")]
#[tauri::command]
fn reset_accessibility_mac() -> Result<(), String> {
    let status = std::process::Command::new("tccutil")
        .args(["reset", "Accessibility", "com.bulbul.app"])
        .status()
        .map_err(|e| format!("couldn't run tccutil: {e}"))?;
    if !status.success() {
        return Err(format!("tccutil reset failed (exit {:?})", status.code()));
    }
    // Re-add Bulbul to the Accessibility list + re-pop the grant dialog.
    // Err is expected here (AX is not-yet-granted right after a reset);
    // priming's side-effect of re-registering is what we're after.
    let _ = inject::prime_enigo();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn reset_accessibility_mac() -> Result<(), String> {
    Ok(())
}

// Pull in AVFoundation so the AVCaptureDevice class symbol below
// resolves at link time. Empty extern block; the actual call uses
// objc2's class-method message send.
#[cfg(target_os = "macos")]
#[link(name = "AVFoundation", kind = "framework")]
extern "C" {}

/// Mac-only: query the live microphone-permission status. Returns one
/// of "granted" | "denied" | "not_determined" | "restricted" matching
/// AVAuthorizationStatus. Polled by the onboarding Permissions step
/// alongside check_accessibility_status_mac so the wizard can flip the
/// mic card to ✓ the moment the user grants access without forcing
/// them to self-confirm via checkbox.
///
/// Other platforms return "granted" unconditionally — the wizard
/// only shows this step on Mac, so non-Mac builds never see the value
/// but the command needs to exist for the invoke_handler! list.
#[cfg(target_os = "macos")]
#[tauri::command]
fn check_microphone_status_mac() -> String {
    audio::microphone_status().to_string()
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn check_microphone_status_mac() -> String {
    "granted".to_string()
}

/// Mac-only: trigger the macOS mic-permission prompt by calling
/// `AVCaptureDevice.requestAccessForMediaType:completionHandler:`.
///
/// This is necessary in addition to the status check because macOS only
/// adds Bulbul to the System Settings → Privacy → Microphone list once
/// the app has actually called requestAccess at least once. Without
/// this, the user clicks "Open Microphone Settings", sees the right
/// pane, but no Bulbul row to toggle — Accessibility doesn't have this
/// quirk because AXIsProcessTrusted's prompt option registers us.
///
/// Fire-and-forget: the completion block is a no-op. The wizard polls
/// `check_microphone_status_mac` every 1.5s and updates the UI when
/// the user responds to the OS prompt (or toggles the slider later).
#[cfg(target_os = "macos")]
#[tauri::command]
fn request_microphone_access_mac() {
    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, Bool};
    use objc2_foundation::NSString;

    // SAFETY: AVCaptureDevice.requestAccessForMediaType:completionHandler:
    // is documented as callable from any thread. The completion block is
    // RcBlock-allocated so it lives on the heap until AVFoundation
    // releases its retain after invoking it.
    unsafe {
        let Some(cls) = AnyClass::get(c"AVCaptureDevice") else {
            tracing::warn!(
                "AVCaptureDevice class not found; cannot request mic access"
            );
            return;
        };
        let media_type = NSString::from_str("soun");
        // objc2::runtime::Bool (not plain Rust bool) is required here:
        // block2::RcBlock::new needs every arg type to implement Encode,
        // which Rust's bool does not in the objc2 0.6 / block2 0.6 setup.
        let block = RcBlock::new(|_granted: Bool| {});
        let _: () = msg_send![
            cls,
            requestAccessForMediaType: &*media_type,
            completionHandler: &*block,
        ];
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn request_microphone_access_mac() {}

/// Mac-only: open a specific System Settings privacy pane.
///
/// `pane` is "accessibility", "microphone", or "privacy" (root).
///
/// Uses the classic `com.apple.preference.security` URL handler with
/// `Privacy_X` anchors. macOS keeps this URL as a compat shim even
/// after the Ventura rename to System Settings — it's internally
/// routed to the current Privacy & Security pane and the anchor names
/// are kept stable across versions, including Tahoe. The newer
/// `com.apple.settings.PrivacySecurity.extension` pane id is less
/// reliable: anchor resolution varies by macOS version, and since
/// `open` always exits 0 once it hands the URL off, a silently
/// ignored anchor can't be detected from the caller side.
#[cfg(target_os = "macos")]
#[tauri::command]
fn open_mac_settings_pane(pane: String) -> Result<(), String> {
    use std::process::Command;
    let url = match pane.as_str() {
        "accessibility" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        "microphone" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        }
        "privacy" => "x-apple.systempreferences:com.apple.preference.security",
        other => return Err(format!("unknown settings pane: {other}")),
    };
    Command::new("open")
        .arg(url)
        .status()
        .map_err(|e| format!("open spawn failed for {url}: {e}"))
        .and_then(|s| {
            if s.success() {
                Ok(())
            } else {
                Err(format!("open exited {s} for {url}"))
            }
        })
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn open_mac_settings_pane(_pane: String) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
async fn install_staged_update(app: AppHandle) -> Result<(), String> {
    let slot = app.state::<AppState>().staged_update.clone();
    let staged = slot.lock().take();
    let Some(staged) = staged else {
        return Err("no update is staged".into());
    };
    install_update_and_restart(&app, staged)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // webkit2gtk's DMA-BUF renderer is a recurring source of blank or
    // garbled windows on NVIDIA/driver-quirky Linux boxes, and of
    // artifacts on transparent windows (which our rounded shell needs).
    // The standard workaround most shipping Tauri apps apply. Users can
    // override by exporting the variable themselves before launch.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    // Write tracing to stderr (not stdout). stdout is block-buffered
    // when the process's stdout is piped (e.g. when running under
    // `cargo run` from a captured-output dev harness), which means logs
    // can sit in a buffer for minutes before being flushed — and any
    // unflushed bytes are lost if the process exits abnormally. stderr
    // is line-buffered/unbuffered in those same conditions, so dev
    // sessions get real-time visibility.
    let _ = tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,bulbul_lib=debug")),
        )
        .try_init();

    let initial_config = config::load();
    #[cfg(target_os = "macos")]
    audio::select_input(&initial_config.input_device);
    let has_key_on_boot = initial_config.can_transcribe();
    let initial_set = HotkeySet {
        dictation: ParsedHotkey::parse(&initial_config.hotkey),
        polish_dictation: ParsedHotkey::parse(&initial_config.polish_hotkey),
        command: command_mode::hotkey(&initial_config),
        transform_bindings: Vec::new(),
    };
    let hotkey_mutex = Arc::new(Mutex::new(initial_set));
    let (hotkey_tx, hotkey_rx) = hotkey::make_channel();
    let hotkey_rx_for_setup = Mutex::new(Some(hotkey_rx));
    hotkey::set_tap_to_talk_enabled(initial_config.tap_to_talk);
    hotkey::set_mouse_mode_enabled(initial_config.mouse_mode);
    hotkey::set_mouse_button(hotkey::MouseButton::parse(&initial_config.mouse_button));
    hotkey::set_command_mouse_button(command_mode::mouse_button(&initial_config));

    // Install the global low-level keyboard hook BEFORE any Tauri plugin
    // touches the shortcut subsystem. The hook is what makes modifier-only
    // chords (Ctrl+Win, Alt+Win) work without triggering Start menu /
    // browser-menubar focus on release — it intercepts the keystrokes
    // upstream of Windows's shell. set_chord_mask is later called by
    // re_register whenever the user's dictation hotkey is itself a
    // modifier-only chord; otherwise the hook stays dormant.
    #[cfg(target_os = "windows")]
    keyboard_hook::install(hotkey_tx.clone());
    // Mouse mode: an independent LL hook, own lifecycle from the keyboard
    // one — see mouse_hook.rs for why it's a separate file/thread rather
    // than folded into the above.
    #[cfg(target_os = "windows")]
    mouse_hook::install(hotkey_tx.clone());
    // Mouse mode on Mac: a real CGEventTap that genuinely suppresses the
    // configured button, same as the Windows hook above. Spawned once at
    // boot — mouse mode has no per-hotkey state to re-parse on settings
    // changes. It retries internally, since its event tap is the one thing
    // in the app that needs a macOS permission of its own.
    #[cfg(target_os = "macos")]
    hotkey::spawn_mac_mouse_mode_watcher(hotkey_tx.clone());

    // Pre-warm the cpal/WASAPI input stream during startup so the first
    // dictation doesn't pay the device-open cost (200–700ms on observed
    // hardware). Done off-thread because the WASAPI handshake blocks for
    // ~300ms and we don't want to slow the visible launch.
    std::thread::Builder::new()
        .name("bulbul-audio-prewarm".into())
        .spawn(|| audio::prewarm())
        .expect("spawn audio prewarm thread");

    tauri::Builder::default()
        // Single-instance MUST be the first plugin registered. When a second
        // Bulbul launch is attempted, this callback fires inside the already-
        // running process and the new process exits immediately — before it
        // can touch the global hotkey, the modifier-chord watcher, the
        // shared SQLite db, the tray, or the config file. Focusing the
        // existing main window gives the user visible feedback so the
        // double-launch doesn't feel like nothing happened.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // `bulbul --toggle-dictation` from a second process lands
            // here inside the primary. This is the universal hotkey
            // fallback for Linux desktops where no global-shortcut
            // mechanism works (e.g. GNOME Wayland rejecting the portal):
            // the user binds a DE-level custom shortcut to the command
            // and it drives hold-to-talk as a toggle. Works on every
            // platform, but only Linux docs advertise it.
            if argv.iter().any(|a| a == "--toggle-dictation") {
                cli_toggle_dictation(app, false);
            } else if argv.iter().any(|a| a == "--toggle-polish") {
                cli_toggle_dictation(app, true);
            } else if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
                set_webview_memory_level(&w, false);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            feedback::send_feedback,
            get_linux_support_info,
            check_accessibility_status_mac,
            prime_accessibility_mac,
            check_microphone_status_mac,
            request_microphone_access_mac,
            #[cfg(target_os = "macos")]
            mac_audio_inputs,
            #[cfg(target_os = "macos")]
            mac_audio_status,
            #[cfg(target_os = "macos")]
            mac_audio_test,
            open_mac_settings_pane,
            relaunch_app,
            reset_accessibility_mac,
            mouse_mode_available,
            get_config,
            save_config,
            validate_api_key,
            test_stt_endpoint,
            test_llm_endpoint,
            list_local_models,
            local_engine_status,
            check_custom_model,
            install_local_engine,
            download_local_model,
            cancel_local_model_download,
            delete_local_model,
            list_cerebras_models,
            complete_onboarding,
            inpage_hotkey,
            track_event,
            check_for_updates,
            get_staged_update_version,
            install_staged_update,
            get_autostart,
            set_autostart,
            set_tray_visible,
            show_settings_window,
            set_overlay_height,
            start_overlay_drag,
            end_overlay_drag,
            get_home_stats,
            get_recent_dictations,
            delete_dictation,
            get_insights_usage,
            get_voice_stats,
            refresh_voice_narrative,
            list_dictionary,
            add_dictionary_entry,
            update_dictionary_entry,
            delete_dictionary_entry,
            correction_suggestions,
            dismiss_correction_suggestion,
            list_corrections,
            list_snippets,
            add_snippet,
            update_snippet,
            delete_snippet,
            list_transforms,
            add_transform,
            update_transform,
            delete_transform,
            run_transform_on_text,
            set_default_transform,
            reset_transforms,
            list_transform_slot_statuses,
            list_notes,
            get_note,
            create_note,
            update_note,
            delete_note,
            open_scratchpad,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // A verified package from a previous session is given a chance to
            // install before Bulbul exposes any of its windows.
            let defer_interface_for_pending_update = pending_update_exists(&handle);

            // Let the Windows keyboard-hook thread surface hotkey-health to the
            // dashboard (it was spawned earlier, before the app handle existed).
            #[cfg(target_os = "windows")]
            keyboard_hook::set_app_handle(handle.clone());

            // Must precede install_global_shortcuts below — the Linux
            // hotkey watchers (portal + X11) report their fate through
            // linux_env::emit_hotkey_status, which needs the handle.
            #[cfg(target_os = "linux")]
            {
                linux_env::set_app_handle(handle.clone());
                spawn_signal_watcher(handle.clone());
                // Kernel uinput virtual keyboard — the injection path that
                // actually works on GNOME Wayland (below the compositor,
                // so Mutter can't drop it). Ready immediately when the
                // .deb granted access (setgid + udev rule); otherwise this
                // fails quietly and the portal/tool/clipboard chain covers
                // it. Works on every session type, so init unconditionally.
                match inject::linux_uinput::init() {
                    Ok(()) => linux_env::emit_paste_status(
                        "uinput",
                        "Typing via a kernel virtual keyboard — works in every app.".into(),
                    ),
                    Err(e) => tracing::info!("uinput not available ({e}); using fallbacks"),
                }
                // Wayland: also bring up the RemoteDesktop paste portal as
                // a no-privilege fallback for when uinput access wasn't
                // granted (e.g. AppImage). Its one-time dialog appears at
                // launch. No-op on X11.
                if linux_env::is_wayland() && !inject::linux_uinput::is_ready() {
                    inject::linux_portal_paste::spawn();
                }
            }

            // Build tray-icon variants. Mac uses a dedicated monochrome
            // template asset (black silhouette on transparent) so the
            // menu bar can recolor it for dark mode and selected
            // states. Windows + Linux use the bundled colored icon and
            // tint it red to flag "missing API key" state.
            //
            // The "no key" indicator differs by platform:
            //   - Win/Linux: tinted-red variant of the same icon
            //   - Mac: same template icon (state surfaced via tooltip)
            //     since you can't tint a template — the OS overrides
            //     the color anyway. tray.set_icon also can't preserve
            //     the template flag mid-run, so we leave the icon
            //     alone on Mac and let the tooltip carry state.
            #[cfg(target_os = "macos")]
            let active_icon = {
                let img = tauri::image::Image::from_bytes(include_bytes!(
                    "../icons/tray-icon@2x.png"
                ))
                .expect("tray-icon@2x.png failed to decode");
                OwnedIcon::from_image(&img)
            };
            #[cfg(not(target_os = "macos"))]
            let active_icon = {
                let default_icon = handle
                    .default_window_icon()
                    .expect("default window icon must be available")
                    .to_owned();
                OwnedIcon::from_image(&default_icon)
            };
            #[cfg(target_os = "macos")]
            let no_key_icon = active_icon.clone();
            #[cfg(not(target_os = "macos"))]
            let no_key_icon = active_icon.tinted_red();
            let recording_icon = active_icon.tinted_accent();
            let icons = Arc::new(IconVariants {
                active: active_icon,
                no_key: no_key_icon,
                recording: recording_icon,
            });

            let db_handle = match db::open() {
                Ok(d) => d,
                Err(e) => {
                    tracing::error!("could not open sqlite db: {e:#}");
                    return Err(format!("db open: {e:#}").into());
                }
            };

            let slot_statuses_arc =
                Arc::new(Mutex::new(Vec::<hotkey::TransformSlotStatus>::new()));

            handle.manage(AppState {
                config: Arc::new(Mutex::new(initial_config)),
                hotkeys: hotkey_mutex.clone(),
                hotkey_tx: hotkey_tx.clone(),
                transform_slot_statuses: slot_statuses_arc.clone(),
                icons,
                db: db_handle,
                regex_cache: Arc::new(db::RegexCache::new()),
                staged_update: Arc::new(Mutex::new(None)),
                overlay_drag: Arc::new(Mutex::new(None)),
            });

            // Warm the dictionary/snippet regex caches in the background so the
            // first dictation of the session isn't slower than every one after.
            {
                let state = handle.state::<AppState>();
                let regex_cache = state.regex_cache.clone();
                let db = state.db.clone();
                std::thread::spawn(move || regex_cache.warm(&db));
            }

            // Initial registration happens here; refresh_transform_bindings
            // below also re-runs install_global_shortcuts so the slot
            // hotkeys get wired up the first time. Both runs are idempotent
            // because install_global_shortcuts unregisters everything
            // first.
            let _ = hotkey::install_global_shortcuts(
                &handle,
                hotkey_mutex.clone(),
                hotkey_tx.clone(),
            );

            // Always build the tray, even when hide_tray is on. Windows
            // identifies our icon to Explorer by (hwnd, uID) only — the
            // underlying tray-icon crate never sets NIF_GUID — so Explorer's
            // own notification-area cache (NotifyIconSettings) is keyed off
            // whatever it last saw for that identity. Skipping registration
            // entirely for a whole session (the previous approach) means we
            // never give Explorer a fresh signal either way, so a real OS
            // restart can redraw a stale icon straight from that cache —
            // which a dev-build relaunch never reproduces, since that never
            // restarts explorer.exe. Building it fresh every boot keeps
            // Explorer's cache in sync with what this process actually wants.
            setup_tray(&handle, has_key_on_boot)?;
            let hide_tray_on_boot = handle.state::<AppState>().config.lock().hide_tray;
            if hide_tray_on_boot {
                hide_tray_after_grace(&handle);
            }
            let show_overlay_on_boot = !defer_interface_for_pending_update
                && (!cfg!(target_os = "macos") || !hide_tray_on_boot);
            setup_overlay_window(&handle, show_overlay_on_boot)?;
            setup_scratchpad_window(&handle)?;
            reconcile_autostart(&handle);

            if let Some(window) = handle.get_webview_window("main") {
                // Mac uses the borderless + transparent + overlay-titlebar
                // configuration from tauri.conf.json so the rounded shell
                // shows around the floating traffic lights — same visual
                // language as Linear, Raycast, Things. The React TitleBar
                // hides its Win-style min/max/close on .platform-mac and
                // adds 80px of leading padding so the sidebar toggle sits
                // clear of the traffic lights.

                let cfg = handle.state::<AppState>().config.clone();
                let want_show = {
                    let c = cfg.lock();
                    !c.can_transcribe() || c.open_dashboard_on_launch
                };
                if want_show && !defer_interface_for_pending_update {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                // Idle memory: matches whichever state the window actually
                // starts in above (visible or hidden-until-first-open).
                set_webview_memory_level(&window, !want_show || defer_interface_for_pending_update);
                let win_handle = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        // Mac: hiding a window that's inside a fullscreen
                        // Space leaves the Space behind as a black screen —
                        // classic AppKit behavior since NSWindow.hide isn't
                        // aware of NSWindowStyleMaskFullScreen. Exit the
                        // fullscreen Space first, then hide once the exit
                        // animation lands, so the user snaps back to their
                        // previous Space cleanly.
                        #[cfg(target_os = "macos")]
                        {
                            if matches!(win_handle.is_fullscreen(), Ok(true)) {
                                let _ = win_handle.set_fullscreen(false);
                                let after = win_handle.clone();
                                std::thread::spawn(move || {
                                    // AppKit's fullscreen exit animates over
                                    // ~500-700ms. Poll every 100ms, cap at 3s
                                    // so a stuck transition can't deadlock.
                                    for _ in 0..30 {
                                        std::thread::sleep(std::time::Duration::from_millis(100));
                                        if matches!(after.is_fullscreen(), Ok(false)) {
                                            break;
                                        }
                                    }
                                    let _ = after.hide();
                                    set_webview_memory_level(&after, true);
                                });
                                return;
                            }
                        }
                        let _ = win_handle.hide();
                        set_webview_memory_level(&win_handle, true);
                    }
                });
            }

            // Initial transform slot hotkey bindings.
            refresh_transform_bindings(&handle, &handle.state::<AppState>());

            let rx = hotkey_rx_for_setup
                .lock()
                .take()
                .expect("hotkey rx already consumed");
            spawn_orchestrator(handle.clone(), rx);
            spawn_hover_watcher(handle.clone());
            spawn_idle_working_set_trimmer();

            // Auto-update: silently poll GitHub Releases on a 6-hour cadence
            // (10s grace after boot), persist verified installers, and fire
            // `update-staged` for the immediate-install UI.
            spawn_update_watcher(handle.clone());

            if defer_interface_for_pending_update {
                let startup_handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    apply_persisted_update_on_launch(&startup_handle).await;
                    // A successful install does not return: Windows hands off
                    // to its installer, while macOS/Linux restart below.
                    reveal_interface_after_pending_update(&startup_handle);
                });
            }

            // Remote cleanup-model chain: lets a future Groq model rotation
            // be fixed by editing bulbultypes.xyz/models.json, not shipping
            // a release. See model_config.rs.
            model_config::spawn_model_config_watcher(handle.clone());

            // Telemetry boot. The opt-in toggle is per-call, but we always
            // start the periodic flush so any track() calls that happen
            // while opted in get drained on a steady cadence. If the user
            // is opted out, the buffer never fills (no one calls track),
            // so the flush is a no-op.
            telemetry::spawn_periodic_flush();
            {
                let state = handle.state::<AppState>();
                let cfg = state.config.lock();
                if cfg.telemetry_enabled {
                    telemetry::track(
                        "app_started",
                        serde_json::json!({
                            "has_api_key": cfg.has_api_key(),
                            "mode": cfg.mode.as_str(),
                            "language": cfg.language,
                            "theme": cfg.theme,
                            "onboarding_completed": cfg.onboarding_completed,
                            "style_enabled": cfg.style_enabled,
                            "personalize_cleanup": cfg.personalize_cleanup,
                            "open_dashboard_on_launch": cfg.open_dashboard_on_launch,
                        }),
                    );
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Bulbul")
        .run(|app, event| {
            // macOS: when the user closes the window (red traffic light)
            // we call `prevent_close` + `window.hide()` — the process keeps
            // running so dictation still works. Without an explicit Reopen
            // handler, though, clicking the dock icon afterwards does
            // nothing because Tauri doesn't auto-show hidden windows. Mac
            // users (rightly) expect dock-icon click to bring the app
            // forward, so we re-show the main window here. Same code path
            // covers Cmd+Tab activation that lands on Bulbul when no
            // window is visible.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                show_settings(app);
            }
            let _ = (app, event);
        });
}

fn setup_tray(app: &AppHandle, has_key: bool) -> tauri::Result<()> {
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let check_update = MenuItem::with_id(app, "check_update", "Check for updates", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Bulbul", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&settings, &check_update, &quit])?;

    let state = app.state::<AppState>();
    let initial_icon = if has_key {
        state.icons.active.to_image()
    } else {
        state.icons.no_key.to_image()
    };
    let tooltip = if has_key {
        "Bulbul — hold your hotkey to dictate"
    } else {
        "Bulbul — set your Groq API key in Settings"
    };

    // `mut` is unused on non-Mac (the cfg-gated reassignment below
    // compiles away). Suppress the lint rather than duplicate the
    // whole builder chain.
    #[allow(unused_mut)]
    let mut tray_builder = TrayIconBuilder::with_id("bulbul-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(tooltip)
        .icon(initial_icon);
    #[cfg(target_os = "macos")]
    {
        // Mac: render the icon as an NSImage template so the menu bar
        // owns the color (auto-inverts for dark mode, highlights when
        // selected, etc). Requires the icon to be a pure-black
        // silhouette on transparent, which tray-icon@2x.png is.
        tray_builder = tray_builder.icon_as_template(true);
    }
    let tray = tray_builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "settings" => show_settings(app),
            "check_update" => {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    use tauri_plugin_updater::UpdaterExt;
                    let result = match app_clone.updater() {
                        Ok(u) => u.check().await,
                        Err(e) => {
                            notify(&app_clone, "Update check failed", &format!("{e}"));
                            return;
                        }
                    };
                    match result {
                        Ok(Some(update)) => notify(
                            &app_clone,
                            "Update available",
                            &format!("Bulbul v{} is available — open Settings to install.", update.version),
                        ),
                        Ok(None) => notify(&app_clone, "Bulbul is up to date", ""),
                        Err(e) => notify(&app_clone, "Update check failed", &format!("{e}")),
                    }
                });
            }
            "quit" => {
                // Mode-B promise: "install on next restart". If an update
                // is already downloaded, the installer takes over from
                // here — passive mode runs ~3s of UI then relaunches.
                install_staged_if_present(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left,
                button_state: tauri::tray::MouseButtonState::Up,
                ..
            } = event
            {
                show_settings(tray.app_handle());
            }
        })
        .build(app)?;
    // Tauri 2's builder has no .visible() — build() always adds the icon
    // visible (Windows NIM_ADD). Callers that want it hidden apply that
    // afterwards (see hide_tray_after_grace) rather than skipping this
    // build entirely, so Explorer's own icon cache gets a real registration
    // every session regardless of hide_tray.
    let _ = tray;
    Ok(())
}

/// Hides a just-built tray after a short grace period instead of
/// synchronously in the same call as build(). On a genuine OS restart (as
/// opposed to a plain process relaunch) explorer.exe's notification-area
/// host isn't always ready the instant an autostart app launches —
/// Shell_NotifyIcon(NIM_ADD) can silently fail, and the underlying tray-icon
/// crate re-registers automatically once Explorer's "TaskbarCreated"
/// broadcast arrives, always visible, with no hook for us to re-apply a
/// hidden state at that point. Hiding immediately after build() used to race
/// that same not-ready-yet window and fail outright ("Error removing system
/// tray icon"). Giving the initial add a short window to actually land
/// before hiding sidesteps both failure modes.
fn hide_tray_after_grace(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if let Some(tray) = app.tray_by_id("bulbul-tray") {
            let _ = tray.set_visible(false);
        }
    });
}

#[cfg(target_os = "macos")]
thread_local! {
    static MAC_OVERLAY_PANEL: std::cell::RefCell<Option<objc2::rc::Retained<objc2_app_kit::NSPanel>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(target_os = "macos")]
fn mac_overlay_panel() -> Option<objc2::rc::Retained<objc2_app_kit::NSPanel>> {
    MAC_OVERLAY_PANEL.with(|panel| panel.borrow().clone())
}

#[cfg(target_os = "macos")]
fn create_mac_overlay_panel(overlay: &tauri::WebviewWindow, mtm: objc2::MainThreadMarker) -> tauri::Result<()> {
    use objc2_app_kit::{
        NSBackingStoreType, NSColor, NSPanel, NSStatusWindowLevel, NSView, NSWindow,
        NSWindowCollectionBehavior as Behavior, NSWindowStyleMask,
    };
    use objc2_foundation::{NSProcessInfo, NSString};

    // Retain the Tauri webview as-is. AppKit presents its view inside a real
    // nonactivating panel, while Tauri still owns its webview and IPC.
    let window = unsafe { &*overlay.ns_window()?.cast::<NSWindow>() };
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        mtm.alloc(),
        window.frame(),
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setTitle(&NSString::from_str("Bulbul Overlay"));
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    panel.setFloatingPanel(true);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setHidesOnDeactivate(false);
    panel.setIgnoresMouseEvents(true);
    panel.setLevel(NSStatusWindowLevel);

    let mut behavior = Behavior::CanJoinAllSpaces
        | Behavior::FullScreenAuxiliary
        | Behavior::FullScreenDisallowsTiling
        | Behavior::IgnoresCycle;
    if NSProcessInfo::processInfo().operatingSystemVersion().majorVersion >= 13 {
        behavior.insert(Behavior::CanJoinAllApplications);
    }
    panel.setCollectionBehavior(behavior);
    if let Some(content) = window.contentView() {
        // Tao still reads the host's contentView when moving or resizing it.
        window.setContentView(Some(&NSView::new(mtm)));
        panel.setContentView(Some(&content));
    }
    MAC_OVERLAY_PANEL.with(|state| *state.borrow_mut() = Some(panel));
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn mac_audio_inputs() -> Result<Vec<audio::InputDevice>, String> {
    audio::input_devices().map_err(|error| format!("{error:#}"))
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn mac_audio_status() -> audio::InputStatus {
    audio::input_status()
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn mac_audio_test(enabled: bool) -> Result<(), String> {
    audio::set_input_test(enabled).map_err(|error| format!("{error:#}"))
}

fn setup_overlay_window(app: &AppHandle, visible: bool) -> tauri::Result<()> {
    // Wayland has no global window positioning — set_position is a
    // no-op and the compositor drops new windows wherever it likes
    // (usually dead center). A "bottom-center pill" that actually
    // renders mid-screen looks like a bug (testers read it as "the
    // tray is in the middle of my desktop"), and some compositors
    // focus it on map, which would steal the paste target. Skip the
    // pill entirely on Wayland until a gtk-layer-shell integration
    // lands; every consumer (position/height/hover) already
    // None-guards on the window lookup. X11 sessions keep the pill.
    #[cfg(target_os = "linux")]
    if linux_env::is_wayland() {
        tracing::info!("Wayland session: overlay pill disabled (no global positioning)");
        return Ok(());
    }

    let overlay = WebviewWindowBuilder::new(
        app,
        "overlay",
        WebviewUrl::App("index.html#overlay".into()),
    )
    .title("Bulbul Overlay")
    .inner_size(OVERLAY_WIDTH, OVERLAY_HEIGHT)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .transparent(true)
    .shadow(false)
    .visible(visible && !cfg!(target_os = "macos"))
    .focused(false)
    .build()?;
    let _ = overlay.set_ignore_cursor_events(true);
    #[cfg(target_os = "macos")]
    {
        let mtm = objc2::MainThreadMarker::new().expect("overlay setup runs on the main thread");
        create_mac_overlay_panel(&overlay, mtm)?;
        place_mac_overlay(app, MacOverlayPlacement::Startup, None, true);
        if visible {
            show_overlay(&overlay)?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    position_overlay(app);
    // Starts visible-but-idle (no dictation yet at boot) — trim right away
    // instead of waiting for the first state transition.
    set_webview_memory_level(&overlay, true);
    Ok(())
}

fn show_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        set_webview_memory_level(&window, false);
    }
}

/// Toggle-mode dictation for external triggers (CLI re-invocation via
/// single-instance, SIGUSR1/2 on Linux). Hold-to-talk needs a press AND
/// a release, but a DE shortcut can only fire a command — so the first
/// call starts recording, the second stops it. The orchestrator ignores
/// a press while recording and a release while idle, so drift between
/// this flag and actual recorder state (e.g. the user mixed hotkey and
/// CLI mid-recording) self-corrects after one extra invocation.
fn cli_toggle_dictation(app: &AppHandle, polish: bool) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static ACTIVE_IS_POLISH: AtomicBool = AtomicBool::new(false);

    let Some(state) = app.try_state::<AppState>() else {
        tracing::warn!("cli toggle before AppState ready — ignored");
        return;
    };
    if !ACTIVE.swap(true, Ordering::SeqCst) {
        ACTIVE_IS_POLISH.store(polish, Ordering::SeqCst);
        let evt = if polish {
            HotkeyEvent::PolishDictationPressed
        } else {
            HotkeyEvent::DictationPressed
        };
        tracing::info!("cli toggle: start (polish={polish})");
        let _ = state.hotkey_tx.send(evt);
    } else {
        ACTIVE.store(false, Ordering::SeqCst);
        // Release with the same flavor the recording started with; the
        // orchestrator treats both release types identically anyway.
        let evt = if ACTIVE_IS_POLISH.load(Ordering::SeqCst) {
            HotkeyEvent::PolishDictationReleased
        } else {
            HotkeyEvent::DictationReleased
        };
        tracing::info!("cli toggle: stop");
        let _ = state.hotkey_tx.send(evt);
    }
}

/// Fire a hold-to-talk dictation from an in-page key event in one of Bulbul's
/// OWN WebView windows (setup wizard, scratchpad). A recent WebView2 update
/// stopped delivering modifier-only chords (Ctrl+Win) to our global keyboard
/// hook while Bulbul's own window is focused — so pressing the hotkey inside
/// those windows never started dictation. The keys DO still reach the web page,
/// so the page detects the completed chord itself and drives the real pipeline
/// through here: on press the orchestrator starts recording and shows the
/// listening tray; on release it transcribes and, since Bulbul is the
/// foreground app, routes the text back into whichever Bulbul window is
/// focused. The orchestrator's one-recording-at-a-time guard means this can't
/// double-fire even if the global hook also fires.
#[tauri::command]
fn inpage_hotkey(pressed: bool, state: tauri::State<'_, AppState>) {
    let evt = if pressed {
        HotkeyEvent::DictationPressed
    } else {
        HotkeyEvent::DictationReleased
    };
    tracing::info!(
        "inpage_hotkey: {} (in-page chord fallback)",
        if pressed { "press" } else { "release" }
    );
    let _ = state.hotkey_tx.send(evt);
}

/// Mirrors whether a dictation is currently in flight (set from
/// `apply_overlay_visibility_for_state`, which runs on every
/// `emit_status` call). The only reader is the idle working-set trimmer
/// below — it's a coarse gate, not a lock, but it's enough to rule out
/// the one scenario worth ruling out: a trim's page eviction landing at
/// the exact moment a hotkey fires and needing a soft-fault to bring a
/// hot-path page back.
static RECORDING_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Periodically ask Windows to trim `bulbul.exe`'s own working set —
/// separate from the WebView2 windows (see `set_webview_memory_level`),
/// this is the ~50MB backend process itself. `EmptyWorkingSet` doesn't
/// free anything or evict working data; it just moves currently-unused
/// physical pages to the standby list, and the very next touch soft-faults
/// them back in (typically sub-millisecond — the pages are still in RAM,
/// just no longer charged to this process's working set). That soft-fault
/// cost is why this deliberately does NOT run on a tight loop: Microsoft's
/// own guidance (and prior art in other trimming tools) is that calling it
/// often enough to matter causes needless paging/perf overhead, and it's
/// only worth doing when the process is actually going to sit idle a
/// while. A long cadence (2 minutes after boot to let init settle, then
/// every 20 minutes) stays well inside "used sparingly" while still
/// reclaiming the same memory a genuinely idle process would eventually
/// give back on its own — this just does it proactively instead of
/// waiting on OS memory pressure.
///
/// Skips the trim entirely while `RECORDING_ACTIVE` is set, so a page
/// evicted here can never be the reason a hotkey-triggered read stalls —
/// the hook thread and orchestrator are otherwise untouched by this.
#[cfg(target_os = "windows")]
fn spawn_idle_working_set_trimmer() {
    use std::sync::atomic::Ordering;
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::GetCurrentProcess;

    thread::spawn(|| loop {
        thread::sleep(Duration::from_secs(120));
        if RECORDING_ACTIVE.load(Ordering::Relaxed) {
            tracing::debug!("idle working-set trim: skipped, dictation in flight");
        } else {
            let handle = unsafe { GetCurrentProcess() };
            if let Err(e) = unsafe { EmptyWorkingSet(handle) } {
                tracing::debug!("EmptyWorkingSet failed: {e:#}");
            }
        }
        thread::sleep(Duration::from_secs(20 * 60));
    });
}

#[cfg(not(target_os = "windows"))]
fn spawn_idle_working_set_trimmer() {}

/// SIGUSR2 toggles dictation, SIGUSR1 toggles polish dictation — the
/// signal-level equivalent of `--toggle-dictation` for users who prefer
/// `kill -USR2 $(pidof bulbul)` in a compositor keybinding (Sway,
/// Hyprland) over spawning a second process.
#[cfg(target_os = "linux")]
fn spawn_signal_watcher(app: AppHandle) {
    use signal_hook::consts::{SIGUSR1, SIGUSR2};
    use signal_hook::iterator::Signals;

    let mut signals = match Signals::new([SIGUSR1, SIGUSR2]) {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!("could not install SIGUSR handlers: {e:#}");
            return;
        }
    };
    thread::spawn(move || {
        for sig in signals.forever() {
            match sig {
                SIGUSR2 => cli_toggle_dictation(&app, false),
                SIGUSR1 => cli_toggle_dictation(&app, true),
                _ => {}
            }
        }
    });
}

fn spawn_orchestrator(handle: AppHandle, rx: std::sync::mpsc::Receiver<HotkeyEvent>) {
    // The receiver is wired up at boot in `setup`; the plugin's press
    // handlers + release poller (see hotkey.rs) send events through it.

    thread::spawn(move || {
        // meta.mode carries the cleanup mode chosen at press time:
        //   - DictationPressed       → cfg.mode (whatever the user set)
        //   - PolishDictationPressed → CleanupMode::Polished, forced
        // Release handlers ignore which key fired and just process the
        // active recording with whatever meta.mode says.
        let mut active: Option<(Recorder, PendingDictation)> = None;
        for evt in rx {
            match evt {
                HotkeyEvent::DictationPressed | HotkeyEvent::PolishDictationPressed | HotkeyEvent::CommandPressed => {
                    let press_received_at = Instant::now();
                    tracing::debug!("orchestrator: received DictationPressed");
                    // Cross-key race guard: only one recording in flight at
                    // a time. (Each hotkey's plugin handler has its own
                    // auto-repeat guard; this catches near-simultaneous
                    // presses of both hotkeys.)
                    if active.is_some() {
                        continue;
                    }
                    let cfg_arc = handle.state::<AppState>().config.clone();
                    let cfg = cfg_arc.lock().clone();
                    if !cfg.can_transcribe() {
                        let hint = cfg.transcribe_setup_hint();
                        emit_status(&handle, "error", Some(hint.into()));
                        notify(&handle, "Bulbul", hint);
                        show_settings(&handle);
                        continue;
                    }
                    let is_command = matches!(evt, HotkeyEvent::CommandPressed);
                    // A command needs an LLM as well as speech-to-text: say so
                    // up front rather than after the user has spoken.
                    if is_command && !cfg.can_clean_up() {
                        let hint = cfg.llm_setup_hint();
                        emit_status(&handle, "error", Some(hint.into()));
                        notify(&handle, "Bulbul command mode", hint);
                        show_settings(&handle);
                        continue;
                    }
                    if is_command && !cfg.command_mode_enabled {
                        continue;
                    }
                    let cleanup_mode = if matches!(evt, HotkeyEvent::PolishDictationPressed) {
                        CleanupMode::Polished
                    } else {
                        cfg.mode.clone()
                    };
                    let pre_recorder = Instant::now();
                    match Recorder::start() {
                        Ok(rec) => {
                            let recorder_ready = Instant::now();
                            tracing::info!(
                                "recording started (mode={cleanup_mode:?}) — config_lock+mode={}µs Recorder::start={}ms",
                                pre_recorder.duration_since(press_received_at).as_micros(),
                                recorder_ready.duration_since(pre_recorder).as_millis(),
                            );
                            emit_status(
                                &handle,
                                "listening",
                                if is_command { Some("Listening for a command".to_string()) } else { None },
                            );
                            let after_emit = Instant::now();
                            tracing::debug!(
                                "orchestrator: emit_status(listening) took {}µs; total press→listening={}ms",
                                after_emit.duration_since(recorder_ready).as_micros(),
                                after_emit.duration_since(press_received_at).as_millis(),
                            );
                            let app = window_info::foreground_app();
                            let meta = PendingDictation {
                                started_at: Instant::now(),
                                foreground_app: app.as_ref().map(|a| a.id.clone()),
                                foreground_app_display: app.and_then(|a| a.display),
                                language: cfg.language.clone(),
                                mode: cleanup_mode,
                                command: is_command,
                            };
                            active = Some((rec, meta));
                        }
                        Err(e) => {
                            tracing::error!("recorder start failed: {e:#}");
                            emit_status(&handle, "error", Some(format!("{e:#}")));
                            notify(&handle, "Bulbul mic error", &format!("{e:#}"));
                        }
                    }
                }
                HotkeyEvent::DictationReleased | HotkeyEvent::PolishDictationReleased | HotkeyEvent::CommandReleased => {
                    let Some((rec, meta)) = active.take() else {
                        continue;
                    };
                    let captured = rec.captured_seconds();
                    let cfg_arc = handle.state::<AppState>().config.clone();
                    let mut cfg = cfg_arc.lock().clone();
                    // Honor the cleanup mode chosen at press time — the
                    // polish hotkey forces Polished even if the user's
                    // global mode is Raw or Clean.
                    cfg.mode = meta.mode.clone();
                    if captured < cfg.min_recording_seconds {
                        tracing::info!(
                            "discarding {:.2}s clip (min {:.2}s)",
                            captured,
                            cfg.min_recording_seconds
                        );
                        #[cfg(target_os = "macos")]
                        rec.discard();
                        emit_status(&handle, "idle", Some("Too short, ignored.".into()));
                        continue;
                    }
                    let result = match rec.finish() {
                        Ok(r) => r,
                        Err(e) => {
                            #[cfg(target_os = "macos")]
                            tracing::error!("audio: finishing the recording failed: {e:#}");
                            #[cfg(not(target_os = "macos"))]
                            tracing::error!("encoding WAV failed: {e:#}");
                            emit_status(&handle, "error", Some(format!("{e:#}")));
                            notify(&handle, "Bulbul audio error", &format!("{e:#}"));
                            continue;
                        }
                    };
                    // Energy gate: drop near-silent clips before they reach
                    // Whisper — otherwise it hallucinates "thank you" / "you" /
                    // "thanks for watching" / Hindi-equivalent phrases that
                    // can slip past the post-STT denylist.
                    //
                    // We look at TWO numbers:
                    //   1. peak across the whole clip — a safety floor so a
                    //      completely silent capture (mic muted, wrong input
                    //      device) can't get through on a fluke.
                    //   2. RMS of the loudest 30 ms window — the actual
                    //      "is there speech in here?" signal. Clip-wide RMS
                    //      used to live here, but it punished slow speakers
                    //      and distant talkers: a 4 s clip with 1 s of
                    //      leading silence + 3 s of quiet speech has its
                    //      average dragged 6+ dB below the real speech
                    //      level, so even clearly audible voice got
                    //      rejected. The per-window max ignores dead air
                    //      and tracks the loudest actual moment.
                    //
                    // Thresholds:
                    //   peak ≥ -55 dBFS — anything quieter is genuinely empty.
                    //   max_window_rms ≥ -50 dBFS — covers normal speech
                    //     (~-25), soft speech (~-35), and far-field /
                    //     across-the-room speech (~-45 to -48). AGC
                    //     downstream still amplifies whisper-level audio
                    //     up to +30 dB before it reaches Whisper.
                    const SILENCE_PEAK_DBFS: f32 = -55.0;
                    const SILENCE_WINDOW_RMS_DBFS: f32 = -50.0;
                    if result.peak_dbfs < SILENCE_PEAK_DBFS
                        || result.max_window_rms_dbfs < SILENCE_WINDOW_RMS_DBFS
                    {
                        tracing::info!(
                            "discarding silent clip (peak={:.1} dBFS, rms={:.1} dBFS, max_window_rms={:.1} dBFS, {:.2}s)",
                            result.peak_dbfs,
                            result.rms_dbfs,
                            result.max_window_rms_dbfs,
                            result.seconds
                        );
                        emit_status(
                            &handle,
                            "idle",
                            Some("Too quiet to transcribe — speak closer to the mic.".into()),
                        );
                        continue;
                    }
                    let duration_ms = meta.started_at.elapsed().as_millis() as u64;
                    let handle_for_task = handle.clone();
                    let wav = result.wav;
                    if meta.command {
                        emit_status(&handle, "processing", Some("Working on it…".to_string()));
                        tauri::async_runtime::spawn(async move {
                            command_mode::run(
                                handle_for_task,
                                cfg,
                                wav,
                                meta.foreground_app,
                                meta.foreground_app_display,
                                meta.language,
                                duration_ms,
                            )
                            .await;
                        });
                    } else {
                        emit_status(&handle, "processing", None);
                        tauri::async_runtime::spawn(async move {
                            process_pipeline(handle_for_task, cfg, wav, meta, duration_ms).await;
                        });
                    }
                }
                HotkeyEvent::TransformTriggered(transform_id) => {
                    tracing::info!("TransformTriggered received: id={}", transform_id);
                    // If Bulbul's own dashboard window is focused, the user is
                    // working in the in-app scratchpad, not another app — route
                    // the transform to the webview's textarea selection rather
                    // than the OS-selection pipeline (which can't read/replace a
                    // webview selection, so on macOS the hotkey did nothing
                    // there). Mirrors the bulbul-focused-insert dictation route;
                    // the ScratchpadView listener no-ops if there's no selection.
                    let main_focused = handle
                        .get_webview_window("main")
                        .and_then(|w| w.is_focused().ok())
                        .unwrap_or(false);
                    if main_focused {
                        let _ = handle.emit_to("main", "run-transform-in-app", transform_id);
                        continue;
                    }
                    let state = handle.state::<AppState>();
                    let cfg = state.config.lock().clone();
                    if !cfg.can_clean_up() {
                        let hint = cfg.llm_setup_hint();
                        emit_status(&handle, "error", Some(hint.into()));
                        notify(&handle, "Bulbul", hint);
                        show_settings(&handle);
                        continue;
                    }
                    let transform = match db::get_transform(&state.db, transform_id) {
                        Ok(t) => Some(t),
                        Err(e) => {
                            tracing::warn!("transform id {transform_id} missing: {e:#}");
                            None
                        }
                    };
                    let handle_for_task = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        transform_pipeline(handle_for_task, cfg, transform).await;
                    });
                }
            }
        }
    });
}

async fn transform_pipeline(app: AppHandle, cfg: Config, transform: Option<db::Transform>) {
    let t_pipeline_start = Instant::now();
    let transform_name = transform
        .as_ref()
        .map(|t| t.name.clone())
        .unwrap_or_else(|| "<fallback>".into());
    tracing::info!("transform_pipeline start: transform={transform_name}");
    // On Wayland, arboard can't reliably read a selection another app just
    // copied (the same limitation that makes dictation use wl-copy/
    // wl-paste), and opening it can fail outright — so route the pipeline's
    // clipboard through wl-clipboard there and skip arboard entirely.
    // Every other platform keeps a single reused arboard handle:
    // repeatedly re-opening arboard on Windows triggers OLE init/teardown
    // cycles that can corrupt the heap when paired with rdev's keyboard hook.
    #[cfg(target_os = "linux")]
    let use_wl = inject::wayland_clipboard_available();
    #[cfg(not(target_os = "linux"))]
    let use_wl = false;

    let mut clipboard: Option<arboard::Clipboard> = if use_wl {
        None
    } else {
        match arboard::Clipboard::new() {
            Ok(c) => Some(c),
            Err(e) => {
                tracing::error!("clipboard open failed: {e:#}");
                emit_status(&app, "error", Some(format!("Clipboard: {e:#}")));
                return;
            }
        }
    };

    let t_capture_start = Instant::now();

    // On Wayland, prefer the PRIMARY selection — it holds whatever text is
    // currently highlighted (set by mouse drag AND keyboard selection like
    // Ctrl+A), so we read it directly instead of simulating Ctrl+C. The
    // Ctrl+C copy was unreliable because the transform hotkey fires while
    // its own modifier is still held, corrupting the combo. Fall back to
    // Ctrl+C for apps that don't maintain a primary selection.
    // Read the PRIMARY selection — whatever the user has highlighted — on BOTH
    // sessions. This was Wayland-only, with X11 hardcoded to None, which forced
    // X11 down the clear-clipboard → Ctrl+C → read-back fallback below. That
    // fallback captured nothing on Mint/Cinnamon, so every transform in an
    // external app failed with "no selection captured" while the identical
    // transform worked on Wayland — purely because Wayland took this path.
    // PRIMARY is an X11 feature Wayland copied; X11 has always had it.
    #[cfg(target_os = "linux")]
    let selected_primary = if use_wl {
        inject::wayland_primary_read().filter(|s| !s.trim().is_empty())
    } else {
        inject::x11_primary_read().filter(|s| !s.trim().is_empty())
    };
    #[cfg(not(target_os = "linux"))]
    let selected_primary: Option<String> = None;

    // `original` is only saved/restored on the Ctrl+C fallback path, which
    // clobbers the clipboard. The primary path never touches it.
    let mut original: Option<String> = None;
    let selected = if let Some(p) = selected_primary {
        p
    } else {
        original = transform_clip_read(&mut clipboard, use_wl);
        transform_clip_write(&mut clipboard, use_wl, "");
        if let Err(e) = inject::send_ctrl_c() {
            emit_status(&app, "error", Some(format!("Ctrl+C failed: {e:#}")));
            notify(&app, "Bulbul polish failed", &format!("{e:#}"));
            restore_clipboard_with(&mut clipboard, use_wl, original);
            return;
        }
        // Give the foreground app a moment to populate the clipboard.
        tokio::time::sleep(Duration::from_millis(220)).await;
        transform_clip_read(&mut clipboard, use_wl).unwrap_or_default()
    };
    let t_capture_ms = t_capture_start.elapsed().as_millis() as u64;

    if selected.trim().is_empty() {
        tracing::warn!("transform_pipeline: clipboard empty after Ctrl+C (no selection captured)");
        emit_status(
            &app,
            "error",
            Some("No text selected — highlight something first.".into()),
        );
        notify(&app, "Bulbul polish", "No text selected — highlight some text and try again.");
        restore_clipboard_with(&mut clipboard, use_wl, original);
        return;
    }
    let input_chars = selected.chars().count();
    tracing::info!(
        "transform[{}] input ({} chars): {:?}",
        transform_name,
        selected.len(),
        selected.chars().take(200).collect::<String>()
    );

    let db = app.state::<AppState>().db.clone();
    const FALLBACK_PROMPT: &str = "Polish the user's text: fix grammar, improve flow, preserve meaning. Return only the rewritten text.";
    let prompt = transform.as_ref().map(|t| t.system_prompt.as_str()).unwrap_or(FALLBACK_PROMPT);

    emit_status(&app, "processing", None);
    let t_llm_start = Instant::now();
    let rl_app = app.clone();
    let on_rate_limit = move |secs: u64| {
        emit_status(&rl_app, "rate_limited", Some(format!("Rate limited · {secs}s")));
    };
    let notify_rl: &groq::RetryNotify = &on_rate_limit;
    let polished = match groq::execute_transform(&cfg, prompt, &selected, Some(notify_rl)).await {
        Ok(p) => p,
        Err(e) => {
            tracing::error!("transform failed: {e:#}");
            emit_status(&app, "error", Some(format!("{e:#}")));
            notify(&app, "Bulbul transform failed", &format!("{e:#}"));
            restore_clipboard_with(&mut clipboard, use_wl, original);
            return;
        }
    };
    let t_llm_ms = t_llm_start.elapsed().as_millis() as u64;
    tracing::info!(
        "transform output ({} chars): {:?}",
        polished.len(),
        polished.chars().take(200).collect::<String>()
    );
    if let Some(t) = &transform {
        let _ = db::bump_transform_hits(&db, t.id);
    }

    if polished.trim().is_empty() {
        emit_status(&app, "error", Some("Transform returned empty text.".into()));
        restore_clipboard_with(&mut clipboard, use_wl, original);
        return;
    }

    let regex_cache = app.state::<AppState>().regex_cache.clone();
    let (final_text, dict_hits) = regex_cache.apply_dictionary(&db, &polished);
    if !dict_hits.is_empty() {
        let _ = db::bump_dictionary_hits(&db, &dict_hits);
    }
    let final_text = if cfg.lowercase_mode { final_text.to_lowercase() } else { final_text };

    emit_status(&app, "injecting", None);
    let t_inject_start = Instant::now();
    // On ALL Linux sessions, type the result straight in via inject_text
    // (uinput first). Typing over the still-active selection replaces it, and
    // it avoids arboard entirely. The X11 branch used to go through
    // clipboard_set_and_paste (arboard clipboard write + Ctrl+V), but arboard
    // is unreliable on X11/Cinnamon — the same crate whose PRIMARY read
    // returned nothing while xclip worked — so the clipboard write silently
    // didn't take on many attempts and Ctrl+V pasted stale/empty content. The
    // keystroke still "succeeded", so the pill said done while nothing was
    // replaced (the intermittent 2-of-8 transforms). uinput is what already
    // makes dictation reliable here; use it for transforms too.
    #[cfg(target_os = "linux")]
    let inject_result: Result<(), String> =
        inject::inject_text(&final_text, cfg.copy_result_to_clipboard)
            .map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "linux"))]
    let inject_result: Result<(), String> =
        clipboard_set_and_paste(&mut clipboard, &final_text).await;

    if let Err(e) = inject_result {
        tracing::error!("transform inject failed: {e}");
        emit_status(&app, "error", Some(e.clone()));
        notify(&app, "Bulbul transform failed", &e);
        restore_clipboard_with(&mut clipboard, use_wl, original);
        return;
    }
    let t_inject_ms = t_inject_start.elapsed().as_millis() as u64;

    emit_status(&app, "done", Some(final_text.clone()));

    let t_total_ms = t_pipeline_start.elapsed().as_millis() as u64;
    let out_chars = final_text.chars().count();
    tracing::info!(
        "perf-transform[{}]: total={}ms capture={}ms llm={}ms inject={}ms | in={}c out={}c",
        transform_name,
        t_total_ms,
        t_capture_ms,
        t_llm_ms,
        t_inject_ms,
        input_chars,
        out_chars
    );

    // Drop the pipeline's clipboard handle so the background restore can
    // open its own. Then async-defer the 250ms wait + restore. Safety
    // guard: only restore if the clipboard still holds our paste — that
    // way nothing the user copies in between gets overwritten. When results
    // are kept on the clipboard there is nothing to put back.
    drop(clipboard);
    if cfg.copy_result_to_clipboard {
        return;
    }
    // Wayland: output was typed directly and never went through the
    // clipboard, but we cleared the clipboard during capture — put the
    // user's original contents back (best-effort, after a short delay).
    #[cfg(target_os = "linux")]
    if use_wl {
        if let Some(orig) = original {
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(250));
                let _ = inject::wayland_clipboard_write(&orig);
            });
        }
        return;
    }
    if let Some(orig) = original {
        let our_paste = final_text;
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(250));
            let Ok(mut cb) = arboard::Clipboard::new() else {
                return;
            };
            match cb.get_text() {
                Ok(current) if current == our_paste => {
                    let _ = cb.set_text(orig);
                }
                _ => {}
            }
        });
    }
}

/// Read clipboard text for the transform pipeline. On Wayland uses
/// wl-paste (arboard can't reliably read a selection another app just
/// copied); elsewhere uses the reused arboard handle.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
fn transform_clip_read(clipboard: &mut Option<arboard::Clipboard>, use_wl: bool) -> Option<String> {
    #[cfg(target_os = "linux")]
    if use_wl {
        return inject::wayland_clipboard_read();
    }
    clipboard.as_mut().and_then(|c| c.get_text().ok())
}

/// Write clipboard text for the transform pipeline (best-effort). On
/// Wayland uses wl-copy; elsewhere the reused arboard handle.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
fn transform_clip_write(clipboard: &mut Option<arboard::Clipboard>, use_wl: bool, text: &str) {
    #[cfg(target_os = "linux")]
    if use_wl {
        let _ = inject::wayland_clipboard_write(text);
        return;
    }
    if let Some(c) = clipboard.as_mut() {
        let _ = c.set_text(text.to_string());
    }
}

/// Non-Wayland transform output: write the result to the clipboard and
/// fire the paste combo. Wayland types directly instead (see the pipeline).
async fn clipboard_set_and_paste(
    clipboard: &mut Option<arboard::Clipboard>,
    text: &str,
) -> Result<(), String> {
    if let Some(c) = clipboard.as_mut() {
        c.set_text(text.to_string())
            .map_err(|e| format!("Clipboard: {e:#}"))?;
    }
    tokio::time::sleep(Duration::from_millis(50)).await;
    inject::send_ctrl_v().map_err(|e| format!("Paste: {e:#}"))
}

fn restore_clipboard_with(
    clipboard: &mut Option<arboard::Clipboard>,
    use_wl: bool,
    original: Option<String>,
) {
    if let Some(orig) = original {
        transform_clip_write(clipboard, use_wl, &orig);
    }
}


/// Format (raw, cleaned) pairs into a few-shot block injected into the
/// cleanup system prompt. The model sees examples of how this user's
/// dictations have historically been cleaned in the same app + mode, and
/// is asked to match the tone/vocabulary. Each text capped at 280 chars so
/// a long historical paste can't blow the prompt budget.
fn format_style_memory(pairs: &[(String, String)]) -> Option<String> {
    if pairs.is_empty() {
        return None;
    }
    let lines: Vec<String> = pairs
        .iter()
        // Oldest of the recent set first so the most-recent example is
        // closest to the actual instruction — recency bias works for us.
        .rev()
        .map(|(raw, clean)| {
            let r: String = raw.chars().take(280).collect();
            let c: String = clean.chars().take(280).collect();
            format!("Raw: {}\nCleaned: {}", r.trim(), c.trim())
        })
        .collect();
    Some(format!(
        "Recent examples of how this user's dictations have been cleaned \
         in this context. Match their vocabulary, punctuation habits, and \
         formality. Do NOT copy content from these examples into the new output \
         — they are style reference only:\n\n{}",
        lines.join("\n\n")
    ))
}

/// Format the user's past hand-corrections (V3.1 correction memory) into a
/// prompt block. Currently unused — the few-shot apply path was disabled
/// after it caused the small cleanup model to echo example text. Retained for
/// the upcoming safe apply redesign.
#[allow(dead_code)]
fn format_corrections(pairs: &[(String, String)]) -> Option<String> {
    if pairs.is_empty() {
        return None;
    }
    let lines: Vec<String> = pairs
        .iter()
        .map(|(injected, corrected)| {
            let i: String = injected.chars().take(280).collect();
            let c: String = corrected.chars().take(280).collect();
            format!("Before: {}\nAfter: {}", i.trim(), c.trim())
        })
        .collect();
    Some(format!(
        "This user has previously hand-corrected your output. When the same \
         words or patterns come up, apply the same change so they don't have to \
         fix it again. These are corrections to learn from, not text to copy:\n\n{}",
        lines.join("\n\n")
    ))
}

async fn process_pipeline(
    app: AppHandle,
    cfg: Config,
    wav: Vec<u8>,
    meta: PendingDictation,
    duration_ms: u64,
) {
    let t_pipeline_start = Instant::now();
    let audio_bytes = wav.len();
    // Hand the dictionary's canonical spellings to Whisper as a prompt hint —
    // biases the STT toward the user's preferred forms (e.g. "Groq", "iOS").
    let db = app.state::<AppState>().db.clone();
    let vocabulary: Vec<String> = db::list_dictionary(&db)
        .unwrap_or_default()
        .into_iter()
        .map(|e| e.to_word)
        .collect();

    // Shared across STT + cleanup: tell the overlay we're backing off on a
    // Groq rate limit instead of letting the dictation appear to hang.
    let rl_app = app.clone();
    let on_rate_limit = move |secs: u64| {
        emit_status(&rl_app, "rate_limited", Some(format!("Rate limited · {secs}s")));
    };
    let notify_rl: &groq::RetryNotify = &on_rate_limit;

    // A model that isn't in memory takes a few seconds to load; say so rather
    // than looking stuck on "Transcribing".
    if cfg.stt_provider == config::SttProvider::Local {
        if let Ok(local) = local_stt::get() {
            if !local.is_loaded(&cfg).await {
                emit_status(&app, "processing", Some("Loading model…".into()));
            }
        }
    }

    let t_stt_start = Instant::now();
    let stt_fell_back: bool;
    let transcript = match stt::transcribe(&cfg, wav, &vocabulary, Some(notify_rl)).await {
        Ok(t) => {
            stt_fell_back = t.fell_back_from.is_some();
            // The audio left this machine for Groq even though the user chose
            // something else — always say so.
            if let Some(from) = t.fell_back_from {
                notify(
                    &app,
                    "Bulbul used Groq for this dictation",
                    &format!(
                        "{} didn't work, so this recording was sent to Groq.                          You can turn this off in Settings.",
                        stt::provider_label(from)
                    ),
                );
            }
            t.text
        }
        Err(e) => {
            tracing::error!("STT failed: {e:#}");
            emit_status(&app, "error", Some(format!("STT: {e:#}")));
            notify(&app, "Bulbul transcription failed", &format!("{e:#}"));
            track_dictation_failed(&app, "stt", &meta.mode);
            return;
        }
    };
    let t_stt_ms = t_stt_start.elapsed().as_millis() as u64;
    tracing::debug!("raw transcript: {transcript}");
    if transcript.trim().is_empty() || groq::is_likely_hallucination(&transcript) {
        tracing::info!("dropping likely-hallucinated transcript: {transcript:?}");
        // Persist the rejected transcript so users can see WHAT Whisper
        // returned when their hotkey produced no output. If history shows
        // "thanks for watching" / "thank you" / "music", that's diagnostic
        // gold — it means the mic captured silent or near-silent audio and
        // Whisper hallucinated. The user can then fix their mic device
        // routing or hotkey conflict instead of staring at an empty UI.
        // raw_text and cleaned_text both carry the hallucinated phrase
        // (no cleanup ran); empty cleaned_text would hide the diagnostic.
        let _ = db::log_dictation_with_hits(
            &db,
            db::LogEntry {
                raw_text: transcript.clone(),
                cleaned_text: transcript.clone(),
                mode: meta.mode.clone(),
                language: meta.language.clone(),
                foreground_app: meta.foreground_app.clone(),
                foreground_app_display: meta.foreground_app_display.clone(),
                duration_ms,
            },
            &[],
            &[],
        );
        emit_status(&app, "idle", Some("No speech detected.".into()));
        return;
    }

    // Build the extra-context block appended to the cleanup system prompt.
    // Two independent contributions:
    //   1. Style preset (formal/casual/very-casual) inferred from the
    //      foreground app, when style_enabled.
    //   2. Few-shot personalization examples from the user's own past
    //      dictations in this same app + mode, when personalize_cleanup.
    // Concatenated with blank lines so the model reads them as separate
    // instructions rather than one run-on block.
    let mut style_parts: Vec<String> = Vec::new();
    if cfg.style_enabled {
        let category = cfg.category_for_app(meta.foreground_app.as_deref());
        let key = cfg.style_for_category(category);
        if let Some(m) = config::style_modifier(key) {
            style_parts.push(m.to_string());
        }
    }
    if cfg.personalize_cleanup && !matches!(cfg.mode, CleanupMode::Raw) {
        let pairs = db::style_memory(
            &db,
            meta.foreground_app.as_deref(),
            cfg.mode.as_str(),
            3,
        )
        .unwrap_or_default();
        if let Some(block) = format_style_memory(&pairs) {
            tracing::info!(
                "personalization: {} few-shot example(s) for app={:?} mode={}",
                pairs.len(),
                meta.foreground_app.as_deref().unwrap_or("(none)"),
                cfg.mode.as_str()
            );
            style_parts.push(block);
        }
    }
    // Correction memory (V3.1): the apply path is intentionally disabled.
    // Injecting past corrections as few-shot Before/After pairs caused
    // `llama-3.1-8b-instant` to emit the example text verbatim instead of
    // cleaning the real transcript (observed: a "Cloud correctly" dictation
    // came out as a stored correction's text). Capture/storage still runs so
    // the data accrues; a safe apply mechanism is pending redesign.
    // See `db::relevant_corrections` / `format_corrections` (kept for reuse).
    let style_extra: Option<String> = if style_parts.is_empty() {
        None
    } else {
        Some(style_parts.join("\n\n"))
    };

    // Venue hint: tell the cleanup model which app the text is being pasted
    // into so it can adapt formatting conventions (no markdown in shells,
    // paragraphs in email, terse in chat) without us authoring per-app rules.
    // Gated on the same toggle as Style — flipping that off disables all
    // per-app behavior in one switch.
    let app_context: Option<String> = if cfg.style_enabled {
        meta.foreground_app.as_deref().map(|exe| {
            let name = config::friendly_app_name(exe);
            format!(
                "Venue: The user's cleaned text will be pasted into {name}. \
                 Adapt formatting (markdown, code blocks, quotes, line breaks, \
                 punctuation, greeting/sign-off) to that app's conventions. \
                 Do not invent content the speaker did not say."
            )
        })
    } else {
        None
    };
    if let Some(ctx) = &app_context {
        tracing::info!("app context: {}", ctx);
    }

    let t_cleanup_start = Instant::now();
    let cleaned = match groq::cleanup(
        &cfg,
        &transcript,
        style_extra.as_deref(),
        app_context.as_deref(),
        Some(notify_rl),
    ).await {
        Ok(c) => {
            // The audio left this machine for Groq even though the user
            // chose something else for cleanup — always say so, same as STT.
            if c.fell_back_from_custom_provider {
                notify(
                    &app,
                    "Bulbul used Groq to clean up this dictation",
                    "Your cleanup server didn't work, so Groq cleaned up the text.                          You can turn this off in Settings.",
                );
            }
            c.text
        }
        Err(e) => {
            tracing::warn!("cleanup failed, falling back to raw: {e:#}");
            transcript.clone()
        }
    };
    let t_cleanup_ms = t_cleanup_start.elapsed().as_millis() as u64;
    tracing::debug!("cleaned: {cleaned}");

    let t_local_start = Instant::now();
    let regex_cache = app.state::<AppState>().regex_cache.clone();
    let (with_dict, dict_hits) = regex_cache.apply_dictionary(&db, &cleaned);
    if !dict_hits.is_empty() {
        tracing::debug!(
            "dictionary applied {} fix(es)",
            dict_hits.iter().map(|(_, c)| c).sum::<i64>()
        );
    }
    let (final_text, snip_hits) = regex_cache.apply_snippets(&db, &with_dict);
    // "All lowercase" mode: the very last step, so nothing earlier (cleanup,
    // dictionary, snippets) can bring a capital back.
    let final_text = if cfg.lowercase_mode { final_text.to_lowercase() } else { final_text };
    if !snip_hits.is_empty() {
        tracing::debug!(
            "snippets expanded {} time(s)",
            snip_hits.iter().map(|(_, c)| c).sum::<i64>()
        );
    }
    let t_local_ms = t_local_start.elapsed().as_millis() as u64;

    // Persist BEFORE inject. Previously the activity-log INSERT happened
    // after a successful paste, which meant a silent inject failure (no
    // error, but text never landed) lost the transcript permanently with
    // no way to recover it from the dashboard. Now the dashboard always
    // reflects what Whisper heard, regardless of whether the paste landed.
    // Clones used so meta stays intact for downstream callers
    // (track_dictation_failed, correction watcher).
    if let Err(e) = db::log_dictation_with_hits(
        &db,
        db::LogEntry {
            raw_text: transcript.clone(),
            cleaned_text: final_text.clone(),
            mode: meta.mode.clone(),
            language: meta.language.clone(),
            foreground_app: meta.foreground_app.clone(),
            foreground_app_display: meta.foreground_app_display.clone(),
            duration_ms,
        },
        &dict_hits,
        &snip_hits,
    ) {
        tracing::warn!("failed to log dictation: {e:#}");
    }

    emit_status(&app, "injecting", None);
    let t_inject_start = Instant::now();
    // Fast path: when Bulbul's own webview is the target, skip the
    // OS Cmd+V / Ctrl+V round-trip and push the text straight into the
    // React tree via Tauri IPC. Bypassing OS paste keeps the user's
    // clipboard clean and dodges Mac's fragile self-paste where
    // CGEvent Cmd+V posted to Bulbul's own WKWebView often silently
    // no-ops.
    //
    // Two Bulbul destinations exist:
    //   - "scratchpad" window: standalone editor (tray → Open
    //     scratchpad). Fires `scratchpad-append`; its listener always
    //     consumes.
    //   - "main" window's inline ScratchpadView (dashboard sidebar →
    //     Scratchpad). Fires `bulbul-focused-insert`; the inline
    //     listener only consumes when its own textarea has document
    //     focus, so dictating from Home/Insights is a silent no-op.
    //
    // Routing:
    //   1. Standalone is focused (or Mac fallback: Bulbul foreground +
    //      standalone visible + main NOT focused) → standalone.
    //   2. Bulbul foreground + main visible → main.
    //   3. Otherwise → OS-level paste (external app is the target).
    let scratchpad_win = app.get_webview_window("scratchpad");
    let main_win = app.get_webview_window("main");
    let scratchpad_focused = scratchpad_win
        .as_ref()
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    let scratchpad_visible = scratchpad_win
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let main_focused = main_win
        .as_ref()
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    let main_visible = main_win
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let bulbul_foreground = meta
        .foreground_app
        .as_deref()
        .map(|b| b.to_ascii_lowercase().contains("bulbul"))
        .unwrap_or(false);
    let route_to_standalone = scratchpad_focused
        || (bulbul_foreground && scratchpad_visible && !main_focused);
    let route_to_main = !route_to_standalone && bulbul_foreground && main_visible;
    tracing::debug!(
        "inject routing: standalone={} main={} (sp_focused={} sp_visible={} main_focused={} main_visible={} bulbul_fg={} fg={:?})",
        route_to_standalone,
        route_to_main,
        scratchpad_focused,
        scratchpad_visible,
        main_focused,
        main_visible,
        bulbul_foreground,
        meta.foreground_app
    );
    // Text that goes to one of Bulbul's own windows never passes through
    // inject_text, so the copy is made here.
    if cfg.copy_result_to_clipboard && (route_to_standalone || route_to_main) {
        if let Err(e) = inject::copy_text(&final_text) {
            tracing::warn!("couldn't copy the result to the clipboard: {e:#}");
        }
    }
    if route_to_standalone {
        // Nudge the standalone forward so the user actually sees the
        // text land — otherwise a scratchpad tucked behind another
        // window silently receives the IPC and the user thinks the
        // paste failed.
        if let Some(w) = scratchpad_win.as_ref() {
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
        let _ = app.emit_to("scratchpad", "scratchpad-append", final_text.clone());
    } else if route_to_main {
        let _ = app.emit_to("main", "bulbul-focused-insert", final_text.clone());
    } else if let Err(e) = inject::inject_text(&final_text, cfg.copy_result_to_clipboard) {
        tracing::error!("inject failed: {e:#}");
        emit_status(&app, "error", Some(format!("Inject: {e:#}")));
        // On Linux every inject path writes the clipboard before the
        // keystroke, so a failed auto-type still leaves the transcript
        // one Ctrl+V away — say that instead of a dead-end error. The
        // text is also always in the dashboard (logged above).
        #[cfg(target_os = "linux")]
        notify(
            &app,
            "Dictation copied — press Ctrl+V",
            "Bulbul couldn't auto-type on this desktop; your text is on the clipboard.",
        );
        #[cfg(not(target_os = "linux"))]
        notify(&app, "Bulbul inject failed", &format!("{e:#}"));
        track_dictation_failed(&app, "inject", &meta.mode);
        return;
    }
    let t_inject_ms = t_inject_start.elapsed().as_millis() as u64;

    // Correction memory (V3.1): watch the field we just pasted into for edits
    // the user makes, on a background thread, and store any clean correction.
    // Spawned right after injection so the snapshot sees our fresh paste.
    if cfg.learn_corrections {
        correction::watch_for_correction(
            final_text.clone(),
            meta.foreground_app.clone(),
            db.clone(),
        );
    }

    let t_total_ms = t_pipeline_start.elapsed().as_millis() as u64;
    let word_count = final_text.split_whitespace().count();
    // End-to-end latency the user actually perceives: from hotkey release
    // (= recording stopped, process_pipeline entered) to text on screen.
    // Logged in a single line so it's easy to grep / paste into a sheet
    // when comparing latency across hardware.
    tracing::info!(
        "perf: total={}ms stt={}ms cleanup={}ms local={}ms inject={}ms | audio_dur={}ms audio_bytes={} words={}",
        t_total_ms,
        t_stt_ms,
        t_cleanup_ms,
        t_local_ms,
        t_inject_ms,
        duration_ms,
        audio_bytes,
        word_count
    );

    // Snapshot the meta fields we need for telemetry BEFORE the
    // LogEntry below consumes them. Cheap clones — short strings.
    let telemetry_payload = if cfg.telemetry_enabled {
        let venue_category = cfg.category_for_app(meta.foreground_app.as_deref());
        Some(serde_json::json!({
            "mode": meta.mode.as_str(),
            "language": meta.language.clone(),
            "duration_bucket": telemetry::duration_bucket(duration_ms),
            "word_count_bucket": telemetry::word_count_bucket(word_count),
            "had_dict_hits": !dict_hits.is_empty(),
            "had_snippet_hits": !snip_hits.is_empty(),
            "venue_category": venue_category,
            "stt_ms_bucket": telemetry::duration_bucket(t_stt_ms),
            "cleanup_ms_bucket": telemetry::duration_bucket(t_cleanup_ms),
            // Which speech route this took; a fallback means the audio went to Groq.
            "stt_provider": cfg.stt_provider.as_str(),
            "stt_fell_back": stt_fell_back,
        }))
    } else {
        None
    };

    // Activity-log write moved to BEFORE inject above so silent paste
    // failures don't lose the transcript. Telemetry payload below still
    // fires after inject so we have the inject-success signal in metrics.

    // Keep the voice profile current without the user having to click Refresh.
    maybe_auto_refresh_voice(&app, &cfg, &db);

    if let Some(props) = telemetry_payload {
        telemetry::track("dictation_completed", props);
    }

    emit_status(&app, "done", Some(final_text));
}

/// Fire a telemetry event for a failed dictation. Caller still emits the
/// user-visible error; this only adds an anonymous datapoint.
fn track_dictation_failed(app: &AppHandle, category: &str, mode: &CleanupMode) {
    // Bind the State explicitly so the MutexGuard's borrow outlives the
    // surrounding statement.
    let state = app.state::<AppState>();
    let enabled = state.config.lock().telemetry_enabled;
    if !enabled {
        return;
    }
    telemetry::track(
        "dictation_failed",
        serde_json::json!({
            "error_category": category,
            "mode": mode.as_str(),
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::{default_slot_hotkey, resolve_slot_hotkey, verify_update_package, write_atomically};
    use crate::hotkey::{parsed_to_shortcut, ParsedHotkey};

    fn same(a: &ParsedHotkey, b: &ParsedHotkey) -> bool {
        a.ctrl == b.ctrl && a.shift == b.shift && a.alt == b.alt && a.meta == b.meta && a.key == b.key
    }

    #[test]
    fn valid_custom_hotkey_is_used_over_the_default() {
        let hk = resolve_slot_hotkey(Some("Ctrl+Shift+P"), 3);
        assert!(parsed_to_shortcut(&hk).is_some(), "custom combo should be registrable");
        assert!(hk.ctrl && hk.shift);
        assert!(!same(&hk, &default_slot_hotkey(3)), "should not fall back to the default");
    }

    #[test]
    fn invalid_or_missing_custom_falls_back_to_the_slot_default() {
        let def = default_slot_hotkey(2);
        assert!(same(&resolve_slot_hotkey(None, 2), &def), "unset -> default");
        assert!(same(&resolve_slot_hotkey(Some("   "), 2), &def), "blank -> default");
        assert!(same(&resolve_slot_hotkey(Some("zzzz-not-a-key"), 2), &def), "unknown key -> default");
        assert!(same(&resolve_slot_hotkey(Some("Ctrl+Alt"), 2), &def), "modifier-only -> default");
        assert!(same(&resolve_slot_hotkey(Some("P"), 2), &def), "bare key (no modifier) -> default");
    }

    #[test]
    fn cached_update_requires_a_valid_minisign_signature() {
        assert!(verify_update_package(b"not an installer", "not-base64").is_err());
    }

    #[test]
    fn atomic_update_write_replaces_a_previous_cache_entry() {
        let dir = std::env::temp_dir().join(format!("bulbul-update-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pending-update.bin");

        write_atomically(&path, b"first").unwrap();
        write_atomically(&path, b"second").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
        assert!(!path.with_extension("next").exists());

        std::fs::remove_dir_all(dir).unwrap();
    }
}
