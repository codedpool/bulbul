// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

//! macOS-native hotkey primitives.
//!
//! Polling-based, mirroring the Windows architecture: a dedicated
//! background thread queries live key state via CGEventSourceKeyState
//! every 25ms and runs the same state machine as
//! [`super::windows`] (idle → arming → pressing → idle).
//!
//! The tauri-plugin-global-shortcut crate already handles PRESS
//! detection for regular combos on Mac (it uses Carbon
//! RegisterEventHotKey under the hood); this file only owns the
//! polling-based release detector and the modifier-only chord watcher
//! that the plugin can't represent.
//!
//! Modifier mapping: ParsedHotkey `meta` → Command (⌘),
//! `alt` → Option (⌥), `shift` → ⇧, `ctrl` → ⌃. Both physical L/R
//! modifier keys are OR'd together when checking state.

use core_graphics::event_source::CGEventSourceStateID;
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use super::{pick_chord, ChordKind, HotkeyEvent, ParsedHotkey, FIRE_COOLDOWN_MS};

/// How often the release poller checks live key state.
const RELEASE_POLL_MS: u64 = 25;
/// How long both modifiers of a modifier-only chord must be held before
/// we treat it as a dictation request.
const MODIFIER_CHORD_DEBOUNCE_MS: u64 = 80;
/// Safety net for the release poller. Mirrors the Windows ceiling.
const RELEASE_POLL_TIMEOUT_SECS: u64 = 60;
/// How long to wait before re-attempting a failed mouse-mode event tap.
/// `CGEventTapCreate` is a cheap syscall, so polling this slowly costs
/// nothing and buys recovery without a relaunch (see
/// `spawn_mouse_mode_watcher`).
const MOUSE_TAP_RETRY: Duration = Duration::from_secs(5);

/// Whether the mouse-mode event tap is currently installed. False means
/// Mouse mode is silently inert — the Settings UI reads this (via
/// `super::mouse_mode_tap_ok`) so a missing macOS permission surfaces
/// instead of looking like a broken feature.
static MOUSE_TAP_INSTALLED: AtomicBool = AtomicBool::new(false);

/// True once the mouse-mode event tap has been installed successfully.
pub fn mouse_tap_installed() -> bool {
    MOUSE_TAP_INSTALLED.load(Ordering::SeqCst)
}

// CGEventSourceKeyState isn't bound by core-graphics' Rust crate. Same
// declaration as in inject/macos.rs; duplicated rather than shared since
// cross-module visibility on a private FFI symbol is more friction than
// keeping two five-line blocks in sync. C signature:
//   bool CGEventSourceKeyState(CGEventSourceStateID stateID, CGKeyCode key);
extern "C" {
    fn CGEventSourceKeyState(state_id: CGEventSourceStateID, key: u16) -> bool;
}

// Mac virtual key codes for modifiers. L+R because the physical keyboard
// exposes both separately and the user may be holding either.
const KC_CMD_L: u16 = 55;
const KC_CMD_R: u16 = 54;
const KC_SHIFT_L: u16 = 56;
const KC_SHIFT_R: u16 = 60;
const KC_OPTION_L: u16 = 58;
const KC_OPTION_R: u16 = 61;
const KC_CONTROL_L: u16 = 59;
const KC_CONTROL_R: u16 = 62;

fn is_key_down(keycode: u16) -> bool {
    unsafe { CGEventSourceKeyState(CGEventSourceStateID::CombinedSessionState, keycode) }
}

/// Returns (ctrl, shift, option, command) — the live held-state of each
/// modifier family. L+R variants OR'd together.
fn modifier_state() -> (bool, bool, bool, bool) {
    (
        is_key_down(KC_CONTROL_L) || is_key_down(KC_CONTROL_R),
        is_key_down(KC_SHIFT_L) || is_key_down(KC_SHIFT_R),
        is_key_down(KC_OPTION_L) || is_key_down(KC_OPTION_R),
        is_key_down(KC_CMD_L) || is_key_down(KC_CMD_R),
    )
}

