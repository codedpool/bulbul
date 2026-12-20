// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

// Self-correction handling, shared by Clean and Polished. When the speaker
// revises themselves mid-utterance the user wants the FINAL value kept and the
// cancelled one dropped ("no no 5pm" -> "5pm"). Raw mode deliberately skips it.
//
// TRIM(v1.2.0): cut from 3 few-shot examples + a long caveat to 1 example + a
// one-line caveat. The retired llama-3.1-8b needed heavy few-shot; qwen and
// gpt-oss follow the rule with far less. Reverts cleanly from git if the
// dictation-battery quality checks regress.
macro_rules! self_correction_rule {
    () => {
        "Self-corrections: when the speaker revises themselves mid-utterance (signalled by \"no no\", \"no wait\", \"wait\", \"actually\", \"I mean\", \"scratch that\", \"make it\"), keep ONLY the value they landed on and drop the cancelled value and the correction word. Example: \"schedule the call for 4 PM no no 5 PM\" -> \"Schedule the call for 5 PM.\" Leave these words alone when they are not a revision — \"we actually shipped it last week\" is not a self-correction."
    };
}

// Bullet-list rule, shared by Clean and Polished. A string-literal macro
// because system_instruction builds a &'static str via concat!.
//
// TRIM(v1.2.0): compressed the (a)(b)(c) criteria and the do-not list into a
// couple of sentences and kept one before/after example. Reverts from git.
macro_rules! bullet_rule {
    () => {
        "Bullet-list rule: convert to a bullet list ONLY when the speaker enumerates 2+ distinct items signalled by an explicit cue — ordinals (\"first... second...\"), a lead-in (\"I need:\", \"the items are\"), or a bare comma/and list. Then the ENTIRE output is the list, one item per line prefixed with \"- \", with no lead-in and no trailing sentence, and enumerator words dropped. Example:\n\
         Spoken: \"first I need milk, second eggs, and third some bread\"\n\
         Output:\n\
         - milk\n\
         - eggs\n\
         - bread\n\n\
         Otherwise keep it as prose — do not bulletise on \"also\" / \"another thing\" or ordinary sentences."
    };
}

// Grammar fixing for Clean mode (the "Fix grammar" setting; off by default).
// Strictly per-language, for ANY language: each stretch is fixed by its own
// language's grammar, and a sentence that switches language keeps every language.
// It must never translate, never complete a half-said sentence and never change
// the meaning. Raw skips it; Polished already rewrites. Mirrored in Cleanup.kt.
macro_rules! grammar_rule {
    () => {
        "Grammar fixing is ON. Besides the rules above, correct plainly wrong grammar (verb tense and agreement, noun and adjective agreement, case, articles, plurals, prepositions, word order), judging each stretch of speech by the grammar of the language it is in, whatever that language is: Spanish is fixed as Spanish, English as English, Hindi or Hinglish as Hindi or Hinglish, and a sentence that switches language keeps every language it used, each fixed on its own terms. Never translate, never change a stretch's language or script, and never change the speaker's own gender forms or politeness level. Fix only what is clearly wrong: keep the speaker's own words, tone and meaning, do not rephrase or swap in synonyms, and do not add, complete or extend anything — a sentence left unfinished stays unfinished. This overrides \"preserve every word\" for grammar errors only. Examples:\n\
         Spoken: \"she don't know where he go yesterday\" -> \"She doesn't know where he went yesterday.\"\n\
         Spoken: \"ayer yo voy al mercado y compro tres manzana\" -> \"Ayer yo fui al mercado y compré tres manzanas.\"\n\
         Spoken: \"kal main market gayi thi aur I buy three apple\" -> \"Kal main market gayi thi aur I bought three apples.\"\n\
         Spoken: \"I was going to tell him but\" -> \"I was going to tell him, but\""
    };
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum CleanupMode {
    #[serde(rename = "raw")]
    Raw,
    #[serde(rename = "clean")]
    Clean,
    #[serde(rename = "polished")]
    Polished,
}

impl Default for CleanupMode {
    fn default() -> Self {
        CleanupMode::Clean
    }
}

impl CleanupMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            CleanupMode::Raw => "raw",
            CleanupMode::Clean => "clean",
            CleanupMode::Polished => "polished",
        }
    }

    /// The mode's instruction, with the grammar rule added when `grammar` is
    /// on. Only Clean takes it: Raw must keep what was said, and Polished
    /// already rewrites for correctness.
    pub fn system_instruction_for(&self, grammar: bool) -> &'static str {
        match (self, grammar) {
            (CleanupMode::Clean, true) => {
                concat!(
                    "Remove filler words (um, uh, like, you know). Fix punctuation and capitalization. Beyond fillers, self-corrections and grammar (rules below), preserve every word and the speaker's meaning. Do not paraphrase.\n\n",
                    self_correction_rule!(),
                    "\n\n",
                    grammar_rule!(),
                    "\n\n",
                    bullet_rule!(),
                )
            }
            _ => self.system_instruction(),
        }
    }

    pub fn system_instruction(&self) -> &'static str {
        match self {
            CleanupMode::Raw => {
                "Fix only obvious transcription errors. Keep every word and every disfluency, including self-corrections — the user has explicitly chosen the raw mode to see what they actually said."
            }
            CleanupMode::Clean => {
                concat!(
                    "Remove filler words (um, uh, like, you know). Fix punctuation and capitalization. Beyond fillers and self-corrections (rule below), preserve every word and the speaker's meaning. Do not paraphrase.\n\n",
                    self_correction_rule!(),
                    "\n\n",
                    bullet_rule!(),
                )
            }
            CleanupMode::Polished => {
                concat!(
                    "Rewrite into clean, natural prose. Remove filler and tighten flow. Keep the speaker's original intent and key facts. Return only the rewritten text.\n\n",
                    self_correction_rule!(),
                    "\n\n",
                    bullet_rule!(),
                )
            }
        }
    }
}

/// User-defined mapping from a foreground executable to a Style category.
/// Overrides Bulbul's built-in `style_category_for_app` defaults, so a user
/// can route e.g. "Cursor.exe" to "work" instead of "other".
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct AppOverride {
    /// Executable name, with or without the .exe suffix. Matched
    /// case-insensitively against the foreground process's image name.
    pub exe: String,
    /// One of "personal" | "work" | "email" | "other".
    pub category: String,
}

/// Which backend turns recorded speech into text. Groq stays the default;
/// the others are opt-in.
///
/// `#[serde(other)]` on `Groq` means a value written by a newer build that
/// this one doesn't know about reads back as Groq instead of failing the
/// whole config load.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SttProvider {
    /// Any server speaking the OpenAI `/audio/transcriptions` API (a local
    /// Ollama, a whisper server, OpenAI itself, ...).
    OpenaiCompatible,
    /// A model downloaded and run on this computer.
    Local,
    /// Last on purpose: serde requires the `other` catch-all to be the final
    /// variant.
    #[default]
    #[serde(other)]
    Groq,
}

/// Which LLM handles the text stages: cleanup, transforms, voice profile.
/// Independent of the transcription provider.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LlmProvider {
    /// Any server speaking the OpenAI `/chat/completions` API (Ollama,
    /// LM Studio, ...).
    OpenaiCompatible,
    /// Last on purpose: serde's `other` catch-all must be the final variant.
    #[default]
    #[serde(other)]
    Groq,
}

