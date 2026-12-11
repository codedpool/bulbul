// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

//! Global low-level keyboard hook for modifier-only chord dictation.
//!
//! Why this exists: Windows decides "open Start menu?" by checking whether
//! the Win key was used in combination with another key while held. Other
//! modifier keys (Ctrl, Alt, Shift) do not count, and synthetic events
//! injected via `SendInput` are tagged `LLKHF_INJECTED` and filtered out
//! of that check by the shell. So Ctrl+Win used as a hold-to-talk hotkey
//! invariably leaks: hold both, release Ctrl first, release Win, and
//! Start menu pops — pasting the dictated text into the search field.
//!
//! `WH_KEYBOARD_LL` lets us intercept keystrokes upstream of Windows's
//! shell. While a Bulbul chord is "engaged," we drop the chord-modifier
//! events (`LRESULT(1)`) so the shell never sees them. Windows literally
//! has no record of the Win press in a form that could trigger tap
//! detection. After the user lifts the chord, we sync Windows's key
//! state via a synthetic injected `KEYUP` — the shell ignores injected
//! events for tap detection (verified experimentally with `VK_F24`),
//! so this doesn't reopen the leak.
//!
//! The hook lives on a dedicated thread with a Windows message pump
//! because `SetWindowsHookExW(WH_KEYBOARD_LL, …)` requires one. The
//! callback writes to atomics + an `mpsc::Sender` that the dictation
//! orchestrator already drains; no new IPC machinery needed.

use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::Sender;
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

use windows::Win32::Foundation::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    GetCurrentProcess, ProcessPowerThrottling, SetProcessInformation,
    PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_STATE,
};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::PCWSTR;

use tauri::{AppHandle, Emitter};

use crate::hotkey::{pick_chord, ChordKind, HotkeyEvent, ParsedHotkey};

// ─── Modifier bitmask ─────────────────────────────────────────────────

pub use crate::hotkey::{MOD_ALT, MOD_CTRL, MOD_META, MOD_SHIFT};

/// Build a chord mask from a ParsedHotkey. Returns 0 if it isn't a
/// modifier-only chord (i.e. it has a non-modifier key, so RegisterHotKey
/// can handle it without our help).
pub fn chord_mask_for(h: &ParsedHotkey) -> u8 {
    if h.key.is_some() {
        return 0;
    }
    h.modifier_mask()
}

// ─── Shared state with the hook callback ──────────────────────────────

/// Currently-held modifier set as seen by the hook (physical state, with
/// our own injected events filtered out). Updated on every keystroke.
static HELD_MODS: AtomicU8 = AtomicU8::new(0);

/// The dictation chord mask we're watching for. 0 = no chord configured
/// (with `COMMAND_MASK` also 0 the hook is dormant: it still observes
/// keystrokes to keep `HELD_MODS` fresh but never suppresses or fires
/// events). Updated by `set_chord_mask`.
static CHORD_MASK: AtomicU8 = AtomicU8::new(0);

/// Command mode's chord mask (Alt+Win by default). Same rules as
/// `CHORD_MASK`. Updated by `set_command_mask`.
static COMMAND_MASK: AtomicU8 = AtomicU8::new(0);

/// Polish dictation's chord mask (Shift+Win by default). Same rules as
/// `CHORD_MASK`. Updated by `set_polish_mask`.
static POLISH_MASK: AtomicU8 = AtomicU8::new(0);

/// Which chord is engaged right now (fully held): `ENGAGED_NONE`,
/// `ENGAGED_DICTATION`, `ENGAGED_COMMAND` or `ENGAGED_POLISH`. Only one can be at a time.
/// Drives the Pressed / Released events to the orchestrator.
static ENGAGED: AtomicU8 = AtomicU8::new(ENGAGED_NONE);
const ENGAGED_NONE: u8 = 0;
const ENGAGED_DICTATION: u8 = 1;
const ENGAGED_COMMAND: u8 = 2;
const ENGAGED_POLISH: u8 = 3;

fn engaged_value(kind: ChordKind) -> u8 {
    match kind {
        ChordKind::Dictation => ENGAGED_DICTATION,
        ChordKind::Command => ENGAGED_COMMAND,
        ChordKind::Polish => ENGAGED_POLISH,
    }
}