/// True if every required modifier in `need` is currently held.
fn required_mods_held(need: &ParsedHotkey, state: (bool, bool, bool, bool)) -> bool {
    let (ctrl, shift, option, cmd) = state;
    (!need.ctrl || ctrl)
        && (!need.shift || shift)
        && (!need.alt || option)
        && (!need.meta || cmd)
}

/// Map our hotkey key-name string to a Mac virtual key code. Hard-coded
/// for US QWERTY — covers >95% of keyboards. Phase 7 polish can add
/// TIS-based dynamic lookup for Dvorak/AZERTY layouts.
///
/// The arrows / navigation / punctuation entries below mirror the
/// expanded `key_name_to_code` table in `super` — without them, binding
/// a hotkey like `Ctrl+Shift+;` succeeds at the press side (the
/// global-shortcut plugin uses W3C `Code` values) but the release
/// poller can't translate the main key, fires an immediate
/// `DictationReleased`, and dictation ends before any audio is
/// captured.
fn key_name_to_mac_keycode(name: &str) -> Option<u16> {
    Some(match name {
        "A" => 0, "B" => 11, "C" => 8, "D" => 2, "E" => 14, "F" => 3,
        "G" => 5, "H" => 4, "I" => 34, "J" => 38, "K" => 40, "L" => 37,
        "M" => 46, "N" => 45, "O" => 31, "P" => 35, "Q" => 12, "R" => 15,
        "S" => 1, "T" => 17, "U" => 32, "V" => 9, "W" => 13, "X" => 7,
        "Y" => 16, "Z" => 6,
        "0" => 29, "1" => 18, "2" => 19, "3" => 20, "4" => 21,
        "5" => 23, "6" => 22, "7" => 26, "8" => 28, "9" => 25,
        "Space" => 49, "Tab" => 48, "Return" | "Enter" => 36,
        "Backspace" => 51, "Escape" => 53,
        "F1" => 122, "F2" => 120, "F3" => 99, "F4" => 118, "F5" => 96,
        "F6" => 97, "F7" => 98, "F8" => 100, "F9" => 101, "F10" => 109,
        "F11" => 103, "F12" => 111,
        // Arrows (kVK_*Arrow).
        "Up" => 126, "Down" => 125, "Left" => 123, "Right" => 124,
        // Navigation (kVK_*).
        "Home" => 115, "End" => 119, "PageUp" => 116, "PageDown" => 121,
        "Delete" => 117,  // kVK_ForwardDelete — the ⌦ key.
        "Insert" => 114,  // Mac has no Insert; kVK_Help is the closest physical analog.
        // Punctuation (kVK_ANSI_* on a US-ANSI layout).
        ";" => 41,        // Semicolon
        "'" => 39,        // Quote
        "," => 43,        // Comma
        "." => 47,        // Period
        "/" => 44,        // Slash
        "\\" => 42,       // Backslash
        "[" => 33,        // LeftBracket
        "]" => 30,        // RightBracket
        "-" => 27,        // Minus
        "=" => 24,        // Equal
        "`" => 50,        // Grave / backtick
        _ => return None,
    })
}

/// Holds the AtomicBool that keeps the current dictation modifier-chord
/// watcher alive. Swapped on every re_register so only one watcher runs at
/// a time.
fn modifier_chord_alive_slot() -> &'static Mutex<Option<Arc<AtomicBool>>> {
    static SLOT: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

/// Same, for command mode's modifier-chord watcher.
fn command_chord_alive_slot() -> &'static Mutex<Option<Arc<AtomicBool>>> {
    static SLOT: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn polish_chord_alive_slot() -> &'static Mutex<Option<Arc<AtomicBool>>> {
    static SLOT: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