/// A speech model the user supplied: where it is and what family it is.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct CustomLocalModel {
    /// Starts with `custom-`; this is what `local_stt_model` holds.
    pub id: String,
    pub name: String,
    /// A `ModelKind` in snake_case (`whisper`, `transducer`, ...). A string so
    /// this file builds on Android, which doesn't have the speech crate.
    pub kind: String,
    pub folder: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub groq_api_key: String,

    #[serde(default)]
    pub mode: CleanupMode,

    #[serde(default = "default_hotkey")]
    pub hotkey: String,

    /// Push-to-talk hotkey that records audio and runs it through the
    /// pipeline with CleanupMode::Polished forced — the user gets a
    /// rewritten-for-clarity output regardless of their global cleanup
    /// mode. Single LLM call (cleanup), same latency as normal dictation.
    /// Alias covers users upgrading from default_transform_hotkey.
    #[serde(
        default = "default_polish_hotkey",
        alias = "default_transform_hotkey",
        alias = "voice_transform_hotkey"
    )]
    pub polish_hotkey: String,

    #[cfg(target_os = "macos")]
    #[serde(default)]
    mac_polish_hotkey_migrated: bool,

    #[serde(default = "default_stt_model")]
    pub stt_model: String,

    /// Which backend transcribes speech. Everything below is only consulted
    /// for the matching provider; Groq users never touch it.
    #[serde(default)]
    pub stt_provider: SttProvider,

    /// `OpenaiCompatible`: base URL up to and including the version segment,
    /// e.g. `http://localhost:11434/v1`. The request goes to
    /// `{url}/audio/transcriptions`.
    #[serde(default)]
    pub stt_endpoint_url: String,

    /// `OpenaiCompatible`: the model name the server expects.
    #[serde(default)]
    pub stt_endpoint_model: String,

    /// `OpenaiCompatible`: bearer token, if the server wants one. Empty for
    /// local servers that don't. Stays on this machine and is only ever sent
    /// to `stt_endpoint_url`.
    #[serde(default)]
    pub stt_endpoint_key: String,

    /// `Local`: catalog id of the selected on-device model. Empty = none
    /// chosen yet.
    #[serde(default)]
    pub local_stt_model: String,

    /// Minutes of quiet before the on-device model is unloaded to free its
    /// memory. 0 keeps it loaded. The next dictation after an unload pays a
    /// few seconds to load it again.
    #[serde(default = "default_local_idle_unload_minutes")]
    pub local_idle_unload_minutes: u32,

    /// Models the user pointed Bulbul at (a folder + a model family). These
    /// are never downloaded or hash-checked by Bulbul.
    #[serde(default)]
    pub local_custom_models: Vec<CustomLocalModel>,

    /// When the selected non-Groq provider fails and a Groq key is set, retry
    /// that one dictation on Groq. This SENDS THE AUDIO TO THE CLOUD, so the
    /// user is always told when it happens and can turn it off. Never applies
    /// to the Groq provider itself.
    #[serde(default = "default_stt_cloud_fallback")]
    pub stt_cloud_fallback: bool,

    /// Command mode: hold the command hotkey, speak an instruction, release.
    /// With text selected the result replaces the selection; with nothing
    /// selected the instruction is carried out at the cursor. Needs an LLM
    /// (the same one that runs cleanup and transforms).
    #[serde(default = "default_command_mode_enabled")]
    pub command_mode_enabled: bool,

    /// The hold-to-talk combo for command mode (a regular key combo, like
    /// the polish hotkey).
    #[serde(default = "default_command_hotkey")]
    pub command_hotkey: String,

    /// Optional mouse button that toggles command mode (the way Mouse mode
    /// toggles dictation): "" = none, otherwise "middle" | "back" | "forward".
    #[serde(default)]
    pub command_mouse_button: String,

    /// Which LLM runs cleanup, transforms and the voice profile.
    #[serde(default)]
    pub llm_provider: LlmProvider,

    /// `OpenaiCompatible`: base URL up to the version segment, e.g.
    /// `http://localhost:1234/v1`. Requests go to `{url}/chat/completions`.
    #[serde(default)]
    pub llm_endpoint_url: String,

    /// `OpenaiCompatible`: the chat model name the server expects.
    #[serde(default)]
    pub llm_endpoint_model: String,

    /// `OpenaiCompatible`: bearer token, if the server wants one. Only ever
    /// sent to `llm_endpoint_url`.
    #[serde(default)]
    pub llm_endpoint_key: String,

    #[serde(default = "default_chat_model")]
    pub chat_model: String,

    /// Optional Cerebras API key. When set (non-empty), the cleanup /
    /// text-conversion stage is routed to Cerebras instead of Groq — the
    /// raw transcript from Whisper is cleaned on Cerebras. Whisper STT
    /// always stays on Groq (Cerebras has no transcription endpoint), so
    /// the Groq key is still required. BYOK, same posture as the Groq key:
    /// stays local, only ever sent to Cerebras. Empty = cleanup on Groq.
    #[serde(default)]
    pub cerebras_api_key: String,

    /// Preferred Cerebras chat model id (e.g. "gpt-oss-120b"). Only used
    /// when `cerebras_api_key` is set. Populated in Settings from Cerebras'
    /// live /models list so we never hard-code ids Cerebras may rename;
    /// empty falls back to groq::DEFAULT_CEREBRAS_MODEL.
    #[serde(default)]
    pub cerebras_model: String,

    #[serde(default = "default_min_seconds")]
    pub min_recording_seconds: f32,

    #[serde(default = "default_privacy_ack")]
    pub privacy_acknowledged: bool,

    /// One-shot migration marker (see `migrate` in this file). True once
    /// the Linux Ctrl+Win → Ctrl+Alt+Space rewrite has run, so a user
    /// who deliberately re-picks Ctrl+Win afterwards keeps it. Harmless
    /// (always false, never read) on Windows/macOS.
    #[serde(default)]
    pub linux_hotkey_migrated: bool,

    /// One-shot marker: true once the old command-mode default (Shift+Alt+C)
    /// has been moved to the current default on Windows/macOS, so a user who
    /// deliberately picks Shift+Alt+C afterwards keeps it.
    #[serde(default)]
    pub command_hotkey_migrated: bool,

    #[serde(default = "default_open_dashboard")]
    pub open_dashboard_on_launch: bool,

    /// Persisted "launch at login" intent — the source of truth the startup
    /// reconcile keeps the OS registration in sync with (see
    /// reconcile_autostart in desktop.rs). `None` = not yet determined
    /// (seeded from the live OS state on the first run of a build that has
    /// this field, so existing users keep their current setting);
    /// `Some(true/false)` = the user's chosen state.
    #[serde(default)]
    pub autostart: Option<bool>,

    /// User's preferred first name / display name. Optional. Stays
    /// local — never sent to any backend. Used for:
    ///   - "Welcome back, X" greeting on the Home page
    ///   - Sign-offs in Compose-style transforms (replaces the
    ///     [Your Name] placeholder the model would otherwise emit)
    ///   - Personal touch in other surfaces over time
    /// Empty string means "no name set", in which case sign-offs omit
    /// the name line entirely rather than using a placeholder.
    #[serde(default = "default_display_name")]
    pub display_name: String,

    /// When true, the system-tray icon is hidden. The app keeps running
    /// in the background and the hotkey still works; the dashboard is
    /// reached by re-launching Bulbul (single-instance focuses the
    /// existing window). An in-dashboard Quit button appears in this
    /// mode so the user isn't stranded without a way to exit.
    #[serde(default = "default_hide_tray")]
    pub hide_tray: bool,

    /// When true, the dictation and polish hotkeys toggle instead of
    /// requiring a hold: one tap starts, the next tap stops. Off by
    /// default (hold-to-talk). Applied in hotkey::re_register, only to
    /// the platform-native physical-key producers — never to the Linux
    /// CLI/signal toggle escape hatch (cli_toggle_dictation), which
    /// already has its own independent toggle state for GNOME Wayland
    /// users whose compositor can't register the hotkey at all.
    #[serde(default = "default_tap_to_talk")]
    pub tap_to_talk: bool,

    /// When true, a configured mouse button always toggles dictation —
    /// click to start, click again to stop — independent of tap_to_talk,
    /// which only governs the keyboard hotkey. On by default (middle
    /// click), since it's an additive, opt-out convenience rather than a
    /// behavior change to an existing control.
    #[serde(default = "default_mouse_mode")]
    pub mouse_mode: bool,

    /// Which mouse button triggers mouse_mode: "middle" | "back" |
    /// "forward". Parsed via hotkey::MouseButton::parse, which falls
    /// back to "middle" for anything else — so a stale/invalid value can
    /// never leave mouse mode pointing at nothing.
    #[serde(default = "default_mouse_button")]
    pub mouse_button: String,

    /// Where the overlay pill docks: "bottom-center" (the default,
    /// horizontal pill) | "left" | "right" (vertically centered against
    /// that screen edge, rotated capsule + stacked satellite buttons —
    /// see Overlay.jsx/Overlay.css).
    /// Written either by the Settings ▸ General picker or by dragging the
    /// pill itself and releasing near an edge (desktop.rs's
    /// start_overlay_drag/end_overlay_drag), both going through the same
    /// save_config path. Top-edge anchors aren't offered — bottom mode's
    /// dropdown/resize logic (desktop.rs's `set_overlay_height`) assumes
    /// growing upward from a fixed bottom edge, which a top anchor would
    /// need to invert, plus a mirrored frontend layout. Anything
    /// unrecognized falls back to bottom-center (desktop::overlay_geometry
    /// and ::nearest_overlay_zone both default there), so a stale/invalid
    /// value never strands the pill off-screen.
    #[serde(default = "default_overlay_position")]
    pub overlay_position: String,
    /// Which buttons appear beside the dictation pill when you hover it
    /// (desktop). All on by default; Settings > General > Look and feel.
    #[serde(default = "default_true")]
    pub overlay_show_language: bool,
    #[serde(default = "default_true")]
    pub overlay_show_scratchpad: bool,
    #[serde(default = "default_true")]
    pub overlay_show_hide: bool,
    /// "All lowercase" mode: every piece of text Bulbul types (dictation,
    /// transforms, commands) comes out in lowercase, no capital letters.
    /// Off by default; toggled from the right-hand strip or Settings.
    #[serde(default)]
    pub lowercase_mode: bool,

    #[serde(default = "default_language")]
    pub language: String,

    #[cfg(target_os = "macos")]
    #[serde(default = "default_input_device")]
    pub input_device: String,

    #[serde(default = "default_style_enabled")]
    pub style_enabled: bool,
    #[serde(default = "default_style_personal")]
    pub style_personal: String,
    #[serde(default = "default_style_work")]
    pub style_work: String,
    #[serde(default = "default_style_email")]
    pub style_email: String,
    #[serde(default = "default_style_other")]
    pub style_other: String,

    /// User-defined exe → category overrides. Empty by default; users add
    /// rows from the Style page when the built-in mappings don't cover an
    /// app they care about (e.g. routing "Cursor.exe" to work).
    #[serde(default)]
    pub style_app_overrides: Vec<AppOverride>,

    #[serde(default = "default_personalize_cleanup")]
    pub personalize_cleanup: bool,

    /// Clean mode only: also fix plainly wrong grammar, per language, without
    /// translating or completing anything. Off by default so Clean keeps
    /// meaning "fillers and punctuation".
    #[serde(default)]
    pub grammar_fix: bool,

    #[serde(default = "default_learn_corrections")]
    pub learn_corrections: bool,

    /// Android: also put every finished dictation on the clipboard, so it is
    /// one paste away if it landed somewhere unexpected. Off by default.
    #[serde(default = "default_copy_result_to_clipboard")]
    pub copy_result_to_clipboard: bool,

    /// UI theme preference: "light" (default) | "dark" | "system".
    #[serde(default = "default_theme")]
    pub theme: String,

    /// Draw the themed (clay) icon pack instead of the plain line icons. On by default.
    #[serde(default = "default_themed_icons")]
    pub themed_icons: bool,

    /// Android only: draw the plain line icons instead of the themed (clay)
    /// ones. Themed is the default on the phone, so this is a separate flag
    /// (default false) rather than reusing `themed_icons`, which older phone
    /// configs already hold as `false` without anyone having chosen it.
    #[serde(default)]
    pub plain_icons: bool,

    /// True once the user has finished (or explicitly skipped) the
    /// first-run wizard. Defaults to false so fresh installs see it.
    /// "Re-run setup wizard" (Settings ▸ About) flips this back to false
    /// to replay it — see onboarding_ever_completed below for how the
    /// Android wizard tells a genuine first run from a replay.
    #[serde(default)]
    pub onboarding_completed: bool,

    /// True the first time onboarding_completed is ever set true, and
    /// NEVER reset by a later replay (unlike onboarding_completed
    /// itself). Android's native SetupActivity only ever runs once, on
    /// a real first run, to request actual system permissions — a
    /// "Re-run setup wizard" replay can't re-trigger it (nor should it,
    /// since the permissions are already granted). The React wizard
    /// uses this flag to tell the two cases apart: a real first run
    /// picks up right where the native walker left off, while a replay
    /// shows the full journey from its own "hero" recap of what the
    /// native walker already did, so re-running never skips or
    /// misorders a screen. See OnboardingWizard.jsx's STEP_SEQUENCE.
    #[serde(default)]
    pub onboarding_ever_completed: bool,

    /// Anonymous usage telemetry. On by default for fresh installs so the
    /// solo-dev signal isn't permanently zero, but always toggleable from
    /// onboarding (the toggle is visible on the final step) and from
    /// Settings → Privacy. Content (transcripts, audio, foreground exe
    /// names) is never sent regardless of this flag; only counts,
    /// durations, modes, and error categories. See [crate::telemetry] for
    /// the full taxonomy.
    #[serde(default = "default_telemetry_enabled")]
    pub telemetry_enabled: bool,

    /// Floating overlay bubble appearance (Android only). `overlay_opacity`
    /// is 0.3–1.0, `overlay_size` is the bubble diameter in dp. Desktop
    /// ignores these — its pill is sized by the window/CSS — but they live
    /// in the shared Config so the mobile Settings page (React) and the
    /// Kotlin foreground service agree on where the values are stored.
    #[serde(default = "default_overlay_opacity")]
    pub overlay_opacity: f32,
    #[serde(default = "default_overlay_size")]
    pub overlay_size: u32,
    /// How long the overlay stays snoozed when dropped on the snooze target,
    /// in minutes (Android only). Default 1 hour.
    #[serde(default = "default_overlay_snooze_minutes")]
    pub overlay_snooze_minutes: u32,
}