fn pressed_event(kind: ChordKind) -> HotkeyEvent {
    match kind {
        ChordKind::Dictation => HotkeyEvent::DictationPressed,
        ChordKind::Command => HotkeyEvent::CommandPressed,
        ChordKind::Polish => HotkeyEvent::PolishDictationPressed,
    }
}

fn released_event(kind: ChordKind) -> HotkeyEvent {
    match kind {
        ChordKind::Dictation => HotkeyEvent::DictationReleased,
        ChordKind::Command => HotkeyEvent::CommandReleased,
        ChordKind::Polish => HotkeyEvent::PolishDictationReleased,
    }
}

/// One-shot OnceLock holding the mpsc sender from the orchestrator. The
/// callback fires events through this; it's wrapped in Mutex<Option<>>
/// so the sender can be swapped (e.g. across hot-reload during dev).
fn event_tx_slot() -> &'static Mutex<Option<Sender<HotkeyEvent>>> {
    static SLOT: OnceLock<Mutex<Option<Sender<HotkeyEvent>>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn send_event(evt: HotkeyEvent) {
    if let Some(tx) = event_tx_slot().lock().as_ref() {
        // Routed through the shared "Tap to talk" translation, since this
        // is how the default modifier-only chord (Ctrl+Win) reaches the
        // orchestrator — see hotkey::route_physical_event for why this is
        // a global rather than something threaded through here.
        crate::hotkey::route_physical_event(evt, tx);
    }
}

/// Has the keyboard hook thread already been spawned? Atomic so the installer
/// can be called multiple times (e.g. on settings reload) without spawning a
/// second thread. The thread itself owns installing AND re-installing the hook
/// (retry + watchdog), so a failed SetWindowsHookExW no longer leaves the app
/// permanently hotkey-dead for the session.
static HOOK_THREAD_SPAWNED: AtomicBool = AtomicBool::new(false);

/// App handle for surfacing hotkey-health to the dashboard. Set once at startup
/// (`set_app_handle`); the watchdog emits a `hotkey-status` event through it when
/// the hook can't be (re)installed while a modifier-only chord is bound.
static HOOK_APP: OnceLock<AppHandle> = OnceLock::new();

// ─── Public API ───────────────────────────────────────────────────────

/// Install the global LL keyboard hook on a dedicated thread, idempotent.
/// Subsequent calls just refresh the event sender. Call once at app
/// startup; the orchestrator can later swap the sender if needed.
pub fn install(tx: Sender<HotkeyEvent>) {
    *event_tx_slot().lock() = Some(tx);
    if HOOK_THREAD_SPAWNED.swap(true, Ordering::AcqRel) {
        return;
    }
    thread::Builder::new()
        .name("bulbul-kbd-hook".into())
        .spawn(|| unsafe { hook_thread_main() })
        .expect("spawn keyboard hook thread");
}

/// Give the hook thread a handle so it can surface hotkey-health to the UI.
/// Call once at startup (from the Tauri setup hook).
pub fn set_app_handle(app: AppHandle) {
    let _ = HOOK_APP.set(app);
}

/// Set (or clear, with 0) the chord-modifier mask the hook should
/// watch for. Safe to call from any thread; takes effect on the next
/// keystroke. If a chord was engaged under the previous mask, the
/// orchestrator is notified of the release before the new mask kicks in.
pub fn set_chord_mask(mask: u8) {
    set_mask(&CHORD_MASK, ChordKind::Dictation, mask);
}

/// Same as [`set_chord_mask`], for command mode's chord.
pub fn set_command_mask(mask: u8) {
    set_mask(&COMMAND_MASK, ChordKind::Command, mask);
}

/// Same as [`set_chord_mask`], for polish dictation's chord.
pub fn set_polish_mask(mask: u8) {
    set_mask(&POLISH_MASK, ChordKind::Polish, mask);
}

fn set_mask(slot: &AtomicU8, kind: ChordKind, mask: u8) {
    let prev = slot.swap(mask, Ordering::AcqRel);
    if prev == mask {
        return;
    }
    tracing::info!("keyboard_hook: {:?} chord mask set to 0b{:04b}", kind, mask);
    // If we were mid-chord and the user is changing the binding, force a
    // synthetic release so the orchestrator doesn't get stuck holding a
    // recording open under the old chord.
    if ENGAGED
        .compare_exchange(engaged_value(kind), ENGAGED_NONE, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        send_event(released_event(kind));
    }
}