/// The chords' modifier masks, shared so each watcher can tell whether the
/// modifiers held right now mean its chord or another one (Ctrl+Cmd for
/// dictation, Option+Cmd for command mode and Shift+Cmd for polish all
/// include Cmd).
static DICTATION_MASK: AtomicU8 = AtomicU8::new(0);
static COMMAND_MASK: AtomicU8 = AtomicU8::new(0);
static POLISH_MASK: AtomicU8 = AtomicU8::new(0);

/// The live modifier state as a `MOD_*` bitset.
fn held_mask(state: (bool, bool, bool, bool)) -> u8 {
    let (ctrl, shift, option, cmd) = state;
    let mut m = 0u8;
    if ctrl {
        m |= super::MOD_CTRL;
    }
    if shift {
        m |= super::MOD_SHIFT;
    }
    if option {
        m |= super::MOD_ALT;
    }
    if cmd {
        m |= super::MOD_META;
    }
    m
}

/// Tear down anything platform-specific from a previous registration.
/// Called by [`super::re_register`] before installing fresh handlers.
pub fn stop_native_watchers() {
    for slot in [modifier_chord_alive_slot(), command_chord_alive_slot(), polish_chord_alive_slot()] {
        if let Some(prev) = slot.lock().take() {
            prev.store(false, Ordering::Relaxed);
        }
    }
    DICTATION_MASK.store(0, Ordering::Relaxed);
    COMMAND_MASK.store(0, Ordering::Relaxed);
    POLISH_MASK.store(0, Ordering::Relaxed);
}

/// Long-running watcher for the dictation modifier-only chord (e.g. ⌃⌘
/// held). See [`watch_chord`].
pub fn spawn_modifier_chord_watcher(tx: Sender<HotkeyEvent>, hotkey: ParsedHotkey) {
    DICTATION_MASK.store(hotkey.modifier_mask(), Ordering::Relaxed);
    watch_chord(tx, hotkey, ChordKind::Dictation, modifier_chord_alive_slot());
}

/// Long-running watcher for command mode's modifier-only chord (⌥⌘ by
/// default). See [`watch_chord`].
pub fn spawn_command_chord_watcher(tx: Sender<HotkeyEvent>, hotkey: ParsedHotkey) {
    COMMAND_MASK.store(hotkey.modifier_mask(), Ordering::Relaxed);
    watch_chord(tx, hotkey, ChordKind::Command, command_chord_alive_slot());
}

/// Long-running watcher for polish dictation's modifier-only chord (⇧⌘ by
/// default). See [`watch_chord`].
pub fn spawn_polish_chord_watcher(tx: Sender<HotkeyEvent>, hotkey: ParsedHotkey) {
    POLISH_MASK.store(hotkey.modifier_mask(), Ordering::Relaxed);
    watch_chord(tx, hotkey, ChordKind::Polish, polish_chord_alive_slot());
}