#[cfg(target_os = "macos")]
const MAC_POLISH_HOTKEYS: [&str; 3] = ["Alt+X", "Alt+P", "Alt+J"];

fn default_polish_hotkey() -> String {
    #[cfg(target_os = "linux")]
    let combo = "Shift+Alt+Z";
    #[cfg(target_os = "macos")]
    let combo = MAC_POLISH_HOTKEYS[0];
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let combo = "Shift+Win";
    combo.to_string()
}

fn default_hotkey() -> String {
    // Linux: Ctrl+Alt+Space instead of the modifier-only chord. Two
    // reasons: (a) the Super key belongs to the compositor on most
    // desktops (GNOME opens the Activities overview on release, KDE the
    // launcher) so a Ctrl+Win chord fights the shell, and (b) the
    // Wayland GlobalShortcuts portal can only bind triggers that
    // contain a real key — a pure modifier chord isn't representable.
    #[cfg(target_os = "linux")]
    {
        "Ctrl+Alt+Space".to_string()
    }
    // Windows + macOS: modifier-only chord, hold-to-talk. The keyboard
    // hook (see hotkey.rs::spawn_modifier_chord_watcher) detects this as
    // a dictation press once both modifiers have been held for ~80ms.
    // Existing users with a previously-saved hotkey keep theirs; this
    // default only applies to fresh installs.
    #[cfg(not(target_os = "linux"))]
    {
        "Ctrl+Win".to_string()
    }
}
fn default_stt_model() -> String {
    "whisper-large-v3-turbo".to_string()
}
fn default_chat_model() -> String {
    // qwen with reasoning disabled (see groq::reasoning_effort_for): fast,
    // non-reasoning, good quality, and NOT deprecated — Groq's own recommended
    // replacement for the retiring llamas (gone 2026-08-16). qwen3.6-27b
    // itself was retired by Groq on 2026-09-14; this is 3.8, its successor.
    // The groq.rs cleanup chain falls back to gpt-oss-20b → gpt-oss-120b if
    // it fails. Users can change the primary in Settings → Account.
    "qwen/qwen3.8-27b".to_string()
}
fn default_min_seconds() -> f32 {
    0.4
}
fn default_privacy_ack() -> bool {
    false
}
fn default_open_dashboard() -> bool {
    true
}
fn default_display_name() -> String {
    String::new()
}
#[cfg(target_os = "macos")]
pub const BUILTIN_INPUT_DEVICE: &str = "@builtin";