// ─── Hook thread ──────────────────────────────────────────────────────

unsafe fn hook_thread_main() {
    // Keep this process out of Windows 11 power throttling (EcoQoS). A throttled
    // process can have its threads suspended long enough that the hook callback
    // overruns LowLevelHooksTimeout (~300ms), at which point Windows SILENTLY
    // removes the hook — the single biggest cause of "the hotkey worked, then
    // suddenly stopped".
    disable_process_power_throttling();

    // Seed HELD_MODS from the OS's actual key state so we don't start
    // with a lie. If the user is holding a modifier at the instant our
    // hook comes up (autostart-at-login, lock-screen unlock with a key
    // still pressed, etc.), starting at 0 means our observed state
    // diverges from reality immediately and stays divergent until the
    // user happens to release that modifier — which can take hours.
    let seed = current_real_modifier_state();
    HELD_MODS.store(seed, Ordering::Release);
    tracing::info!("keyboard_hook: initial HELD_MODS seeded to 0b{:04b}", seed);

    let h_mod = match GetModuleHandleW(PCWSTR::null()) {
        Ok(h) => HINSTANCE(h.0),
        Err(e) => {
            tracing::error!("keyboard_hook: GetModuleHandleW failed: {e:?}");
            return;
        }
    };

    // Install the hook. If it fails (blocked by security software, a transient
    // error, …) we do NOT bail — the watchdog timer below retries every few
    // seconds. This kills the old bug where one failed SetWindowsHookExW left
    // the app hotkey-dead for the whole session with no recovery.
    let mut hook = install_hook(h_mod);
    match hook {
        Some(h) => tracing::info!("keyboard_hook: WH_KEYBOARD_LL installed (HHOOK={:?})", h.0),
        None => {
            tracing::error!("keyboard_hook: initial SetWindowsHookExW failed — retrying on watchdog")
        }
    }

    // Watchdog. Windows removes LL hooks on timeout / session switch (Win+L) /
    // sleep-resume with NO notification, and there's no API to query "is my
    // hook still alive?". So we periodically re-assert it: unhook the old handle
    // (harmless if already gone) and install a fresh one — which also puts us
    // back at the front of the hook chain. This is what makes the hotkey
    // self-heal instead of staying dead until an app restart. `SetTimer` with a
    // null HWND posts WM_TIMER to this thread's own message queue.
    const WATCHDOG_MS: u32 = 5_000;
    let timer_id = SetTimer(HWND::default(), 0, WATCHDOG_MS, None);

    // Hook-health tracking for the UI (see emit_hotkey_health). `fails` counts
    // consecutive (re)install failures; the alarm only fires once it's clearly
    // persistent AND a modifier-only chord is bound (a key-based hotkey doesn't
    // rely on this hook).
    let mut fails: u32 = if hook.is_some() { 0 } else { 1 };
    let mut alarm_reported = false;

    let mut msg = MSG::default();
    while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
        if msg.message == WM_TIMER && msg.wParam.0 == timer_id {
            // Never churn the hook mid-chord: a re-install has a microscopic
            // window where the releasing KEYUP could be missed and leave a
            // recording stuck open. Wait for the next tick.
            if ENGAGED.load(Ordering::Acquire) == ENGAGED_NONE {
                let had_hook = hook.is_some();
                if let Some(h) = hook.take() {
                    let _ = UnhookWindowsHookEx(h);
                }
                hook = install_hook(h_mod);
                // Only log real transitions so we don't spam the log every 5s.
                match (had_hook, hook.is_some()) {
                    (false, true) => tracing::info!("keyboard_hook: re-installed after a drop"),
                    (true, false) => {
                        tracing::warn!("keyboard_hook: re-install FAILED — hotkey may be down")
                    }
                    _ => {}
                }
                // Surface persistent install failure to the UI. Only alarm when a
                // chord hotkey is actually bound — a key-based hotkey doesn't use
                // this hook, so a dead hook is irrelevant to it.
                fails = if hook.is_some() { 0 } else { fails.saturating_add(1) };
                let chord_bound = CHORD_MASK.load(Ordering::Acquire) != 0
                    || COMMAND_MASK.load(Ordering::Acquire) != 0
                    || POLISH_MASK.load(Ordering::Acquire) != 0;
                let alarm = fails >= 2 && chord_bound;
                if alarm != alarm_reported {
                    alarm_reported = alarm;
                    emit_hotkey_health(!alarm);
                }
            }
            continue;
        }
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    if let Some(h) = hook {
        let _ = UnhookWindowsHookEx(h);
    }
    let _ = KillTimer(HWND::default(), timer_id);
    tracing::info!("keyboard_hook: message loop exited");
}