/// Polls modifier state every 25ms. Fires the chord's Pressed event once all
/// its modifiers have been held for MODIFIER_CHORD_DEBOUNCE_MS (and the held
/// set isn't ambiguous with the other chord, see `pick_chord`), and its
/// Released event the instant any required modifier is released. Stops when
/// the AtomicBool stored in `slot` flips to false (next re_register swaps it).
fn watch_chord(
    tx: Sender<HotkeyEvent>,
    hotkey: ParsedHotkey,
    kind: ChordKind,
    slot: &'static Mutex<Option<Arc<AtomicBool>>>,
) {
    let alive = Arc::new(AtomicBool::new(true));
    *slot.lock() = Some(alive.clone());
    let (pressed, released) = match kind {
        ChordKind::Dictation => (HotkeyEvent::DictationPressed, HotkeyEvent::DictationReleased),
        ChordKind::Command => (HotkeyEvent::CommandPressed, HotkeyEvent::CommandReleased),
        ChordKind::Polish => (HotkeyEvent::PolishDictationPressed, HotkeyEvent::PolishDictationReleased),
    };

    thread::spawn(move || {
        enum State {
            Idle,
            Arming(Instant),
            Pressing,
        }
        let mut state = State::Idle;
        let mut last_fire: Option<Instant> = None;
        tracing::info!("Mac modifier-chord watcher started for {:?} ({:?})", hotkey, kind);

        while alive.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(RELEASE_POLL_MS));
            let mods = modifier_state();
            let all_held = required_mods_held(&hotkey, mods);
            // Once pressing, only this chord's own modifiers matter. Before
            // that, the held set must also mean THIS chord and not the other.
            let held = match state {
                State::Pressing => all_held,
                _ => {
                    all_held
                        && pick_chord(
                            held_mask(mods),
                            DICTATION_MASK.load(Ordering::Relaxed),
                            COMMAND_MASK.load(Ordering::Relaxed),
                            POLISH_MASK.load(Ordering::Relaxed),
                        ) == Some(kind)
                }
            };
            match state {
                State::Idle => {
                    if held {
                        let cooled = last_fire
                            .map_or(true, |t| t.elapsed().as_millis() >= FIRE_COOLDOWN_MS);
                        if cooled {
                            state = State::Arming(Instant::now());
                        }
                    }
                }
                State::Arming(start) => {
                    if !held {
                        state = State::Idle;
                    } else if start.elapsed().as_millis()
                        >= MODIFIER_CHORD_DEBOUNCE_MS as u128
                    {
                        tracing::debug!("Mac modifier-chord {:?} pressed: {:?}", kind, hotkey);
                        let _ = tx.send(pressed.clone());
                        last_fire = Some(Instant::now());
                        state = State::Pressing;
                    }
                }
                State::Pressing => {
                    if !held {
                        let _ = tx.send(released.clone());
                        state = State::Idle;
                    }
                }
            }
        }
        // Stopped mid-press → make sure release fires so the orchestrator
        // doesn't get stuck holding a recording open.
        if matches!(state, State::Pressing) {
            let _ = tx.send(released.clone());
        }
        tracing::info!("Mac modifier-chord watcher exited for {:?} ({:?})", hotkey, kind);
    });
}

/// Hold-to-talk release detector for regular combos (e.g. ⌃⇧Space).
/// tauri-plugin-global-shortcut signals key-down via Carbon's
/// RegisterEventHotKey; we poll live key state to detect when the user
/// lets go. Fires `release_evt` once and exits.
pub fn spawn_release_poller(
    tx: Sender<HotkeyEvent>,
    hotkey: ParsedHotkey,
    release_evt: HotkeyEvent,
) {
    let Some(main_kc) = hotkey.key.as_deref().and_then(key_name_to_mac_keycode) else {
        tracing::warn!(
            "Mac release poller: no main key for hotkey {:?}; firing immediate release",
            hotkey
        );
        let _ = tx.send(release_evt);
        return;
    };

    thread::spawn(move || {
        // Safety net: never let this thread outlive 60s. If we somehow
        // miss the release edge, the orchestrator still gets a release.
        let started = Instant::now();
        loop {
            thread::sleep(Duration::from_millis(RELEASE_POLL_MS));
            if started.elapsed() > Duration::from_secs(RELEASE_POLL_TIMEOUT_SECS) {
                tracing::warn!("Mac release poller timed out — forcing release");
                let _ = tx.send(release_evt.clone());
                return;
            }
            let main_down = is_key_down(main_kc);
            let state = modifier_state();
            if !main_down || !required_mods_held(&hotkey, state) {
                let _ = tx.send(release_evt.clone());
                return;
            }
        }
    });
}

/// macOS button numbers as read from a CGEvent's MouseEventButtonNumber
/// field: 0=left, 1=right, 2=center (middle), 3/4=the two "other" (side)
/// buttons — matching how AppKit/Quartz number extra mouse buttons
/// generally, verified against the core-graphics crate's own source
/// (servo/core-foundation-rs) this session rather than assumed.
fn mac_button_for_number(n: i64) -> Option<super::MouseButton> {
    match n {
        2 => Some(super::MouseButton::Middle),
        3 => Some(super::MouseButton::Back),
        4 => Some(super::MouseButton::Forward),
        _ => None,
    }
}