#[cfg(target_os = "macos")]
fn default_input_device() -> String {
    BUILTIN_INPUT_DEVICE.to_owned()
}

fn default_hide_tray() -> bool {
    false
}
fn default_tap_to_talk() -> bool {
    false
}
fn default_command_mode_enabled() -> bool {
    true
}
/// Command mode's default hotkey, and the one it takes instead when the
/// first is already the person's dictation hotkey. Windows and macOS keep the
/// same short two-modifier shape as dictation's Ctrl+Win: Alt+Win, or Ctrl+Win
/// if dictation was moved onto Alt+Win. Linux needs a real key (Super belongs
/// to the compositor, and evdev and the portal can't watch a bare chord).
#[cfg(not(target_os = "linux"))]
const COMMAND_HOTKEY_DEFAULTS: [&str; 2] = ["Alt+Win", "Ctrl+Win"];
#[cfg(target_os = "linux")]
const COMMAND_HOTKEY_DEFAULTS: [&str; 2] = ["Shift+Alt+C", "Ctrl+Alt+C"];

fn default_command_hotkey() -> String {
    COMMAND_HOTKEY_DEFAULTS[0].to_string()
}

fn same_hotkey(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// The default command hotkey that doesn't collide with `dictation`.
fn default_command_hotkey_for(dictation: &str) -> String {
    let first = COMMAND_HOTKEY_DEFAULTS[0];
    if same_hotkey(first, dictation) {
        COMMAND_HOTKEY_DEFAULTS[1].to_string()
    } else {
        first.to_string()
    }
}
fn default_local_idle_unload_minutes() -> u32 {
    5
}
fn default_stt_cloud_fallback() -> bool {
    true
}
fn default_mouse_mode() -> bool {
    true
}
fn default_mouse_button() -> String {
    "middle".to_string()
}
fn default_overlay_position() -> String {
    "bottom-center".to_string()
}
fn default_language() -> String {
    "auto".to_string()
}
fn default_style_enabled() -> bool { true }
fn default_personalize_cleanup() -> bool { false }
fn default_learn_corrections() -> bool { true }
fn default_true() -> bool { true }
fn default_copy_result_to_clipboard() -> bool { false }
fn default_themed_icons() -> bool {
    true
}

fn default_theme() -> String { "light".to_string() }
fn default_telemetry_enabled() -> bool { true }
fn default_overlay_opacity() -> f32 { 0.65 }
fn default_overlay_size() -> u32 { 52 }
fn default_overlay_snooze_minutes() -> u32 { 60 }
fn default_style_personal() -> String { "casual".to_string() }
fn default_style_work() -> String { "casual".to_string() }
fn default_style_email() -> String { "formal".to_string() }
fn default_style_other() -> String { "casual".to_string() }

/// Map a Style preset key to a short instruction appended to the cleanup
/// system prompt. Returns None for "raw" or any unrecognized value.
pub fn style_modifier(style: &str) -> Option<&'static str> {
    match style {
        "formal" => Some(
            "Style: formal. Use proper capitalization and full punctuation. Use complete sentences, avoid contractions and slang.",
        ),
        "casual" => Some(
            "Style: casual. Use natural capitalization and standard punctuation. Conversational tone, contractions allowed.",
        ),
        "very_casual" => Some(
            "Style: very casual. This OVERRIDES the capitalization/punctuation instruction above: skip sentence-start capitalization where natural, and minimize punctuation (no full stops, fewer commas). Keep it brief and informal — like a quick text.",
        ),
        _ => None,
    }
}