/// Surface hotkey-health to the dashboard. `ok=false` = the hook can't install
/// while a chord hotkey is bound, so the user's dictation hotkey is dead and the
/// banner offers a key-based fallback. Emitted only on transitions.
fn emit_hotkey_health(ok: bool) {
    if ok {
        tracing::info!("keyboard_hook: hotkey health recovered");
    } else {
        tracing::warn!("keyboard_hook: hotkey DOWN — surfacing to UI");
    }
    if let Some(app) = HOOK_APP.get() {
        let _ = app.emit(
            "hotkey-status",
            serde_json::json!({
                "ok": ok,
                "detail": "Bulbul couldn't install the Windows keyboard hook your dictation hotkey relies on — it may be blocked by security software or a keyboard utility.",
            }),
        );
    }
}

/// (Re)install the LL keyboard hook. `None` = the call failed (AV/EDR block,
/// transient error); the caller retries on the watchdog timer.
unsafe fn install_hook(h_mod: HINSTANCE) -> Option<HHOOK> {
    SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook_proc), h_mod, 0).ok()
}

/// Opt this process out of Windows 11 power throttling (EcoQoS) so the hook
/// thread is never suspended past LowLevelHooksTimeout. Best-effort: pre-1809
/// Windows lacks the API, in which case this just warns.
unsafe fn disable_process_power_throttling() {
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0, // bit clear in the mask = throttling DISABLED (full speed)
    };
    match SetProcessInformation(
        GetCurrentProcess(),
        ProcessPowerThrottling,
        &state as *const PROCESS_POWER_THROTTLING_STATE as *const core::ffi::c_void,
        std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
    ) {
        Ok(()) => tracing::info!("keyboard_hook: EcoQoS power throttling disabled"),
        Err(e) => tracing::warn!("keyboard_hook: couldn't disable power throttling: {e:?}"),
    }
}

// ─── Callback ─────────────────────────────────────────────────────────