/// "Mouse mode" — a CGEventTap watching OtherMouseDown (middle + side
/// button presses), genuinely suppressing the configured button the same
/// way Windows' WH_MOUSE_LL hook does: returning CallbackResult::Drop
/// removes the event from the stream entirely, so nothing downstream
/// (the focused app, the OS) ever sees it. Toggles dictation via
/// hotkey::route_mouse_click on each down edge that matches the
/// currently-configured button (hotkey::should_handle_mouse_click reads
/// that live, so changing the button in Settings takes effect without
/// re-installing the tap).
///
/// Spawned once at boot on its own thread with its own run loop — the
/// tap's callback only runs while that thread's run loop is actually
/// pumping (CFRunLoop::run_current(), which blocks for the thread's
/// lifetime). Independent from the modifier-chord watcher above; mouse
/// mode has no per-hotkey state to re-parse on settings changes.
///
/// Known gap, accepted for this pass: if the OS ever force-disables the
/// tap under load (rare — happens if a callback runs too long; ours just
/// checks a couple of atomics and returns), there's no watchdog to
/// re-enable it, unlike the Windows keyboard hook's 5s re-assert timer.
///
/// **Retries rather than giving up.** `CGEventTapCreate` returns null
/// when the process isn't permitted to tap events, which is the one
/// macOS permission Mouse mode needs and nothing else in the app does
/// (the keyboard paths poll `CGEventSourceKeyState` and the overlay
/// polls `CGEventGetLocation`; neither is permission-gated). Retrying
/// the tap itself — rather than polling `AXIsProcessTrusted`, which
/// macOS caches at launch and can report false for a process's whole
/// lifetime even after the user grants the permission — tests the real
/// capability, so Mouse mode starts working as soon as the grant lands
/// without needing a relaunch.
pub fn spawn_mouse_mode_watcher(tx: Sender<HotkeyEvent>) {
    thread::spawn(move || {
        use core_foundation::runloop::CFRunLoop;
        use core_graphics::event::{
            CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType,
            CallbackResult, EventField,
        };

        let mut reported = false;
        loop {
            let tx = tx.clone();
            let result = CGEventTap::with_enabled(
                CGEventTapLocation::Session,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::Default,
                vec![CGEventType::OtherMouseDown],
                move |_proxy, _event_type, event| {
                    let n = event.get_integer_value_field(EventField::MOUSE_EVENT_BUTTON_NUMBER);
                    if let Some(btn) = mac_button_for_number(n) {
                        if super::should_handle_mouse_click(btn) {
                            super::route_mouse_click(btn, &tx);
                            return CallbackResult::Drop;
                        }
                    }
                    CallbackResult::Keep
                },
                || {
                    tracing::info!("Mac mouse-mode CGEventTap installed");
                    MOUSE_TAP_INSTALLED.store(true, Ordering::SeqCst);
                    // Blocks for this thread's lifetime while the tap is live.
                    CFRunLoop::run_current();
                },
            );
            // The tap is torn down when `with_enabled` returns either way, so
            // whichever branch we're in, Mouse mode is inert until we succeed
            // on a later pass.
            MOUSE_TAP_INSTALLED.store(false, Ordering::SeqCst);
            if result.is_err() && !reported {
                reported = true;
                tracing::error!(
                    "Mac mouse-mode: CGEventTap install failed — macOS is refusing to let Bulbul \
                     tap mouse events. Grant Bulbul permission under System Settings > Privacy & \
                     Security (Accessibility, and Input Monitoring if listed), then it will pick \
                     itself up within a few seconds; no relaunch needed. Every other feature is \
                     unaffected — this permission is only used by Mouse mode. Retrying quietly."
                );
            }
            thread::sleep(MOUSE_TAP_RETRY);
        }
    });
}