/// Curated exe-stem / macOS-bundle-id → human-readable app name. Returns
/// `None` when the app isn't in the table, so callers can fall back to an
/// OS-provided name (e.g. macOS `localizedName`) before dropping to the raw
/// identifier. Matching is case-insensitive and ignores a trailing `.exe`.
pub fn mapped_app_name(exe: &str) -> Option<String> {
    let lower = exe.to_lowercase();
    let stem = lower.trim_end_matches(".exe");
    let mapped = match stem {
        // Editors / IDEs — Windows exe stems + Linux WM_CLASS (most overlap)
        "code" => "VS Code",
        "cursor" => "Cursor",
        "windsurf" => "Windsurf",
        "devenv" => "Visual Studio",
        "idea64" | "idea" | "jetbrains-idea" => "IntelliJ IDEA",
        "pycharm64" | "pycharm" | "jetbrains-pycharm" => "PyCharm",
        "webstorm64" | "webstorm" | "jetbrains-webstorm" => "WebStorm",
        "sublime_text" => "Sublime Text",
        "gedit" | "org.gnome.gedit" | "gnome-text-editor" => "GNOME Text Editor",
        "kate" | "org.kde.kate" => "Kate",
        // Shells / terminals
        "windowsterminal" => "Windows Terminal",
        "pwsh" => "PowerShell",
        "powershell" => "Windows PowerShell",
        "cmd" => "Command Prompt",
        "wezterm-gui" | "wezterm" => "WezTerm",
        "alacritty" => "Alacritty",
        "org.gnome.terminal" | "gnome-terminal" | "gnome-terminal-server" => "GNOME Terminal",
        "org.kde.konsole" | "konsole" => "Konsole",
        "xterm" => "XTerm",
        // Chat / collab
        "slack" => "Slack",
        "teams" | "ms-teams" => "Microsoft Teams",
        "discord" => "Discord",
        "whatsapp" => "WhatsApp",
        "telegram" | "telegramdesktop" => "Telegram",
        "signal" | "signal-desktop" => "Signal",
        "messenger" => "Messenger",
        "zoom" => "Zoom",
        // Email
        "outlook" => "Outlook",
        "thunderbird" | "mozilla thunderbird" => "Thunderbird",
        "hostedgmaildesktopapp" => "Gmail",
        "evolution" => "Evolution",
        // Browsers (weak signal — let the model decide)
        "chrome" | "google-chrome" => "Google Chrome",
        "msedge" => "Microsoft Edge",
        "firefox" | "navigator" => "Firefox",
        "brave" | "brave-browser" => "Brave",
        "arc" => "Arc",
        // Notes / docs
        "notion" => "Notion",
        "obsidian" => "Obsidian",
        "evernote" => "Evernote",
        "winword" => "Microsoft Word",
        "excel" => "Microsoft Excel",
        "powerpnt" => "Microsoft PowerPoint",
        "onenote" => "OneNote",
        "notepad" => "Notepad",
        "libreoffice" | "libreoffice-writer" | "libreoffice-calc" => "LibreOffice",
        // Other
        "linear" => "Linear",
        "figma" => "Figma",
        "spotify" => "Spotify",
        "bulbul" => "Bulbul",

        // --- macOS bundle IDs ---
        // Apple
        "com.apple.safari" => "Safari",
        "com.apple.terminal" => "Terminal",
        "com.apple.mail" => "Mail",
        "com.apple.messages" => "Messages",
        "com.apple.finder" => "Finder",
        "com.apple.notes" => "Notes",
        "com.apple.textedit" => "TextEdit",
        "com.apple.dt.xcode" => "Xcode",
        "com.apple.iwork.pages" => "Pages",
        "com.apple.iwork.numbers" => "Numbers",
        "com.apple.iwork.keynote" => "Keynote",
        // Microsoft on Mac
        "com.microsoft.vscode" => "VS Code",
        "com.microsoft.word" => "Microsoft Word",
        "com.microsoft.excel" => "Microsoft Excel",
        "com.microsoft.powerpoint" => "Microsoft PowerPoint",
        "com.microsoft.outlook" => "Outlook",
        "com.microsoft.teams" | "com.microsoft.teams2" => "Microsoft Teams",
        "com.microsoft.edgemac" => "Microsoft Edge",
        // Chat / collab
        "com.tinyspeck.slackmacgap" => "Slack",
        "com.hnc.discord" => "Discord",
        "ru.keepcoder.telegram" | "org.telegram.desktop" => "Telegram",
        "net.whatsapp.whatsapp" => "WhatsApp",
        "org.whispersystems.signal-desktop" => "Signal",
        "us.zoom.xos" => "Zoom",
        // Browsers
        "com.brave.browser" => "Brave",
        "com.google.chrome" => "Google Chrome",
        "org.mozilla.firefox" => "Firefox",
        "company.thebrowser.browser" => "Arc",
        // Notes / docs
        "notion.id" | "com.notion.id" => "Notion",
        "md.obsidian" => "Obsidian",
        "com.evernote.evernote" => "Evernote",
        // Dev tools / editors
        "com.todesktop.230313mzl4w4u92" => "Cursor",
        "com.exafunction.windsurf" => "Windsurf",
        "com.jetbrains.intellij" => "IntelliJ IDEA",
        "com.jetbrains.pycharm" => "PyCharm",
        "com.sublimetext.4" | "com.sublimetext.3" => "Sublime Text",
        // Productivity
        "com.figma.desktop" => "Figma",
        "com.linear-app.linear" => "Linear",
        "com.spotify.client" => "Spotify",
        "com.bulbul.app" => "Bulbul",

        _ => return None,
    };
    Some(mapped.to_string())
}

/// Human-readable app name for the LLM venue hint (and the last-resort
/// display fallback). Prefers the curated `mapped_app_name`, else returns the
/// raw identifier with any trailing `.exe` stripped — keeping the user's
/// original case (e.g. "MyApp" not "myapp"). Never empty.
pub fn friendly_app_name(exe: &str) -> String {
    if let Some(name) = mapped_app_name(exe) {
        return name;
    }
    if let Some(idx) = exe.to_lowercase().rfind(".exe") {
        if idx == exe.len() - 4 {
            return exe[..idx].to_string();
        }
    }
    exe.to_string()
}

/// Map an executable name (e.g. "WhatsApp.exe") to a Style category.
/// Mirrors the Insights categorization but coarser — we only care about
/// personal / work / email / other for Style.
pub fn style_category_for_app(exe: Option<&str>) -> &'static str {
    let Some(exe) = exe else { return "other" };
    let lower = exe.to_lowercase();
    let stem = lower.trim_end_matches(".exe");
    match stem {
        // Personal chat
        "whatsapp" | "telegram" | "telegramdesktop" | "signal" | "signal-desktop"
        | "messenger"
        | "com.apple.messages"
        | "net.whatsapp.whatsapp"
        | "ru.keepcoder.telegram" | "org.telegram.desktop"
        | "org.whispersystems.signal-desktop" => "personal",
        // Work chat / collab
        "slack" | "teams" | "ms-teams" | "discord"
        | "com.tinyspeck.slackmacgap"
        | "com.microsoft.teams" | "com.microsoft.teams2"
        | "com.hnc.discord" => "work",
        // Email
        "outlook" | "thunderbird" | "mozilla thunderbird" | "hostedgmaildesktopapp"
        | "evolution"
        | "com.apple.mail"
        | "com.microsoft.outlook" => "email",
        _ => "other",
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            groq_api_key: String::new(),
            mode: CleanupMode::default(),
            hotkey: default_hotkey(),
            polish_hotkey: default_polish_hotkey(),
            #[cfg(target_os = "macos")]
            mac_polish_hotkey_migrated: true,
            stt_model: default_stt_model(),
            stt_provider: SttProvider::default(),
            stt_endpoint_url: String::new(),
            stt_endpoint_model: String::new(),
            stt_endpoint_key: String::new(),
            local_stt_model: String::new(),
            local_idle_unload_minutes: default_local_idle_unload_minutes(),
            command_mode_enabled: default_command_mode_enabled(),
            command_hotkey: default_command_hotkey(),
            command_mouse_button: String::new(),
            local_custom_models: Vec::new(),
            stt_cloud_fallback: default_stt_cloud_fallback(),
            llm_provider: LlmProvider::default(),
            llm_endpoint_url: String::new(),
            llm_endpoint_model: String::new(),
            llm_endpoint_key: String::new(),
            chat_model: default_chat_model(),
            cerebras_api_key: String::new(),
            cerebras_model: String::new(),
            min_recording_seconds: default_min_seconds(),
            privacy_acknowledged: default_privacy_ack(),
            linux_hotkey_migrated: false,
            command_hotkey_migrated: false,
            open_dashboard_on_launch: default_open_dashboard(),
            autostart: None,
            display_name: default_display_name(),
            hide_tray: default_hide_tray(),
            tap_to_talk: default_tap_to_talk(),
            mouse_mode: default_mouse_mode(),
            mouse_button: default_mouse_button(),
            overlay_position: default_overlay_position(),
            overlay_show_language: true,
            overlay_show_scratchpad: true,
            overlay_show_hide: true,
            lowercase_mode: false,
            language: default_language(),
            #[cfg(target_os = "macos")]
            input_device: default_input_device(),
            style_enabled: default_style_enabled(),
            style_personal: default_style_personal(),
            style_work: default_style_work(),
            style_email: default_style_email(),
            style_other: default_style_other(),
            style_app_overrides: Vec::new(),
            personalize_cleanup: default_personalize_cleanup(),
            grammar_fix: false,
            learn_corrections: default_learn_corrections(),
            copy_result_to_clipboard: default_copy_result_to_clipboard(),
            theme: default_theme(),
            themed_icons: default_themed_icons(),
            plain_icons: false,
            onboarding_completed: false,
            onboarding_ever_completed: false,
            telemetry_enabled: default_telemetry_enabled(),
            overlay_opacity: default_overlay_opacity(),
            overlay_size: default_overlay_size(),
            overlay_snooze_minutes: default_overlay_snooze_minutes(),
        }
    }
}