unsafe extern "system" fn keyboard_hook_proc(
    code: i32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // Per MSDN: if `code < 0`, just forward — we MUST NOT process.
    if code != HC_ACTION as i32 {
        return CallNextHookEx(None, code, wparam, lparam);
    }
    let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
    let msg = wparam.0 as u32;
    let is_keydown = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    let is_keyup = msg == WM_KEYUP || msg == WM_SYSKEYUP;
    // Skip our own synthetic events. We tag them via SendInput, and the
    // shell tags them with LLKHF_INJECTED. Reprocessing them here would
    // mean Win-UP we just injected to sync state gets suppressed again
    // and we never reach equilibrium.
    let injected = (kb.flags.0 & LLKHF_INJECTED.0) != 0;
    if injected {
        return CallNextHookEx(None, code, wparam, lparam);
    }

    // Update HELD_MODS for modifier keys. Track L+R variants so we
    // don't lose a held state when only the other side is released.
    let vk = kb.vkCode;
    let mod_bit: u8 = match vk {
        v if v == VK_LCONTROL.0 as u32 || v == VK_RCONTROL.0 as u32 => MOD_CTRL,
        v if v == VK_LSHIFT.0 as u32 || v == VK_RSHIFT.0 as u32 => MOD_SHIFT,
        v if v == VK_LMENU.0 as u32 || v == VK_RMENU.0 as u32 => MOD_ALT,
        v if v == VK_LWIN.0 as u32 || v == VK_RWIN.0 as u32 => MOD_META,
        _ => 0,
    };

    let dict_mask = CHORD_MASK.load(Ordering::Acquire);
    let cmd_mask = COMMAND_MASK.load(Ordering::Acquire);
    let pol_mask = POLISH_MASK.load(Ordering::Acquire);

    // Snapshot state BEFORE updating, so we can detect transitions
    // (engaged ↔ released) by comparing old vs new modifier sets.
    let prev_held = HELD_MODS.load(Ordering::Acquire);
    let new_held = if mod_bit != 0 && is_keydown {
        prev_held | mod_bit
    } else if mod_bit != 0 && is_keyup {
        prev_held & !mod_bit
    } else {
        prev_held
    };
    if new_held != prev_held {
        HELD_MODS.store(new_held, Ordering::Release);
    }

    // With no chord configured the hook is purely an observer. Fall
    // through to the OS so other apps keep working normally.
    if dict_mask == 0 && cmd_mask == 0 && pol_mask == 0 {
        return CallNextHookEx(None, code, wparam, lparam);
    }

    // At most one chord is engaged at a time. `kind` is the engaged one,
    // or, when none is, the one these modifiers newly satisfy (see
    // `pick_chord` for what happens when both chords could match).
    let engaged = ENGAGED.load(Ordering::Acquire);
    let was_engaged = engaged != ENGAGED_NONE;
    let kind = match engaged {
        ENGAGED_DICTATION => Some(ChordKind::Dictation),
        ENGAGED_COMMAND => Some(ChordKind::Command),
        ENGAGED_POLISH => Some(ChordKind::Polish),
        _ => pick_chord(new_held, dict_mask, cmd_mask, pol_mask),
    };
    let Some(kind) = kind else {
        return CallNextHookEx(None, code, wparam, lparam);
    };
    let mask = match kind {
        ChordKind::Dictation => dict_mask,
        ChordKind::Command => cmd_mask,
        ChordKind::Polish => pol_mask,
    };
    let now_engaged = (new_held & mask) == mask && mask != 0;
    let is_chord_mod = (mod_bit & mask) != 0;

    // Engage transition: this event completed the chord. Suppress it so
    // the OS never sees the final modifier press going down — most
    // importantly the Win press, which is what arms Start-menu tap
    // detection on release.
    //
    // Before engaging we cross-check against the OS's actual key state
    // (`GetAsyncKeyState`). HELD_MODS only reflects events the hook has
    // observed; any missed event (session lock swallowing a Win-UP,
    // autostart racing the user's modifier release, another process
    // injecting then dropping a modifier event) leaves us with a
    // permanently-set bit that turns the very next chord-modifier press
    // into a false engagement. Witnessed in the wild: after a Win+L
    // lock, the next solo Ctrl press would start dictation and break
    // Ctrl+A / Ctrl+V system-wide. If reality says the chord modifiers
    // aren't all really held, resync HELD_MODS to match and skip the
    // engagement.
    //
    // GetAsyncKeyState turned out to have its own, separate wrinkle, and
    // a retry loop (tried 2026-09-13) didn't fix it: on an ordinary FAST
    // two-key press — exactly what "Tap to talk" asks for, since the
    // whole point is not holding — GetAsyncKeyState can still read the
    // first-pressed key as already-released by the time this check runs,
    // even after several retries a few ms apart. Device-tested: this was
    // averting on nearly every tap, in both directions (start AND stop,
    // since Tap to talk's "stop" is just another full press-cycle
    // through this same gate) — the chord only ever engaged on a
    // second, deliberately-slower attempt.
    //
    // The cross-check's actual job — refusing to trust a HELD_MODS bit
    // that's been silently stuck true since some earlier missed event —
    // matters because a false HOLD-to-talk engagement is costly (it
    // starts recording and won't stop until a modifier comes up,
    // potentially breaking Ctrl+A/Ctrl+V for a while). A false TAP
    // engagement is cheap: worst case it starts a listen the user
    // immediately taps again to cancel, or it comes back too-short and
    // gets discarded. So the check only runs for hold-to-talk, where
    // that cost actually applies; "Tap to talk" trusts HELD_MODS
    // immediately, trading the rare stale-bit risk for actually working
    // on a real tap.
    if !was_engaged && now_engaged {
        if !crate::hotkey::tap_to_talk_enabled() {
            let real = current_real_modifier_state();
            if (real & mask) != mask {
                tracing::warn!(
                    "keyboard_hook: false engagement averted — HELD_MODS=0b{:04b} but real=0b{:04b}, mask=0b{:04b}. Resyncing.",
                    new_held,
                    real,
                    mask
                );
                HELD_MODS.store(real, Ordering::Release);
                return CallNextHookEx(None, code, wparam, lparam);
            }
        }
        ENGAGED.store(engaged_value(kind), Ordering::Release);
        tracing::debug!("keyboard_hook: {:?} chord engaged → sending its Pressed event", kind);
        send_event(pressed_event(kind));
        if is_chord_mod {
            return LRESULT(1);
        }
    }

    // Release transition: this event broke the chord. Suppress it
    // (it's a chord-modifier KEYUP), notify the orchestrator, and
    // schedule a state sync to release the Win key cleanly in Windows's
    // own view of the world.
    if was_engaged && !now_engaged {
        ENGAGED.store(ENGAGED_NONE, Ordering::Release);
        send_event(released_event(kind));
        if is_chord_mod {
            sync_chord_modifier_state_async(mask);
            return LRESULT(1);
        }
    }

    // Engaged steady-state: keep suppressing any chord-modifier traffic
    // so repeated KEYDOWN auto-repeat or a side-by-side L/R modifier
    // (e.g. user releases LCTRL while still holding RCTRL) doesn't
    // leak through.
    if was_engaged && is_chord_mod {
        return LRESULT(1);
    }

    CallNextHookEx(None, code, wparam, lparam)
}