impl SttProvider {
    /// Stable name for telemetry and logs.
    pub fn as_str(self) -> &'static str {
        match self {
            SttProvider::Groq => "groq",
            SttProvider::OpenaiCompatible => "openai_compatible",
            SttProvider::Local => "local",
        }
    }
}

impl Config {
    pub fn style_for_category(&self, category: &str) -> &str {
        match category {
            "personal" => &self.style_personal,
            "work" => &self.style_work,
            "email" => &self.style_email,
            _ => &self.style_other,
        }
    }

    /// Resolve a foreground executable to a Style category, consulting the
    /// user's overrides first and falling back to the built-in mapping.
    /// Matching is case-insensitive on the stem (so "code.exe", "Code.exe"
    /// and "Code" all hit the same override).
    pub fn category_for_app(&self, exe: Option<&str>) -> &'static str {
        if let Some(name) = exe {
            let stem = name.to_lowercase();
            let stem = stem.trim_end_matches(".exe");
            for ov in &self.style_app_overrides {
                let ov_stem = ov.exe.to_lowercase();
                let ov_stem = ov_stem.trim_end_matches(".exe");
                if !ov_stem.is_empty() && ov_stem == stem {
                    return match ov.category.as_str() {
                        "personal" => "personal",
                        "work" => "work",
                        "email" => "email",
                        _ => "other",
                    };
                }
            }
        }
        style_category_for_app(exe)
    }
}

impl Config {
    /// True when a Groq key is set. This is about Groq specifically; use
    /// [`Config::can_transcribe`] to ask whether dictation can run at all.
    pub fn has_api_key(&self) -> bool {
        !self.groq_api_key.trim().is_empty()
    }

    /// Whether the selected transcription provider is configured well enough
    /// to try. Doesn't prove it works (a server may be down, a model may
    /// still be downloading) — it only stops dictation from starting with
    /// nothing configured.
    pub fn can_transcribe(&self) -> bool {
        match self.stt_provider {
            SttProvider::Groq => self.has_api_key(),
            SttProvider::OpenaiCompatible => {
                !self.stt_endpoint_url.trim().is_empty() && !self.stt_endpoint_model.trim().is_empty()
            }
            SttProvider::Local => !self.local_stt_model.trim().is_empty(),
        }
    }

    /// Short, user-facing nudge for whatever is missing from the selected
    /// transcription provider. Shown when dictation can't start.
    pub fn transcribe_setup_hint(&self) -> &'static str {
        match self.stt_provider {
            SttProvider::Groq => "Set your Groq API key in Settings first.",
            SttProvider::OpenaiCompatible => {
                "Finish setting up your transcription server in Settings first."
            }
            SttProvider::Local => "Choose a local model in Settings first.",
        }
    }

    /// Whether the selected LLM is configured well enough to try for the text
    /// stages. Transcription and cleanup are separate: a user running a local
    /// or self-hosted speech model with no LLM still dictates, just without
    /// the AI cleanup pass (the transcript is used as-is).
    pub fn can_clean_up(&self) -> bool {
        match self.llm_provider {
            LlmProvider::Groq => self.has_api_key(),
            LlmProvider::OpenaiCompatible => {
                !self.llm_endpoint_url.trim().is_empty() && !self.llm_endpoint_model.trim().is_empty()
            }
        }
    }

    /// Short, user-facing nudge for whatever is missing from the selected LLM.
    pub fn llm_setup_hint(&self) -> &'static str {
        match self.llm_provider {
            LlmProvider::Groq => "Set your Groq API key in Settings first.",
            LlmProvider::OpenaiCompatible => {
                "Finish setting up your cleanup server in Settings first."
            }
        }
    }

    /// True when a Cerebras key is configured. When set, the cleanup /
    /// text-conversion stage routes to Cerebras instead of Groq — see
    /// [crate::groq::chat_endpoint]. Whisper STT still runs on Groq.
    pub fn has_cerebras_key(&self) -> bool {
        !self.cerebras_api_key.trim().is_empty()
    }
}



pub fn config_dir() -> Result<PathBuf> {
    let base = dirs::config_dir().context("could not resolve %APPDATA%")?;
    let dir = base.join("Bulbul");
    fs::create_dir_all(&dir).with_context(|| format!("creating {:?}", dir))?;
    Ok(dir)
}

pub fn config_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("config.json"))
}

pub fn load() -> Config {
    let path = match config_path() {
        Ok(p) => p,
        Err(e) => {
            tracing::warn!("could not resolve config path: {e:#}");
            return Config::default();
        }
    };
    let cfg = match fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<Config>(&text) {
            Ok(cfg) => cfg,
            Err(e) => {
                tracing::warn!("invalid config at {path:?}: {e:#} — using defaults");
                Config::default()
            }
        },
        Err(_) => Config::default(),
    };
    #[cfg(not(target_os = "macos"))]
    return migrate(cfg);

    #[cfg(target_os = "macos")]
    {
        let needs_migration = !cfg.mac_polish_hotkey_migrated;
        let cfg = migrate(cfg);
        if needs_migration {
            if let Err(e) = save(&cfg) {
                tracing::warn!("could not persist the macOS Polish Dictation shortcut migration: {e:#}");
            }
        }
        cfg
    }
}

/// Cleanup models we still support (keep in sync with groq.rs CLEANUP_FALLBACK).
/// A saved `chat_model` outside this set is stale — `migrate` sweeps it onto
/// `default_chat_model()`. Lives here, not groq.rs, because config is shared
/// with the mobile target where the groq module isn't compiled.
const SUPPORTED_CHAT_MODELS: &[&str] =
    &["qwen/qwen3.8-27b", "openai/gpt-oss-20b", "openai/gpt-oss-120b"];

fn is_supported_chat_model(model: &str) -> bool {
    SUPPORTED_CHAT_MODELS.contains(&model.trim())
}

/// One-shot fixups for configs written by earlier builds. Runs on every
/// load; each rule must be a no-op once applied. pub(crate) so mobile.rs's
/// `read_config` can apply the same in-memory chat_model self-heal desktop
/// gets here and the Kotlin bubble gets via BulbulConfig.chatModel() — the
/// dashboard's Insights/Transforms Groq calls were the one path missing it.
pub(crate) fn migrate(cfg: Config) -> Config {
    #[allow(unused_mut)]
    let mut cfg = cfg;
    // Linux builds before the port fix shipped the Windows default
    // ("Ctrl+Win") which never worked here — the Super key belongs to
    // the compositor and the Wayland portal can't bind modifier-only
    // chords. Rewriting is safe: the combo cannot have been chosen
    // because it worked. Runs once (marker below), so a user who
    // deliberately re-picks Ctrl+Win in Settings afterwards keeps it.
    #[cfg(target_os = "linux")]
    if !cfg.linux_hotkey_migrated {
        if cfg.hotkey == "Ctrl+Win" {
            tracing::info!("migrating Linux dictation hotkey Ctrl+Win → Ctrl+Alt+Space");
            cfg.hotkey = "Ctrl+Alt+Space".to_string();
        }
        cfg.linux_hotkey_migrated = true;
        if let Err(e) = save(&cfg) {
            tracing::warn!("could not persist hotkey migration: {e:#}");
        }
    }

    // Command mode's first default was Shift+Alt+C, which is three keys. It is
    // now a short chord (see COMMAND_HOTKEY_DEFAULTS). Only that old default is
    // moved, once, and the marker keeps a later deliberate pick of it.
    if !cfg.command_hotkey_migrated {
        #[cfg(not(target_os = "linux"))]
        if same_hotkey(&cfg.command_hotkey, "Shift+Alt+C") {
            tracing::info!("moving the command hotkey off the old Shift+Alt+C default");
            cfg.command_hotkey = default_command_hotkey_for(&cfg.hotkey);
        }
        cfg.command_hotkey_migrated = true;
    }
    // Two hold-to-talk hotkeys on one combo can't both work. This can only
    // arise from a config that predates the field (a default that landed on the
    // dictation hotkey), never from Settings, which asks before moving either.
    if same_hotkey(&cfg.command_hotkey, &cfg.hotkey) {
        let moved = default_command_hotkey_for(&cfg.hotkey);
        tracing::info!("command hotkey matched dictation ({}); using {moved}", cfg.hotkey);
        cfg.command_hotkey = moved;
    }

    #[cfg(target_os = "macos")]
    if !cfg.mac_polish_hotkey_migrated {
        use crate::hotkey::ParsedHotkey;

        let polish = ParsedHotkey::parse(&cfg.polish_hotkey);
        let dictation = ParsedHotkey::parse(&cfg.hotkey);
        let command = ParsedHotkey::parse(&cfg.command_hotkey);
        let old_default = ParsedHotkey::parse("Shift+Win");
        let default = ParsedHotkey::parse(MAC_POLISH_HOTKEYS[0]);

        // The old chord starts recording before the final screenshot key.
        // Existing configs do not distinguish an explicitly chosen default
        // from an inherited one. Apply the change once so future picks stick.
        if polish == old_default || (polish == default && (polish == dictation || polish == command)) {
            if let Some(combo) = MAC_POLISH_HOTKEYS.iter().find(|combo| {
                let parsed = ParsedHotkey::parse(combo);
                parsed != dictation && parsed != command
            }) {
                cfg.polish_hotkey = combo.to_string();
            }
        }
        cfg.mac_polish_hotkey_migrated = true;
    }

    // The cleanup-model picker was removed in 1.2.0, so a saved `chat_model` is
    // only ever a stale default. Any model we no longer support (e.g. the
    // llama-3.1-8b-instant an updated install carries over, which Groq retires
    // 2026-08-16) is swept onto the current default, so cleanup never leads with
    // a dead model. In-memory only — no-op once chat_model is supported.
    if !is_supported_chat_model(&cfg.chat_model) {
        tracing::info!(
            "cleanup model '{}' unsupported; using default '{}'",
            cfg.chat_model,
            default_chat_model()
        );
        cfg.chat_model = default_chat_model();
    }
    cfg
}