// ─── Win-key state sync ───────────────────────────────────────────────

/// After we suppress the user's physical Win/Alt KEYUP, Windows's
/// internal key state still thinks the key is held (we never let the
/// release event reach the OS). Inject a synthetic release so the OS
/// catches up. The synthetic event carries `LLKHF_INJECTED`, which the
/// shell filters out of its Start-menu tap-detection — so the sync
/// doesn't reopen the very leak we just closed.
///
/// We only do this for Win (and Alt, for the parallel browser-menubar
/// problem). Ctrl/Shift releases are harmless in isolation, so we skip
/// them to keep the synthetic event burst minimal.
fn sync_chord_modifier_state_async(mask: u8) {
    // Off-thread because SendInput can re-entrantly trigger our own
    // hook even with LLKHF_INJECTED — better to keep the callback hot
    // path tiny.
    thread::spawn(move || {
        // Tiny pause so the real keyup we suppressed is fully processed
        // by the input subsystem before our synthetic events land.
        thread::sleep(Duration::from_millis(5));
        let mut events: Vec<INPUT> = Vec::new();
        if (mask & MOD_META) != 0 {
            events.push(key_up_input(VK_LWIN));
            events.push(key_up_input(VK_RWIN));
        }
        if (mask & MOD_ALT) != 0 {
            events.push(key_up_input(VK_MENU));
        }
        // Shift only matters for the polish chord (Shift+Win). Left stuck down
        // in the OS's view it would capitalise everything typed next.
        if (mask & MOD_SHIFT) != 0 {
            events.push(key_up_input(VK_SHIFT));
        }
        if events.is_empty() {
            return;
        }
        let sent = unsafe { SendInput(&events, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != events.len() {
            tracing::warn!(
                "keyboard_hook: state sync SendInput delivered {sent}/{}",
                events.len()
            );
        }
    });
}

/// Read modifier keys' actual physical state from the OS, as a chord-mask
/// bitset. Used to cross-check HELD_MODS at engagement time and to seed
/// it at hook startup. `GetAsyncKeyState`'s high bit (`0x8000`) signals
/// "currently down" and reflects kernel-level state regardless of our
/// suppression activity, which is exactly what we want as a ground
/// truth.
fn current_real_modifier_state() -> u8 {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };
    fn down(vk: i32) -> bool {
        (unsafe { GetAsyncKeyState(vk) } as u16 & 0x8000) != 0
    }
    let mut m = 0u8;
    if down(VK_CONTROL.0 as i32) {
        m |= MOD_CTRL;
    }
    if down(VK_SHIFT.0 as i32) {
        m |= MOD_SHIFT;
    }
    if down(VK_MENU.0 as i32) {
        m |= MOD_ALT;
    }
    if down(VK_LWIN.0 as i32) || down(VK_RWIN.0 as i32) {
        m |= MOD_META;
    }
    m
}

fn key_up_input(vk: VIRTUAL_KEY) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: KEYEVENTF_KEYUP,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}