pub fn save(cfg: &Config) -> Result<()> {
    let path = config_path()?;
    let text = serde_json::to_string_pretty(cfg)?;
    fs::write(&path, text).with_context(|| format!("writing {path:?}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{friendly_app_name, mapped_app_name, CleanupMode, Config, LlmProvider, SttProvider};

    #[cfg(target_os = "macos")]
    #[test]
    fn mic_defaults_to_builtin_and_preserves_explicit_choices() {
        let default: Config = serde_json::from_str("{}").unwrap();
        assert_eq!(default.input_device, super::BUILTIN_INPUT_DEVICE);
        assert_eq!(Config::default().input_device, super::BUILTIN_INPUT_DEVICE);
        for name in ["", "USB Mic"] {
            let cfg: Config = serde_json::from_value(serde_json::json!({"input_device": name})).unwrap();
            assert_eq!(cfg.input_device, name);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn polish_hotkey_moves_off_screenshot_modifiers_once() {
        assert_eq!(Config::default().polish_hotkey, "Alt+X");
        let load = |value| super::migrate(serde_json::from_value::<Config>(value).unwrap());
        let mut migrated = load(serde_json::json!({"polish_hotkey": "Cmd+Shift"}));
        assert_eq!(migrated.polish_hotkey, "Alt+X");
        migrated.polish_hotkey = "Shift+Win".to_string();
        assert_eq!(super::migrate(migrated).polish_hotkey, "Shift+Win");
        assert_eq!(
            load(serde_json::json!({"polish_hotkey": "Ctrl+J"})).polish_hotkey,
            "Ctrl+J"
        );
        assert_eq!(
            load(serde_json::json!({
                "hotkey": "Option+X",
                "command_hotkey": "Alt+P",
                "polish_hotkey": "Shift+Win"
            })).polish_hotkey,
            "Alt+J"
        );
    }

    #[test]
    fn config_from_before_command_mode_gets_the_defaults() {
        let cfg: Config = serde_json::from_str(r#"{"groq_api_key":"gsk_x"}"#).unwrap();
        assert!(cfg.command_mode_enabled, "command mode is on by default");
        assert_eq!(cfg.command_hotkey, super::COMMAND_HOTKEY_DEFAULTS[0]);
        assert_eq!(cfg.command_mouse_button, "", "no mouse button until one is chosen");
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn command_mode_defaults_to_alt_win_beside_dictations_ctrl_win() {
        let cfg: Config = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg.hotkey, "Ctrl+Win");
        assert_eq!(cfg.command_hotkey, "Alt+Win");
    }

    #[test]
    fn the_default_steps_aside_when_dictation_already_uses_it() {
        let first = super::COMMAND_HOTKEY_DEFAULTS[0];
        let second = super::COMMAND_HOTKEY_DEFAULTS[1];
        assert_eq!(super::default_command_hotkey_for(first), second);
        assert_eq!(super::default_command_hotkey_for(&first.to_lowercase()), second);
        assert_eq!(super::default_command_hotkey_for("Ctrl+Shift+Space"), first);
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn a_config_whose_dictation_is_alt_win_gets_ctrl_win_for_commands() {
        let cfg: Config = serde_json::from_str(r#"{"hotkey":"Alt+Win"}"#).unwrap();
        let cfg = super::migrate(cfg);
        assert_eq!(cfg.hotkey, "Alt+Win");
        assert_eq!(cfg.command_hotkey, "Ctrl+Win");
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn the_old_command_default_moves_once_and_a_later_pick_of_it_stays() {
        let cfg: Config = serde_json::from_str(r#"{"command_hotkey":"Shift+Alt+C"}"#).unwrap();
        let cfg = super::migrate(cfg);
        assert_eq!(cfg.command_hotkey, "Alt+Win");
        assert!(cfg.command_hotkey_migrated);

        let mut again = cfg;
        again.command_hotkey = "Shift+Alt+C".to_string();
        let again = super::migrate(again);
        assert_eq!(again.command_hotkey, "Shift+Alt+C", "a deliberate pick is kept");
    }

    #[test]
    fn a_custom_command_hotkey_is_left_alone() {
        let cfg: Config = serde_json::from_str(r#"{"command_hotkey":"Ctrl+Shift+K"}"#).unwrap();
        assert_eq!(super::migrate(cfg).command_hotkey, "Ctrl+Shift+K");
    }

    #[test]
    fn config_from_before_stt_providers_loads_as_groq() {
        // A config.json written by an older build has none of the new fields.
        let cfg: Config = serde_json::from_str(r#"{"groq_api_key":"gsk_abc"}"#).unwrap();
        assert_eq!(cfg.stt_provider, SttProvider::Groq);
        assert!(cfg.has_api_key());
        assert!(cfg.can_transcribe());
        assert!(cfg.local_stt_model.is_empty());
        assert!(cfg.stt_cloud_fallback, "fallback defaults on, always with a notice");
    }

    #[test]
    fn unknown_provider_from_a_newer_build_reads_as_groq() {
        let cfg: Config =
            serde_json::from_str(r#"{"groq_api_key":"k","stt_provider":"some_future_thing"}"#).unwrap();
        assert_eq!(cfg.stt_provider, SttProvider::Groq);
    }

    #[test]
    fn provider_round_trips_as_snake_case() {
        let mut cfg = Config::default();
        cfg.stt_provider = SttProvider::OpenaiCompatible;
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains(r#""stt_provider":"openai_compatible""#));
        let back: Config = serde_json::from_str(&json).unwrap();
        assert_eq!(back.stt_provider, SttProvider::OpenaiCompatible);
    }

    #[test]
    fn can_transcribe_checks_the_selected_provider_only() {
        let mut cfg = Config::default();
        assert!(!cfg.can_transcribe(), "fresh config: Groq with no key");

        // Groq: needs the Groq key, and a leftover endpoint config is irrelevant.
        cfg.stt_endpoint_url = "http://localhost:11434/v1".into();
        cfg.stt_endpoint_model = "whisper".into();
        assert!(!cfg.can_transcribe());
        cfg.groq_api_key = "  gsk_abc  ".into();
        assert!(cfg.can_transcribe());

        // OpenAI-compatible: needs URL and model, not the Groq key.
        cfg.groq_api_key.clear();
        cfg.stt_provider = SttProvider::OpenaiCompatible;
        assert!(cfg.can_transcribe());
        cfg.stt_endpoint_model = "   ".into();
        assert!(!cfg.can_transcribe(), "blank model is not configured");
        cfg.stt_endpoint_model = "whisper".into();
        cfg.stt_endpoint_url.clear();
        assert!(!cfg.can_transcribe(), "missing URL is not configured");

        // Local: needs a chosen model.
        cfg.stt_provider = SttProvider::Local;
        assert!(!cfg.can_transcribe());
        cfg.local_stt_model = "whisper-small".into();
        assert!(cfg.can_transcribe());
    }

    #[test]
    fn cleanup_availability_is_independent_of_the_transcription_provider() {
        let mut cfg = Config::default();
        cfg.stt_provider = SttProvider::Local;
        cfg.local_stt_model = "whisper-small".into();
        assert!(cfg.can_transcribe());
        assert!(!cfg.can_clean_up(), "local speech model, no LLM configured");
        cfg.groq_api_key = "gsk_abc".into();
        assert!(cfg.can_clean_up());
    }

    #[test]
    fn llm_provider_defaults_to_groq_and_checks_its_own_fields() {
        let cfg: Config = serde_json::from_str(r#"{"groq_api_key":"k"}"#).unwrap();
        assert_eq!(cfg.llm_provider, LlmProvider::Groq);

        let mut cfg = Config::default();
        cfg.llm_provider = LlmProvider::OpenaiCompatible;
        cfg.groq_api_key = "gsk_abc".into(); // irrelevant for a self-hosted LLM
        assert!(!cfg.can_clean_up());
        cfg.llm_endpoint_url = "http://localhost:1234/v1".into();
        assert!(!cfg.can_clean_up(), "model still missing");
        cfg.llm_endpoint_model = "qwen2.5-7b".into();
        assert!(cfg.can_clean_up());
        assert!(cfg.llm_setup_hint().contains("cleanup server"));

        let bad: Config = serde_json::from_str(r#"{"llm_provider":"from_the_future"}"#).unwrap();
        assert_eq!(bad.llm_provider, LlmProvider::Groq);
    }

    #[test]
    fn setup_hint_names_the_selected_provider() {
        let mut cfg = Config::default();
        assert!(cfg.transcribe_setup_hint().contains("Groq"));
        cfg.stt_provider = SttProvider::OpenaiCompatible;
        assert!(cfg.transcribe_setup_hint().contains("server"));
        cfg.stt_provider = SttProvider::Local;
        assert!(cfg.transcribe_setup_hint().contains("local model"));
    }

    #[test]
    fn mapped_name_covers_all_platform_id_shapes() {
        // Windows exe stems
        assert_eq!(mapped_app_name("Code.exe").as_deref(), Some("VS Code"));
        assert_eq!(mapped_app_name("msedge.exe").as_deref(), Some("Microsoft Edge"));
        // macOS bundle ids — matched case-insensitively
        assert_eq!(mapped_app_name("com.microsoft.VSCode").as_deref(), Some("VS Code"));
        assert_eq!(mapped_app_name("com.apple.Safari").as_deref(), Some("Safari"));
        // Linux WM_CLASS
        assert_eq!(mapped_app_name("firefox").as_deref(), Some("Firefox"));
        // Bulbul itself, on both desktop shapes
        assert_eq!(mapped_app_name("bulbul").as_deref(), Some("Bulbul"));
        assert_eq!(mapped_app_name("com.bulbul.app").as_deref(), Some("Bulbul"));
    }

    #[test]
    fn mapped_name_is_none_for_unknown_apps() {
        // Unmapped: caller must fall back to the OS display name, not the raw id.
        assert_eq!(mapped_app_name("com.google.antigravity-ide"), None);
        assert_eq!(mapped_app_name("dev.warp.Warp-Stable"), None);
        assert_eq!(mapped_app_name("SomeRandomApp.exe"), None);
    }

    #[test]
    fn friendly_name_falls_back_without_leaking_a_bundle_id_as_exe() {
        // Windows: strip .exe, keep original case.
        assert_eq!(friendly_app_name("MyApp.exe"), "MyApp");
        // macOS unmapped bundle id has no .exe → returned as-is (this is the
        // `com.appname.xyz` the localizedName display path is meant to replace).
        assert_eq!(friendly_app_name("com.google.antigravity-ide"), "com.google.antigravity-ide");
    }

    #[test]
    fn grammar_rule_reaches_only_clean_and_only_when_on() {
        let marker = "Grammar fixing is ON";
        assert!(CleanupMode::Clean.system_instruction_for(true).contains(marker));
        // Off: byte-identical to the prompt Clean always had.
        assert_eq!(
            CleanupMode::Clean.system_instruction_for(false),
            CleanupMode::Clean.system_instruction()
        );
        assert!(!CleanupMode::Clean.system_instruction().contains(marker));
        // Polished already rewrites; Raw must keep what was said.
        for m in [CleanupMode::Polished, CleanupMode::Raw] {
            assert_eq!(m.system_instruction_for(true), m.system_instruction());
        }
    }

    #[test]
    fn grammar_rule_keeps_the_never_translate_and_never_complete_guards() {
        let p = CleanupMode::Clean.system_instruction_for(true);
        assert!(p.contains("Never translate"));
        assert!(p.contains("do not add, complete or extend anything"));
        assert!(p.contains("whatever that language is"));
        assert!(p.contains("Hinglish"));
        // The self-correction and bullet rules still ride along.
        assert!(p.contains("Self-corrections:"));
        assert!(p.contains("Bullet-list rule:"));
    }

    #[test]
    fn grammar_fix_defaults_off_and_reads_back_when_absent() {
        let cfg: Config = serde_json::from_str("{}").unwrap();
        assert!(!cfg.grammar_fix);
        let cfg: Config = serde_json::from_str("{\"grammar_fix\": true}").unwrap();
        assert!(cfg.grammar_fix);
    }
}
