// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { microphoneOptions, MicrophoneMeter, setMicTest } from "../components/MacMicrophone.jsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { applyTheme } from "../theme.js";
import Ico from "../components/Ico.jsx";
import Combobox from "../components/Combobox.jsx";
import MouseButtonRecorder from "../components/MouseButtonRecorder.jsx";
import { PaneHeader, Group, Method, Tabs } from "../components/SettingsKit.jsx";
import bulbulMark from "../assets/bulbul-mark.png";
import { providerSummary } from "../provider.js";
import HotkeyConflict from "../components/HotkeyConflict.jsx";
import { commandHotkeyOf, commandModeOn, sameCombo, DEFAULT_POLISH_HOTKEY } from "../hotkeyDefaults.js";
import { ProviderSetupPane } from "../components/ProviderSetup.jsx";
import { LocalModelsPane } from "../components/LocalModels.jsx";
import { AUTOSTART_LABEL, IS_ANDROID, IS_LINUX, IS_MAC, macShortcutKeyName, RELAUNCH_HINT, THEME_FOLLOW_HINT, THIS_DEVICE, YOUR_DEVICE, PLAY_STORE_URL } from "../platform.js";
import PlayStoreIcon from "../components/PlayStoreIcon.jsx";
import Mascot, { MobileBird } from "../components/Mascot.jsx";
import SponsorView from "./SponsorView.jsx";
import settingsFootBird from "../assets/mascot/privacy-keep.webp";

const MODES = [
  { value: "raw", label: "Raw", hint: "Types exactly what was heard. No cleanup step, nothing sent for it." },
  { value: "clean", label: "Clean", hint: "Remove fillers, fix punctuation. Default." },
  { value: "polished", label: "Polished", hint: "Rewrite for clarity. Preserves intent." },
];

const THEMES = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

// Desktop only — the overlay pill is a WebView2/WebKit window positioned by
// the Rust backend (see desktop.rs's position_overlay); Android's "Overlay"
// section is a different, native floating bubble the user already drags
// anywhere. Same three dock points the pill itself snaps to when you drag
// it directly (see Overlay.jsx) — this is the non-drag way to reach them.
// A top anchor isn't offered: it would need the language-dropdown's
// grow-upward direction (and the pill's own bottom-justified layout) to
// flip too, not just a coordinate.
const PILL_BUTTONS = [
  { key: "overlay_show_language", label: "Language", tip: "A quick language picker next to the pill." },
  { key: "overlay_show_scratchpad", label: "Scratchpad", tip: "A shortcut that opens the Scratchpad." },
  { key: "overlay_show_hide", label: "Hide pill", tip: "A button that hides the pill. Bring it back under General, Startup and tray, Hide tray icon." },
];

const OVERLAY_POSITIONS = [
  { value: "left", label: "Left" },
  { value: "bottom-center", label: "Bottom" },
  { value: "right", label: "Right" },
];

// Cleanup model is intentionally NOT a user picker (like the STT model, it's
// config-only). The groq.rs fallback chain — qwen → gpt-oss-20b → gpt-oss-120b
// → raw — manages it; `chat_model` stays a config.json field with a qwen
// default for power-user override.

const LANGUAGES = [
  { code: "auto", label: "Auto-detect (English-leaning)" },
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi" },
  { code: "hi-Latn", label: "Hinglish (romanized)" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "ru", label: "Russian" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
  { code: "ar", label: "Arabic" },
  { code: "tr", label: "Turkish" },
  { code: "pl", label: "Polish" },
  { code: "uk", label: "Ukrainian" },
  { code: "sv", label: "Swedish" },
  { code: "fi", label: "Finnish" },
  { code: "id", label: "Indonesian" },
  { code: "vi", label: "Vietnamese" },
  { code: "th", label: "Thai" },
  { code: "he", label: "Hebrew" },
  { code: "el", label: "Greek" },
];

const CATEGORIES = [
  { id: "general", label: "General" },
  { id: "providers", label: "Providers" },
  { id: "hotkeys", label: "Hotkeys" },
  { id: "privacy", label: "Privacy" },
  { id: "sponsor", label: "Sponsor" },
  { id: "about", label: "About" },
];

// Android settings sections (drill-down list). Each row's hint previews what's
// inside so the list reads as a menu, not a wall of controls.
const M_BIRD = {
  general: "general-you",
  providers: "providers-groq",
  overlay: "general-look",
  personalization: "general-dictation",
  privacy: "privacy-now",
  about: "about-help",
};

const M_SECTIONS = [
  { id: "general", label: "General", hint: "Cleanup mode, language, appearance" },
  { id: "providers", label: "Providers", hint: "Groq, other clouds, your own server, models on this phone" },
  { id: "overlay", label: "Overlay", hint: "Dictation bubble opacity and size" },
  { id: "personalization", label: "Personalization", hint: "Your name and cleanup preferences" },
  { id: "privacy", label: "Privacy", hint: "Anonymous usage stats" },
  { id: "about", label: "About", hint: "Updates, help, and version" },
];

/**
 * Settings popup. Mount it once near the root; render is conditional
 * on `open`. The popup owns its own internal category nav (left) +
 * content pane (right). All the actual settings are split across
 * <Pane*> components below.
 */
export default function SettingsView({
  open,
  onClose,
  config,
  updateConfig,
  autostart,
  onAutostartChange,
  autostartError,
  onHideTrayChange,
  // Desktop only — App.jsx's Mode-B auto-update state. Undefined on the
  // Android sheet's own SettingsView instance, which never passes these
  // (checkUpdates already branches to "Open Play Store" there instead).
  stagedUpdate,
  installUpdate,
  installing,
  // Android drill-down nav is lifted to App so the hardware-back handler can
  // step through it. null = the section list; a section id = its detail.
  section: mSection = null,
  onSectionChange: setMSection = () => {},
  // Desktop: ask the popup to open on a given category (e.g. "providers").
  openCategory = null,
  // Opens the same "Write to the developer" dialog as the title bar button.
  onOpenFeedback,
  // Android: jump to the in-app Sponsor page (closes Settings first).
  onOpenSponsor,
  // Android: App owns the unsaved-changes guard so the phone's Back button can
  // ask before leaving Providers; `leaveRequest` ticks up on each such Back.
  guardRef: guardRefProp = null,
  leaveRequest = 0,
}) {
  const [active, setActive] = useState("general");
  useEffect(() => {
    if (open && openCategory) setActive(openCategory);
  }, [open, openCategory]);
  const [draftKey, setDraftKey] = useState(config?.groq_api_key || "");
  const [keyState, setKeyState] = useState("idle");
  const [keyError, setKeyError] = useState("");
  const [recordingHotkeyFor, setRecordingHotkeyFor] = useState(null);
  const [recordingError, setRecordingError] = useState("");
  // Set when the combo just picked is already the other hold-to-talk hotkey
  // (dictation vs command mode). Nothing changes until the person agrees.
  const [hotkeyConflict, setHotkeyConflict] = useState(null);
  const [updateState, setUpdateState] = useState({ state: "idle", message: "" });
  const paneRef = useRef(null);

  // Unsaved edits in a pane (today: Providers) register here. Leaving Settings
  // or switching page then asks once: save, discard, or keep editing.
  const ownGuardRef = useRef(null);
  const guardRef = guardRefProp || ownGuardRef;
  const [leaving, setLeaving] = useState(null); // the action waiting on the answer
  const requestLeave = (action) => {
    if (guardRef.current?.dirty) setLeaving(() => action);
    else action?.();
  };
  const requestLeaveRef = useRef(requestLeave);
  requestLeaveRef.current = requestLeave;
  useEffect(() => {
    if (leaveRequest) requestLeaveRef.current(() => setMSection(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveRequest]);
  const leavingRef = useRef(null);
  leavingRef.current = leaving;
  async function leaveSave() {
    const action = leaving;
    const ok = await guardRef.current?.save();
    setLeaving(null);
    if (ok) action?.();
  }
  function leaveDiscard() {
    const action = leaving;
    setLeaving(null);
    guardRef.current = null;
    action?.();
  }

  // Keep the draft key in sync if the config changes externally (e.g.,
  // the user just finished onboarding and the api key is now set).
  useEffect(() => {
    if (open) setDraftKey(config?.groq_api_key || "");
  }, [open, config?.groq_api_key]);

  // Reset the scroll position when the user switches categories so the
  // new content always starts from the top.
  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [active]);

  // ESC closes the popup. Capture phase + stopImmediatePropagation so
  // the global "ESC hides the window" handler in App.jsx doesn't fire
  // through. Skip when the user is recording a hotkey — that flow has
  // its own ESC-to-cancel handler, also in capture phase.
  useEffect(() => {
    if (!open) return;
    function onKey(e) {
      if (e.key !== "Escape") return;
      if (recordingHotkeyFor) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const microphone = document.querySelector(".mic-chooser[open]");
      if (microphone) {
        microphone.close();
        return;
      }
      // With the unsaved-changes prompt open, Escape means "keep editing".
      if (leavingRef.current) setLeaving(null);
      else requestLeaveRef.current(onClose);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose, recordingHotkeyFor]);

  // Hotkey recording. Captures any key combo (incl. modifier-only chords
  // like Ctrl+Win) and writes it to either hotkey or polish_hotkey based
  // on which row called us.
  //
  // State machine, why it's not "just read e.code on keydown":
  //   * Modifier-only chords (Ctrl+Win, Alt+Win) have NO non-modifier
  //     key. To record one we have to watch the sequence — track which
  //     modifiers were held at peak, then commit on the final release
  //     IF the user never pressed a non-modifier in between.
  //   * Unrecognized keys (PrintScreen, ScrollLock, Eject, etc.) used
  //     to silently abort the recording, leaving the user thinking
  //     the feature was broken. Now we keep recording and surface the
  //     unsupported-key message inline.
  //   * Accidental single-modifier taps (the user hits Ctrl, thinks,
  //     then lifts) reset the peak instead of committing — committing
  //     a one-modifier chord would register a hotkey that triggers on
  //     every plain Ctrl press, which is unusable.
  useEffect(() => {
    if (!recordingHotkeyFor) return;
    setRecordingError("");
    // Peak modifier set (high-water mark; never decreases until the
    // sequence resets after a stray single-mod tap).
    let peak = { ctrl: false, shift: false, alt: false, meta: false };
    let nonModPressed = false;

    const reset = () => {
      peak = { ctrl: false, shift: false, alt: false, meta: false };
      nonModPressed = false;
    };

    const commit = (combo) => {
      const field =
        recordingHotkeyFor === "polish" ? "polish_hotkey" : recordingHotkeyFor === "command" ? "command_hotkey" : "hotkey";
      const offerSwap = (otherField, otherCombo) => {
        // The other hotkey would be left without a combo, so offer to give it
        // the one this is leaving. Never done without asking.
        setHotkeyConflict({ field, combo, otherField, otherCombo });
        setRecordingHotkeyFor(null);
        setRecordingError("");
      };
      if (recordingHotkeyFor === "polish" && IS_LINUX && ["Ctrl", "Shift", "Alt", "Win"].includes(combo.split("+").pop())) {
        setRecordingError(`Polish needs a key as well, for example ${DEFAULT_POLISH_HOTKEY}.`);
        reset();
        return;
      }
      if (recordingHotkeyFor === "command") {
        // A modifier-only chord (Alt+Win) works on Windows and macOS. On Linux
        // the hotkey needs a real key.
        const parts = combo.split("+");
        if (IS_LINUX && ["Ctrl", "Shift", "Alt", "Win"].includes(parts[parts.length - 1])) {
          setRecordingError("Command mode needs a key as well, for example Shift+Alt+C.");
          reset();
          return;
        }
        if (sameCombo(combo, config.polish_hotkey || DEFAULT_POLISH_HOTKEY)) {
          setRecordingError("That combination is already used for polish dictation. Pick another.");
          reset();
          return;
        }
        if (sameCombo(combo, config.hotkey)) {
          offerSwap("hotkey", commandHotkeyOf(config));
          return;
        }
      } else if (field === "hotkey" && commandModeOn(config) && sameCombo(combo, commandHotkeyOf(config))) {
        offerSwap("command_hotkey", config.hotkey);
        return;
      } else if (commandModeOn(config) && sameCombo(combo, commandHotkeyOf(config))) {
        setRecordingError("That combination is used for command mode. Pick another.");
        reset();
        return;
      }
      setHotkeyConflict(null);
      updateConfig({ ...config, [field]: combo });
      setRecordingHotkeyFor(null);
      setRecordingError("");
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        setRecordingHotkeyFor(null);
        setRecordingError("");
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();

      // Update high-water mark with the modifier state seen during
      // this event. Modifier keys themselves also set their flag on
      // e.<mod>Key during their own keydown.
      peak = {
        ctrl: e.ctrlKey || peak.ctrl,
        shift: e.shiftKey || peak.shift,
        alt: e.altKey || peak.alt,
        meta: e.metaKey || peak.meta,
      };

      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) {
        // Pure modifier press — wait for either a non-modifier press
        // (regular combo) or the final release (modifier-only chord).
        return;
      }

      nonModPressed = true;
      const k = domKeyToName(e.code);
      if (!k) {
        setRecordingError(
          `"${e.key || e.code}" isn't supported as a hotkey. Try a letter, digit, function key, arrow, or punctuation.`,
        );
        return;
      }
      const parts = [];
      if (peak.ctrl) parts.push("Ctrl");
      if (peak.shift) parts.push("Shift");
      if (peak.alt) parts.push("Alt");
      if (peak.meta) parts.push("Win");
      parts.push(k);
      commit(parts.join("+"));
    };

    const onKeyUp = (e) => {
      // If a non-modifier was pressed during this sequence, the combo
      // was already committed on keydown — ignore the trailing release.
      if (nonModPressed) return;
      // Only meaningful when all modifiers have just been released.
      const stillHeld = e.ctrlKey || e.shiftKey || e.altKey || e.metaKey;
      if (stillHeld) return;
      const count =
        (peak.ctrl ? 1 : 0) +
        (peak.shift ? 1 : 0) +
        (peak.alt ? 1 : 0) +
        (peak.meta ? 1 : 0);
      if (count < 2) {
        // Stray single-modifier tap — treat as noise and rearm so the
        // user can keep trying without re-clicking "Change".
        reset();
        return;
      }
      const parts = [];
      if (peak.ctrl) parts.push("Ctrl");
      if (peak.shift) parts.push("Shift");
      if (peak.alt) parts.push("Alt");
      if (peak.meta) parts.push("Win");
      commit(parts.join("+"));
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [recordingHotkeyFor, config, updateConfig]);

  if (!open || !config) return null;

  const hasKey = config.groq_api_key && config.groq_api_key.trim().length > 0;

  async function saveKey() {
    setKeyState("checking");
    setKeyError("");
    try {
      await invoke("validate_api_key", { apiKey: draftKey });
      await updateConfig({ ...config, groq_api_key: draftKey.trim() });
      setKeyState("valid");
    } catch (e) {
      setKeyState("invalid");
      setKeyError(String(e));
    }
  }

  // Removing the key switches Groq off for cleanup (words are typed as spoken)
  // and for transcription, so it's only offered when something else is set to
  // transcribe; the page explains why when it isn't.
  async function removeKey() {
    await updateConfig({ ...config, groq_api_key: "" });
    setDraftKey("");
    setKeyState("idle");
    setKeyError("");
  }

  // Android has no keyless way to ask "is there a newer version on Play"
  // (that needs the Google Play Developer API — real infra Bulbul doesn't
  // have), and unlike desktop's GitHub-release channel, Play already
  // manages its own update rollout and notifications independently of the
  // app. So there's nothing to "check" here on Android — just open
  // Bulbul's Play listing, where Play's own UI accurately shows
  // Update/Open. This also fixes what used to be actively wrong: the old
  // GitHub-based check pointed at a DIFFERENT package (GitHub ships
  // com.bulbul.app; the Play build is xyz.bulbultypes.app), so a Play
  // user "updating" that way would have tried to sideload a different app.
  async function checkUpdates() {
    if (IS_ANDROID) {
      openUrl(PLAY_STORE_URL).catch(() => {});
      return;
    }
    setUpdateState({ state: "checking", message: "" });
    try {
      // A truthy result means check_for_updates has already downloaded and
      // staged it (see desktop.rs) — App.jsx's own "update-staged" listener
      // picks up stagedUpdate from here, which is what actually flips this
      // pane's button to "Install & restart" (see PaneAbout's `ready`).
      // Nothing to show locally in that case — reset back to idle rather
      // than tracking a redundant "available" state nothing renders.
      const result = await invoke("check_for_updates");
      setUpdateState(result ? { state: "idle", message: "" } : { state: "uptodate", message: "You're on the latest version." });
    } catch (e) {
      setUpdateState({ state: "error", message: String(e) });
    }
  }

  // Android: Settings is a full-screen page (not a centered popup) that opens
  // to a LIST of sections; tapping one drills into just that section's
  // controls, so the user isn't hit with every option at once. Hotkeys
  // becomes Overlay (opacity + size); Startup is dropped (autostart/tray/
  // open-on-launch are all desktop-only — Android restarts the accessibility
  // service on boot on its own).
  if (IS_ANDROID) {
    const current = M_SECTIONS.find((s) => s.id === mSection) || null;

    const renderPane = (id) => {
      switch (id) {
        case "general":
          return <PaneGeneral config={config} updateConfig={updateConfig} />;
        case "providers":
          return (
            <ProviderSetupPane
              config={config}
              updateConfig={updateConfig}
              guardRef={guardRef}
              groq={{ hasKey, draftKey, setDraftKey, saveKey, removeKey, canRemove: config.stt_provider !== "groq", keyState, keyError, setKeyState }}
            />
          );
        case "overlay":
          return <PaneOverlay config={config} updateConfig={updateConfig} />;
        case "personalization":
          return <PanePersonalization config={config} updateConfig={updateConfig} />;
        case "privacy":
          return <PanePrivacy config={config} updateConfig={updateConfig} onOpenProviders={() => requestLeave(() => setMSection("providers"))} />;
        case "about":
          return (
            <PaneAboutAndroid
              checkUpdates={checkUpdates}
              onResetSetup={() => updateConfig({ ...config, onboarding_completed: false })}
              onOpenFeedback={onOpenFeedback}
              onOpenSponsor={onOpenSponsor}
            />
          );
        default:
          return null;
      }
    };

    return createPortal(
      <div className="m-settings-page" role="dialog" aria-modal="true" aria-label="Settings">
        <header className="m-settings-head">
          <button
            type="button"
            className="m-icon-btn"
            onClick={() => (current ? requestLeave(() => setMSection(null)) : onClose())}
            aria-label="Back"
          >
            <BackIcon />
          </button>
          <span className="m-settings-title">{current ? current.label : "Settings"}</span>
          <MobileBird pose={current ? M_BIRD[current.id] : "general-startup"} className="m-settings-bird" />
        </header>
        {current ? (
          <div className="m-settings-scroll">
            <div className="m-settings-section-body settings-modal">{renderPane(current.id)}</div>
          </div>
        ) : (
          <div className="m-settings-list">
            {M_SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                className="m-settings-row"
                onClick={() => setMSection(s.id)}
              >
                <span className="m-settings-row-icon"><CategoryIcon id={s.id} /></span>
                <span className="m-settings-row-text">
                  <span className="m-settings-row-label">{s.label}</span>
                  <span className="m-settings-row-hint">{s.hint}</span>
                </span>
                <span className="m-settings-row-chev"><ChevronIcon /></span>
              </button>
            ))}
            <div className="m-settings-foot" aria-hidden>
              <img src={settingsFootBird} alt="" draggable={false} />
              <span>Bulbul 1.3.0</span>
            </div>
          </div>
        )}
        {leaving && (
          <div className="settings-leave-scrim">
            <div className="settings-leave-card" role="alertdialog" aria-modal="true" aria-labelledby="settings-leave-title">
              <h2 id="settings-leave-title">Save your changes?</h2>
              <p>You changed your providers and haven't saved yet.</p>
              <div className="settings-leave-actions">
                <button type="button" onClick={() => setLeaving(null)}>Keep editing</button>
                <button type="button" onClick={leaveDiscard}>Discard</button>
                <button type="button" className="primary" onClick={leaveSave}>Save</button>
              </div>
            </div>
          </div>
        )}
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="settings-backdrop"
      onMouseDown={(e) => {
        // Click on the dim area outside the modal closes — but only
        // when the click originated AND released on the backdrop, so a
        // drag-select that ends outside doesn't accidentally close.
        if (e.target === e.currentTarget) requestLeave(onClose);
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
    >
      <div className="settings-modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="settings-modal-header">
          <h1 className="settings-modal-title">Settings</h1>
          <button
            type="button"
            className="settings-modal-close"
            onClick={() => requestLeave(onClose)}
            aria-label="Close settings"
          >
            <CloseIcon />
          </button>
        </header>
        <div className="settings-modal-body">
          <aside className="settings-modal-nav">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`settings-nav-item ${active === c.id ? "active" : ""}`}
                onClick={() => {
                  if (c.id !== active) requestLeave(() => setActive(c.id));
                }}
              >
                <span className="settings-nav-icon"><CategoryIcon id={c.id} /></span>
                <span className="settings-nav-label">{c.label}</span>
              </button>
            ))}
            <Mascot scope="settings" />
          </aside>
          <main className="settings-modal-pane" ref={paneRef}>
            {active === "general" && (
              <>
                <PaneHeader
                  title="General"
                  lede="How Bulbul cleans up your words, how it looks, and how it starts."
                />
                <Tabs
                  mascot="general"
                  label="General settings"
                  items={[
                    { id: "dictation", label: "Dictation", node: <GeneralDictation config={config} updateConfig={updateConfig} /> },
                    { id: "look", label: "Look and feel", node: <GeneralLook config={config} updateConfig={updateConfig} /> },
                    { id: "you", label: "About you", node: <PanePersonalization config={config} updateConfig={updateConfig} /> },
                    {
                      id: "startup",
                      label: "Startup and tray",
                      node: (
                        <PaneStartup
                          config={config}
                          updateConfig={updateConfig}
                          autostart={autostart}
                          onAutostartChange={onAutostartChange}
                          autostartError={autostartError}
                          onHideTrayChange={onHideTrayChange}
                        />
                      ),
                    },
                  ]}
                />
              </>
            )}
            {active === "providers" && (
              <ProviderSetupPane
                config={config}
                updateConfig={updateConfig}
                guardRef={guardRef}
                groq={{ hasKey, draftKey, setDraftKey, saveKey, removeKey, canRemove: config.stt_provider !== "groq", keyState, keyError, setKeyState }}
              />
            )}
            {active === "hotkeys" && (
              <PaneHotkeys
                config={config}
                updateConfig={updateConfig}
                recordingHotkeyFor={recordingHotkeyFor}
                setRecordingHotkeyFor={setRecordingHotkeyFor}
                recordingError={recordingError}
                clearRecordingError={() => setRecordingError("")}
                hotkeyConflict={hotkeyConflict}
                setHotkeyConflict={setHotkeyConflict}
              />
            )}
            {active === "privacy" && (
              <PanePrivacy config={config} updateConfig={updateConfig} onOpenProviders={() => requestLeave(() => setActive("providers"))} />
            )}
            {active === "sponsor" && <SponsorView compact />}
            {active === "about" && (
              <PaneAbout
                checkUpdates={checkUpdates}
                updateState={updateState}
                onResetSetup={() => updateConfig({ ...config, onboarding_completed: false })}
                onOpenFeedback={onOpenFeedback}
                onOpenSponsor={() => requestLeave(() => setActive("sponsor"))}
                stagedUpdate={stagedUpdate}
                installUpdate={installUpdate}
                installing={installing}
              />
            )}
          </main>
        </div>
        {leaving && (
          <div className="settings-leave-scrim" onMouseDown={(e) => e.stopPropagation()}>
            <div className="settings-leave-card" role="alertdialog" aria-modal="true" aria-labelledby="settings-leave-title">
              <h2 id="settings-leave-title">Save your changes?</h2>
              <p>You changed your providers and haven't saved yet.</p>
              <div className="settings-leave-actions">
                <button type="button" onClick={() => setLeaving(null)}>Keep editing</button>
                <button type="button" onClick={leaveDiscard}>Discard</button>
                <button type="button" className="primary" onClick={leaveSave}>Save</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

// ─────────────── Panes ───────────────

// Combobox expects {code, label}; MODES uses {value, label} so we
// rename inline. Cheap and avoids changing MODES, which is read by
// other places that key on `value`.
const MODE_OPTIONS = MODES.map((m) => ({ code: m.value, label: m.label }));

// Android shows these two back to back; the desktop Settings window puts each
// on its own tab.
function PaneGeneral({ config, updateConfig }) {
  return (
    <>
      <GeneralDictation config={config} updateConfig={updateConfig} />
      <GeneralLook config={config} updateConfig={updateConfig} />
    </>
  );
}

// One spoken sentence, shown the way each cleanup mode would type it. Struck
// words are dropped, teal ones are added.
const CLEANUP_SAID = "um so basically I think we should uh move the meeting to Thursday no wait Friday";
const CLEANUP_DIFF = {
  raw: [["keep", "Um, so basically I think we should, uh, move the meeting to Thursday, no wait, Friday."]],
  clean: [
    ["cut", "Um, "],
    ["keep", "So basically, I think we should "],
    ["cut", "uh, "],
    ["keep", "move the meeting to Thursday, no wait, Friday."],
  ],
  polished: [
    ["cut", "Um, so basically I think we should, uh, "],
    ["add", "Let\u2019s "],
    ["keep", "move the meeting to "],
    ["cut", "Thursday, no wait, "],
    ["keep", "Friday."],
  ],
};

// The grammar switch only exists in Clean: Raw keeps what was said and Polished
// already rewrites. With it on, the preview swaps to a sentence with real
// grammar slips so the difference is visible.
const GRAMMAR_SAID = "um so he don't know we was moving the meeting to Friday";
const GRAMMAR_DIFF = [
  ["cut", "Um, "],
  ["keep", "So he "],
  ["cut", "don\u2019t"],
  ["add", "doesn\u2019t"],
  ["keep", " know we "],
  ["cut", "was"],
  ["add", "were"],
  ["keep", " moving the meeting to Friday."],
];

function GeneralDictation({ config, updateConfig }) {
  const mode = config.mode || "clean";
  const activeMode = MODES.find((m) => m.value === mode) || MODES[1];
  const grammarOn = mode === "clean" && config.grammar_fix === true;
  const diffSaid = grammarOn ? GRAMMAR_SAID : CLEANUP_SAID;
  const diffRows = grammarOn ? GRAMMAR_DIFF : CLEANUP_DIFF[mode];
  return (
    <>
      <Group title="Dictation">
      {IS_ANDROID ? (
        <Row title="Cleanup mode" hint={activeMode.hint} field>
          <Combobox
            value={mode}
            options={MODE_OPTIONS}
            onChange={(v) => updateConfig({ ...config, mode: v })}
            width={240}
            ariaLabel="Cleanup mode"
          />
        </Row>
      ) : (
      <Row title="Cleanup mode" hint={activeMode.hint.replace(/ Default\.$/, "")} stack>
        <div className="sk-seg">
          <div className="segmented" role="radiogroup" aria-label="Cleanup mode">
            {MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={mode === m.value}
                className={`segmented-btn ${mode === m.value ? "selected" : ""}`}
                onClick={() => updateConfig({ ...config, mode: m.value })}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <div className="sk-diff" aria-live="polite">
          <p className="sk-diff-said">You say <i>&ldquo;{diffSaid}&rdquo;</i></p>
          <p className="sk-diff-text">
            {diffRows.map(([k, t], n) => (k === "keep" ? t : <span key={n} className={k}>{t}</span>))}
          </p>
        </div>
      </Row>
      )}
      {mode === "clean" && (
        <ToggleRow
          title="Fix grammar"
          hint="Also correct plainly wrong grammar, in whichever language you speak. Each language is fixed by its own rules, so English stays English, Spanish stays Spanish and Hinglish stays Hinglish. It never translates, never finishes a sentence for you, and never changes what you meant."
          checked={config.grammar_fix === true}
          onChange={(v) => updateConfig({ ...config, grammar_fix: v })}
        />
      )}
      <Row
        title="Language"
        hint="Auto-detect handles English and Hinglish mid-sentence. Pick Hindi for Devanagari, or any other language you dictate in."
        field
      >
        <Combobox
          value={config.language || "auto"}
          options={LANGUAGES}
          onChange={(v) => updateConfig({ ...config, language: v })}
          width={240}
          ariaLabel="Language"
        />
      </Row>
      <ToggleRow
        title="All lowercase"
        hint="Everything Bulbul types comes out in small letters, with no capitals."
        checked={!!config.lowercase_mode}
        onChange={(v) => updateConfig({ ...config, lowercase_mode: v })}
      />
      </Group>
      {IS_MAC && <MacAudioSettings config={config} updateConfig={updateConfig} />}
    </>
  );
}

function MacAudioSettings({ config, updateConfig }) {
  const [chooserOpen, setChooserOpen] = useState(false);
  const [devices, setDevices] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [testPending, setTestPending] = useState(false);
  const testRequested = useRef(false);
  const chooserRef = useRef(null);
  const mounted = useRef(false);
  const { visibleSelection, available, inputs, otherInputs } = microphoneOptions(devices, config);
  const activeInput = status?.active_device;
  const testing = status?.testing === true;
  const level = status?.level ?? 0;
  const selectedLabel = inputs.find((input) => input.code === visibleSelection)?.label;

  const stopTest = useCallback(() => {
    if (!testRequested.current) return;
    testRequested.current = false;
    setMicTest(false).catch(() => {});
  }, []);

  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    const timers = [];
    function poll(command, update, delay, index) {
      async function refresh() {
        try {
          const value = await invoke(command);
          if (!stopped) update(value);
        } catch (e) {
          if (!stopped) setError(String(e));
        } finally {
          if (!stopped) timers[index] = setTimeout(refresh, delay);
        }
      }
      refresh();
    }
    if (chooserOpen) {
      poll("mac_audio_status", setStatus, 300, 0);
      poll("mac_audio_inputs", setDevices, 2000, 1);
    } else {
      invoke("mac_audio_inputs").then(devices => {
        if (!stopped) setDevices(devices);
      }).catch(() => {});
    }
    window.addEventListener("blur", stopTest);
    return () => {
      stopped = true;
      mounted.current = false;
      timers.forEach(clearTimeout);
      window.removeEventListener("blur", stopTest);
      stopTest();
    };
  }, [chooserOpen, stopTest]);

  async function run(action) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      if (mounted.current) setError(String(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function selectInput(input) {
    run(async () => {
      if (testRequested.current || testing) {
        await setMicTest(false);
        testRequested.current = false;
      }
      await updateConfig({ ...config, input_device: input });
    });
  }

  async function toggleTest() {
    const enabled = !testing;
    testRequested.current = enabled;
    setError("");
    setTestPending(true);
    try {
      await setMicTest(enabled);
      if (mounted.current) setStatus(await invoke("mac_audio_status"));
    } catch (e) {
      if (mounted.current) setError(String(e));
    } finally {
      if (mounted.current) setTestPending(false);
    }
  }

  function renderInput({ code, label, detail }) {
    return (
      <label className="mic-chooser-option" key={code}>
        <input
          type="radio"
          name="mac-microphone"
          checked={code === visibleSelection}
          onChange={() => selectInput(code)}
        />
        <span className="mic-chooser-option-text">
          <span>{label}</span>
          {detail && <small>{detail}</small>}
        </span>
      </label>
    );
  }

  return (
    <Group title="Microphone">
      <Row title="Input device" hint={selectedLabel}>
        <button
          type="button"
          disabled={busy}
          aria-haspopup="dialog"
          onClick={() => {
            setError("");
            chooserRef.current.showModal();
            setChooserOpen(true);
          }}
        >
          Change…
        </button>
      </Row>
      <dialog
        ref={chooserRef}
        className="mic-chooser"
        aria-labelledby="mic-chooser-title"
        onClose={() => {
          stopTest();
          setChooserOpen(false);
          setStatus(null);
        }}
      >
        <header className="mic-chooser-header">
          <h2 id="mic-chooser-title">Microphone</h2>
          <button type="button" aria-label="Close microphone chooser" onClick={() => chooserRef.current?.close()}>
            <CloseIcon />
          </button>
        </header>
        <fieldset className="mic-chooser-options" aria-label="Microphone for dictation" disabled={busy || testPending}>
          {inputs.map(renderInput)}
          {otherInputs.length > 0 && (
            <details className="mic-chooser-other">
              <summary>Other devices ({otherInputs.length})</summary>
              {otherInputs.map(({ name }) => renderInput({ code: name, label: name, detail: "Virtual input" }))}
            </details>
          )}
        </fieldset>
        <div className="mic-chooser-preview">
          <div className="mic-chooser-preview-info">
            <span>{activeInput ? `Active input: ${activeInput}` : "Input level"}</span>
            <button type="button" disabled={busy || testPending} aria-pressed={testing} onClick={toggleTest}>
              {testing ? "Stop test" : "Test mic"}
            </button>
          </div>
          <MicrophoneMeter level={level} />
          {!available && activeInput && <p className="small">Using the system input while the selected microphone is unavailable.</p>}
          {error && <p className="err small" role="alert">{error}</p>}
        </div>
      </dialog>
    </Group>
  );
}

function GeneralLook({ config, updateConfig }) {
  const activeTheme = config.theme || "light";
  const activePosition = config.overlay_position || "bottom-center";
  return (
    <>
      <Group title="Look and feel">
      {IS_ANDROID && (
        <ToggleRow
          title="Command mode"
          hint="Double-tap the bubble, say what you want, then tap once to run it. With text selected it rewrites the selection (“make this friendlier”, “translate to Hindi”). With nothing selected it writes what you ask at the cursor. Needs your Groq key; the selected text and your instruction go to Groq."
          checked={config.command_mode_enabled !== false}
          onChange={(v) => updateConfig({ ...config, command_mode_enabled: v })}
        />
      )}
      <Row title="Appearance" hint={THEME_FOLLOW_HINT} field>
        <div className="segmented">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              className={`segmented-btn ${activeTheme === t.value ? "selected" : ""}`}
              onClick={() => {
                applyTheme(t.value);
                updateConfig({ ...config, theme: t.value });
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </Row>
      {IS_ANDROID ? (
        <ToggleRow
          title="Themed icons"
          hint="Colourful clay icons instead of the plain line ones."
          checked={!config.plain_icons}
          onChange={(v) => updateConfig({ ...config, plain_icons: !v })}
        />
      ) : (
        <ToggleRow
          title="Themed icons"
          hint="Colourful clay icons instead of the plain line ones."
          checked={!!config.themed_icons}
          onChange={(v) => updateConfig({ ...config, themed_icons: v })}
        />
      )}
      {!IS_ANDROID && (
        <Row title="Pill position" hint="Halfway down the left or right edge, or centred along the bottom. You can also drag the pill there." stack>
          <div className="sk-screen" role="radiogroup" aria-label="Pill position">
            {OVERLAY_POSITIONS.map((p) => (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={activePosition === p.value}
                aria-label={p.label}
                title={p.label}
                className={`sk-dock ${p.value}`}
                onClick={() => updateConfig({ ...config, overlay_position: p.value })}
              />
            ))}
            <span className="sk-pill" data-pos={activePosition} aria-hidden />
          </div>
        </Row>
      )}
      {!IS_ANDROID && (
        <Row
          title="Buttons on the pill"
          hint="Shown beside the pill when you hover it. Turn off the ones you don't use."
          stack
        >
          <div className="sk-chips">
            {PILL_BUTTONS.map((b) => {
              const on = config[b.key] !== false;
              return (
                <button
                  key={b.key}
                  type="button"
                  role="switch"
                  aria-checked={on}
                  title={b.tip}
                  className={`sk-chip ${on ? "on" : ""}`}
                  onClick={() => updateConfig({ ...config, [b.key]: !on })}
                >
                  {b.label}
                </button>
              );
            })}
          </div>
        </Row>
      )}
      </Group>
    </>
  );
}

function PaneHotkeys({
  config,
  updateConfig,
  recordingHotkeyFor,
  setRecordingHotkeyFor,
  recordingError,
  clearRecordingError,
  hotkeyConflict,
  setHotkeyConflict,
}) {
  const startRecording = (which) => {
    clearRecordingError?.();
    setHotkeyConflict(null);
    setRecordingHotkeyFor(which);
  };
  const cancelRecording = () => {
    clearRecordingError?.();
    setRecordingHotkeyFor(null);
  };
  // Shown under the row being changed when its new combo is the other
  // hold-to-talk hotkey's. "Swap them" gives that one the combo this is leaving.
  const conflictFor = (field) => {
    if (!hotkeyConflict || hotkeyConflict.field !== field) return null;
    const label = (c) => formatHotkey(c).join(" + ");
    const [mine, theirs] =
      field === "hotkey" ? ["dictation", "Command mode"] : ["Command mode", "dictation"];
    return (
      <HotkeyConflict
        message={`${label(hotkeyConflict.combo)} is already ${theirs === "dictation" ? "your dictation hotkey" : "the Command mode hotkey"}. Use it for ${mine}, and move ${theirs} to ${label(hotkeyConflict.otherCombo)}?`}
        onSwap={() => {
          updateConfig({
            ...config,
            [hotkeyConflict.field]: hotkeyConflict.combo,
            [hotkeyConflict.otherField]: hotkeyConflict.otherCombo,
          });
          setHotkeyConflict(null);
        }}
        onCancel={() => setHotkeyConflict(null)}
      />
    );
  };
  // macOS only: Mouse mode's event tap needs a system permission nothing
  // else in Bulbul asks for (the hotkeys poll key state, the overlay polls
  // the cursor — neither is gated). Without it the tap never installs and
  // Mouse mode is silently inert while its toggle still reads "on". Poll
  // on roughly the same cadence the backend retries the tap, so this
  // clears itself once the grant lands instead of going stale until
  // Settings is reopened.
  const [mouseModeOk, setMouseModeOk] = useState(true);
  const [commandMouseError, setCommandMouseError] = useState("");
  useEffect(() => {
    if (!IS_MAC) return;
    let active = true;
    const check = () => {
      invoke("mouse_mode_available")
        .then((ok) => {
          if (active) setMouseModeOk(ok);
        })
        .catch(() => {});
    };
    check();
    const id = setInterval(check, 4000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
  const holdKeys = formatHotkey(config.hotkey).join(" + ");
  return (
    <>
      <PaneHeader
        title="Hotkeys"
        lede="Start dictating with a hotkey, one tap, or your mouse. Turn on whichever suits how you work."
      />
      <Tabs
        mascot="hotkeys"
        label="Hotkey settings"
        items={[
          {
            id: "start",
            label: "Start dictating",
            node: (
              <>
      <Group title="How you start dictating">
        <Method icon="hold" title="Hold a hotkey" hint="Hold to speak, let go to finish." locked>
          <HotkeyControl
            combo={config.hotkey}
            isRecording={recordingHotkeyFor === "dictation"}
            error={recordingHotkeyFor === "dictation" ? recordingError : ""}
            onStart={() => startRecording("dictation")}
            onCancel={cancelRecording}
          />
          {conflictFor("hotkey")}
        </Method>
        <Method
          icon="tap"
          title="Tap to talk"
          hint={`Tap ${holdKeys} once to start and again to stop. Easier for long dictation.`}
          on={!!config.tap_to_talk}
          onToggle={(v) => updateConfig({ ...config, tap_to_talk: v })}
        />
        <Method
          icon="mouse"
          title="Mouse mode"
          hint="Click a mouse button to start and click again to stop. Handy when your hands are on the mouse."
          on={!!config.mouse_mode}
          onToggle={(v) => updateConfig({ ...config, mouse_mode: v })}
        >
          {config.mouse_mode && (
            <div className="sk-mouse-pick">
              <span>Button</span>
              <MouseButtonRecorder
                value={config.mouse_button || "middle"}
                onChange={(v) => {
                  if (config.command_mode_enabled !== false && v === config.command_mouse_button) {
                    setCommandMouseError("That button is already used for command mode.");
                    return;
                  }
                  setCommandMouseError("");
                  updateConfig({ ...config, mouse_button: v });
                }}
              />
            </div>
          )}
          {config.mouse_mode && commandMouseError && <p className="err small" role="alert">{commandMouseError}</p>}
          {!mouseModeOk && config.mouse_mode && (
            <p className="err small" role="alert">
              macOS is blocking Mouse mode — it needs permission to watch mouse
              clicks.{" "}
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  invoke("open_mac_settings_pane", { pane: "accessibility" }).catch(() =>
                    invoke("open_mac_settings_pane", { pane: "privacy" }).catch(() => {}),
                  );
                }}
              >
                Open System Settings
              </button>{" "}
              and add Bulbul under Accessibility (and Input Monitoring, if listed).
              It starts working within a few seconds — no restart needed.
            </p>
          )}
        </Method>
      </Group>
      <p className="sk-note">
        Transform shortcuts ({IS_MAC ? <><kbd>⌘1</kbd>…<kbd>⌘6</kbd></> : <><kbd>Alt+1</kbd>…<kbd>Alt+6</kbd></>}) rewrite selected text live. Set them up on the Transforms page.
      </p>
              </>
            ),
          },
          {
            id: "polish",
            label: "Polish",
            node: (
      <Group title="Polish dictation">
        <Row
          title="Hotkey"
          hint="Hold to record. Let go and Bulbul transcribes with Polished mode, which rewrites for clarity before pasting."
          stack
        >
          <HotkeyControl
            combo={config.polish_hotkey || DEFAULT_POLISH_HOTKEY}
            isRecording={recordingHotkeyFor === "polish"}
            error={recordingHotkeyFor === "polish" ? recordingError : ""}
            onStart={() => startRecording("polish")}
            onCancel={cancelRecording}
          />
        </Row>
      </Group>
            ),
          },
          {
            id: "command",
            label: "Command mode",
            node: (
      <Group title="Command mode">
        <ToggleRow
          title="Use command mode"
          hint="Hold, say what you want, let go. With text selected it rewrites it; with nothing selected it writes at the cursor. Your instruction and any selected text go to your cleanup provider."
          checked={config.command_mode_enabled !== false}
          onChange={(v) => updateConfig({ ...config, command_mode_enabled: v })}
        />
        {config.command_mode_enabled !== false && (
          <>
            <Row title="Command hotkey" hint="Hold to speak a command. Let go to run it." stack>
              <HotkeyControl
                combo={commandHotkeyOf(config)}
                isRecording={recordingHotkeyFor === "command"}
                error={recordingHotkeyFor === "command" ? recordingError : ""}
                onStart={() => startRecording("command")}
                onCancel={cancelRecording}
              />
              {conflictFor("command_hotkey")}
            </Row>
            <Row
              title="Command mouse button"
              hint="Optional. Click to start a command, click again to run it. Pick a different button from Mouse mode's."
              stack
            >
              <MouseButtonRecorder
                value={config.command_mouse_button || ""}
                onChange={(v) => {
                  if (config.mouse_mode && v === (config.mouse_button || "middle")) {
                    setCommandMouseError("That button is already used for Mouse mode.");
                    return;
                  }
                  setCommandMouseError("");
                  updateConfig({ ...config, command_mouse_button: v });
                }}
              />
              {config.command_mouse_button && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setCommandMouseError("");
                    updateConfig({ ...config, command_mouse_button: "" });
                  }}
                >
                  Remove
                </button>
              )}
            </Row>
          </>
        )}
      </Group>
            ),
          },
        ]}
      />
    </>
  );
}

// Android-only. The floating dictation bubble's look: how see-through it is
// and how big. Both persist to config.json; the Kotlin foreground service
// reads them the next time it draws the bubble.
const SNOOZE_OPTIONS = [
  { label: "30m", mins: 30 },
  { label: "1h", mins: 60 },
  { label: "2h", mins: 120 },
  { label: "4h", mins: 240 },
];

function PaneOverlay({ config, updateConfig }) {
  const opacityPct = Math.round((config.overlay_opacity ?? 0.65) * 100);
  const size = config.overlay_size ?? 52;
  const snoozeMins = config.overlay_snooze_minutes ?? 60;

  // Snooze deadline lives in overlay.json (native writes it on drag-snooze),
  // read here so we can show status + offer an immediate resume.
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  useEffect(() => {
    invoke("get_overlay_snoozed_until").then(setSnoozedUntil).catch(() => {});
  }, []);
  const isSnoozed = snoozedUntil > Math.floor(Date.now() / 1000);

  async function resumeOverlay() {
    try {
      await invoke("resume_overlay");
      setSnoozedUntil(0);
    } catch (e) {
      console.error("resume_overlay failed", e);
    }
  }

  return (
    <>
      <Row
        title="Bubble opacity"
        hint="How see-through the floating dictation bubble is."
        stack
      >
        <div className="settings-slider">
          <input
            type="range"
            min="30"
            max="100"
            step="5"
            value={opacityPct}
            onChange={(e) =>
              updateConfig({ ...config, overlay_opacity: Number(e.target.value) / 100 })
            }
            aria-label="Bubble opacity"
          />
          <span className="settings-slider-val">{opacityPct}%</span>
        </div>
      </Row>
      <Row title="Bubble size" hint="Diameter of the floating dictation bubble." stack>
        <div className="settings-slider">
          <input
            type="range"
            min="44"
            max="96"
            step="4"
            value={size}
            onChange={(e) => updateConfig({ ...config, overlay_size: Number(e.target.value) })}
            aria-label="Bubble size"
          />
          <span className="settings-slider-val">{size}px</span>
        </div>
      </Row>
      <Row
        title="Snooze duration"
        hint="Drag the bubble down onto the snooze circle to hide it for this long."
        stack
      >
        <div className="settings-segment">
          {SNOOZE_OPTIONS.map((o) => (
            <button
              key={o.mins}
              type="button"
              className={`settings-seg-btn ${snoozeMins === o.mins ? "active" : ""}`}
              onClick={() => updateConfig({ ...config, overlay_snooze_minutes: o.mins })}
            >
              {o.label}
            </button>
          ))}
        </div>
      </Row>
      <Row
        title="Overlay status"
        hint="Resume the bubble immediately instead of waiting for a snooze to end."
        stack
      >
        <div className="settings-resume">
          <span className="muted small">
            {isSnoozed
              ? `Snoozed until ${new Date(snoozedUntil * 1000).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}`
              : "Overlay is active."}
          </span>
          <button
            type="button"
            className="primary"
            onClick={resumeOverlay}
            disabled={!isSnoozed}
          >
            Resume now
          </button>
        </div>
      </Row>
      <p className="muted small settings-note">
        Changes take effect the next time the bubble appears.
      </p>
    </>
  );
}

function PanePersonalization({ config, updateConfig }) {
  const [learned, setLearned] = useState(null);
  useEffect(() => {
    if (IS_ANDROID) return;
    invoke("list_corrections").then((r) => setLearned(Array.isArray(r) ? r.length : null)).catch(() => {});
  }, []);
  const name = (config.display_name || "").trim();
  const h = new Date().getHours();
  const hello = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  return (
    <>
      {!IS_ANDROID && (
        <div className="sk-hello" aria-live="polite">
          <p className="sk-hello-line">{hello}{name ? <>, <em>{name}</em></> : ""}</p>
          <p className="sk-hello-sub">{name ? "This is how Bulbul greets you and signs your Compose drafts. It never leaves your computer." : "Add your first name and Bulbul will greet you with it. It never leaves your computer."}</p>
        </div>
      )}
    <Group title="About you">
      <Row
        title="Your name"
        hint={`Used to greet you on the home page and sign Compose drafts. Stays on ${YOUR_DEVICE} — never sent anywhere.`}
        field
      >
        <input
          type="text"
          className="settings-text-input"
          value={config.display_name || ""}
          placeholder="First name"
          maxLength={48}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => updateConfig({ ...config, display_name: e.target.value })}
          onBlur={(e) => updateConfig({ ...config, display_name: e.target.value.trim() })}
        />
      </Row>
      <ToggleRow
        title="Personalize cleanup from past dictations"
        hint="Show the model recent examples from the same app. Adds ~150 tokens per dictation."
        checked={config.personalize_cleanup === true}
        onChange={(v) => updateConfig({ ...config, personalize_cleanup: v })}
      />
      {IS_ANDROID && (
        <ToggleRow
          title="Also copy to clipboard"
          hint="Every dictation is copied too, so it is one paste away if it landed in the wrong place. It replaces whatever you had copied."
          checked={config.copy_result_to_clipboard === true}
          onChange={(v) => updateConfig({ ...config, copy_result_to_clipboard: v })}
        />
      )}
      <ToggleRow
        title="Learn from my corrections"
        hint={`When you edit what Bulbul typed, it remembers and applies the same fix next time. Password fields are always skipped.${learned ? ` ${learned >= 100 ? "100+" : learned} learned so far.` : ""}`}
        checked={config.learn_corrections !== false}
        onChange={(v) => updateConfig({ ...config, learn_corrections: v })}
      />
    </Group>
    </>
  );
}

function PaneStartup({ config, updateConfig, autostart, onAutostartChange, autostartError, onHideTrayChange }) {
  return (
    <Group title="Startup and tray">
      <ToggleRow
        title={AUTOSTART_LABEL}
        hint="Boots silently in the tray on login."
        checked={autostart}
        onChange={onAutostartChange}
      />
      {autostartError && (
        <p className="err small" role="alert">{autostartError}</p>
      )}
      <ToggleRow
        title="Open this window when Bulbul starts"
        hint="Off, and Bulbul starts quietly in the tray."
        checked={!!config.open_dashboard_on_launch}
        onChange={(v) => updateConfig({ ...config, open_dashboard_on_launch: v })}
      />
      <ToggleRow
        title="Hide tray icon"
        hint={`Bulbul keeps running in the background and your hotkey still works. The pill only appears while you're dictating. ${RELAUNCH_HINT}`}
        checked={!!config.hide_tray}
        onChange={(v) => onHideTrayChange?.(v)}
      />
    </Group>
  );
}

// The one-line answer to "where is my dictation going?" for the setup you have
// right now, including the all-on-device case with no cleanup set.
function privacyNow(config, summary) {
  const local = config.stt_provider === "local";
  const rawMode = config.mode === "raw";
  const providerOff = summary.cleanup.startsWith("Off");
  // Raw mode types the transcript as it came back, so dictation sends no text
  // for cleanup whatever cleanup provider is set.
  const cleanupOff = providerOff || rawMode;
  const hasKey = (config.groq_api_key || "").trim() !== "";
  let head;
  let body;
  if (local && cleanupOff) {
    head = `Everything stays on ${THIS_DEVICE}`;
    body = rawMode
      ? `Your voice is transcribed on ${THIS_DEVICE} and Raw mode skips cleanup, so your words are typed exactly as transcribed. Nothing is sent anywhere.`
      : `Your voice is transcribed on ${THIS_DEVICE} and no cleanup is set, so your words are typed as you said them. Nothing is sent anywhere.`;
  } else if (local) {
    head = `Your audio stays here, your text goes to ${summary.cleanup}`;
    body = `Transcription runs on ${THIS_DEVICE}. Cleanup sends the text it produces to ${summary.cleanup}.`;
  } else if (cleanupOff) {
    head = `Your audio goes to ${summary.transcription}`;
    body = rawMode
      ? "Raw mode skips cleanup, so no text is sent anywhere and your words are typed exactly as transcribed."
      : "No cleanup is set, so no text is sent anywhere and your words are typed as you said them.";
  } else {
    const same = summary.transcription === summary.cleanup;
    head = same
      ? `Your audio and text go to ${summary.transcription}`
      : `Your audio goes to ${summary.transcription}, your text to ${summary.cleanup}`;
    body = same
      ? `${summary.transcription} transcribes what you say, then cleans up the text.`
      : `Transcription sends your audio to ${summary.transcription}. Cleanup sends the text it produces to ${summary.cleanup}.`;
  }
  // Raw mode only skips cleanup of dictation; these still use the cleanup provider.
  if (rawMode && !providerOff) {
    body = `${body} Command mode, Compose and Transforms still send their text to ${summary.cleanup} when you use them.`;
  }
  if (config.stt_provider !== "groq" && config.stt_cloud_fallback && hasKey) {
    body = `${body} If transcription fails, your audio goes to Groq instead, because you turned that backup on.`.trim();
  }
  return { head, body, home: local && cleanupOff, cleanupOff, raw: rawMode && !providerOff };
}

function PanePrivacy({ config, updateConfig, onOpenProviders }) {
  const summary = providerSummary(config);
  const now = privacyNow(config, summary);
  if (IS_ANDROID) {
    // The desktop pane is three tabs, which Android flattens into one long
    // scroll. On a phone: the answer, the route, a one-line promise, the stats
    // switch, and the per-option details folded away until asked for.
    return (
      <div className="m-privacy">
        <div className="sk-now">
          <p className={`sk-now-head ${now.home ? "home" : ""}`}>{now.head}</p>
          {now.body && <p className="sk-now-body">{now.body}</p>}
        </div>
        <div className="sk-route" role="img" aria-label={`${now.head}. ${now.body}`}>
          <div className="sk-stop">
            <span className="k">You speak</span>
            <span className="v">Microphone</span>
            <span className="w">Never saved</span>
          </div>
          <div className={`sk-stop ${config.stt_provider === "local" ? "" : "away"}`}>
            <span className="k">Transcription</span>
            <span className="v">{summary.transcription}</span>
            <span className="w">{config.stt_provider === "local" ? "Stays here" : "Audio goes there"}</span>
          </div>
          <div className={`sk-stop ${now.cleanupOff ? "" : "away"}`}>
            <span className="k">Cleanup</span>
            <span className="v">{now.cleanupOff ? (now.raw ? "Skipped (Raw mode)" : "Off") : summary.cleanup}</span>
            <span className="w">{now.cleanupOff ? "Nothing sent" : "Text goes there"}</span>
          </div>
          <div className="sk-stop">
            <span className="k">Typed</span>
            <span className="v">At your cursor</span>
            <span className="w">On {THIS_DEVICE}</span>
          </div>
        </div>
        {onOpenProviders && (
          <button type="button" className="m-privacy-change" onClick={onOpenProviders}>Change providers</button>
        )}
        <p className="m-privacy-keep">
          <strong>We keep nothing.</strong> Bulbul has no servers that receive your audio or text. Recordings aren't
          saved, and your history, dictionary and settings stay on {THIS_DEVICE}.
        </p>
        <div className="m-privacy-stats">
          <ToggleRow
            title="Share anonymous usage stats"
            hint="Counts and error categories only. Never your words, audio or apps."
            checked={!!config.telemetry_enabled}
            onChange={(v) => updateConfig({ ...config, telemetry_enabled: v })}
          />
        </div>
        <details className="m-privacy-more">
          <summary>How each option treats your data</summary>
          <div className="m-privacy-more-body">
            <p>
              <strong>Groq, the default.</strong> Your audio and text go to Groq using your own key. Groq's docs say API
              data isn't retained or used for training by default, only brief troubleshooting logs (up to 30 days).
              Policies can change.{" "}
              <a
                href="https://groq.com/privacy-policy"
                onClick={(e) => { e.preventDefault(); openUrl("https://groq.com/privacy-policy"); }}
              >
                Read Groq's policy
              </a>
            </p>
            <p>
              <strong>Fully on {THIS_DEVICE}.</strong> Choose an on-device model under Providers and your audio never
              leaves {THIS_DEVICE}. Add a cleanup server on your own network and your text stays home too.
            </p>
            <p>
              <strong>Your own server or another provider.</strong> Your audio and text go only to the address you
              entered, and what it does with them follows its own privacy policy, not ours.
            </p>
          </div>
        </details>
      </div>
    );
  }
  return (
    <>
      <PaneHeader title="Privacy" lede="What leaves your computer, and what doesn't." />
      <Tabs
        mascot="privacy"
        label="Privacy settings"
        items={[
          {
            id: "now",
            label: "Right now",
            node: (
              <Group title="Right now">
                <div className="sk-now">
                  <p className={`sk-now-head ${now.home ? "home" : ""}`}>{now.head}</p>
                  {now.body && <p className="sk-now-body">{now.body}</p>}
                  {onOpenProviders && (
                    <div className="sk-actions sk-now-actions">
                      <button type="button" onClick={onOpenProviders}>Change providers</button>
                    </div>
                  )}
                </div>
                <div className="sk-route" role="img" aria-label={`${now.head}. ${now.body}`}>
                  <div className="sk-stop">
                    <span className="k">You speak</span>
                    <span className="v">Microphone</span>
                    <span className="w">Never saved</span>
                  </div>
                  <div className={`sk-stop ${config.stt_provider === "local" ? "" : "away"}`}>
                    <span className="k">Transcription</span>
                    <span className="v">{summary.transcription}</span>
                    <span className="w">{config.stt_provider === "local" ? "Stays here" : "Audio goes there"}</span>
                  </div>
                  <div className={`sk-stop ${now.cleanupOff ? "" : "away"}`}>
                    <span className="k">Cleanup</span>
                    <span className="v">{now.cleanupOff ? (now.raw ? "Skipped (Raw mode)" : "Off") : summary.cleanup}</span>
                    <span className="w">{now.cleanupOff ? "Nothing sent" : "Text goes there"}</span>
                  </div>
                  <div className="sk-stop">
                    <span className="k">Typed</span>
                    <span className="v">At your cursor</span>
                    <span className="w">On {THIS_DEVICE}</span>
                  </div>
                </div>
              </Group>
            ),
          },
          {
            id: "options",
            label: "Your options",
            node: (
              <Group title="Your options">
                <Row
                  title="With Groq, the default"
                  hint={
                    <>
                      Your audio and text go to Groq using your own key. Groq's docs say API data isn't retained or used for
                      training by default, only brief troubleshooting logs (up to 30 days) that Zero Data Retention switches
                      off. Policies can change.{" "}
                      <a
                        href="https://groq.com/privacy-policy"
                        onClick={(e) => { e.preventDefault(); openUrl("https://groq.com/privacy-policy"); }}
                      >
                        Read Groq's policy
                      </a>
                    </>
                  }
                  stack
                />
                <Row
                  title={`Fully on ${THIS_DEVICE}`}
                  hint={`Choose an on-device model under Providers and your audio never leaves ${THIS_DEVICE}. Add a cleanup server on your own network and your text stays home too.`}
                  stack
                />
                <Row
                  title="Your own server or another provider"
                  hint="Your audio and text go only to the address you entered. Cleanup and command mode send your text, plus any text you've selected and your spoken instruction, to your cleanup provider. What it does with them follows its own privacy policy, not ours."
                  stack
                />
              </Group>
            ),
          },
          {
            id: "keep",
            label: "What we keep",
            node: (
              <Group title="What we keep">
                <Row
                  title="Nothing of what you say or type"
                  hint={`Bulbul has no servers that receive your audio or text, so we never see or store them, whichever option you use. Recordings aren't saved. Your dictation history, dictionary and settings stay on ${THIS_DEVICE}.`}
                  stack
                />
                <ToggleRow
                  title="Share anonymous usage stats"
                  hint="Counts, durations, error categories, mode and language, which transcription option you use, and download outcomes for on-device models. Never your transcripts, audio, dictionary, model files, folder names, or which app you're typing into. On by default."
                  checked={!!config.telemetry_enabled}
                  onChange={(v) => updateConfig({ ...config, telemetry_enabled: v })}
                />
              </Group>
            ),
          },
        ]}
      />
    </>
  );
}

// The phone's About page: the logo and version up top, then one short list
// of things to tap. The desktop pane is two tabs of label, hint and button
// rows, which is far too long to scroll on a phone.
function PaneAboutAndroid({ checkUpdates, onResetSetup, onOpenFeedback, onOpenSponsor }) {
  const [copied, setCopied] = useState(false);
  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText("support@bulbultypes.xyz");
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };
  const rows = [
    onOpenFeedback && { icon: "bubble", title: "Write to the developer", hint: "Ideas, problems, or just a hello", onClick: onOpenFeedback, lead: true },
    { icon: "heart-filled", title: "Sponsor Bulbul", hint: "Free and open source", onClick: onOpenSponsor || (() => openUrl("https://bulbultypes.xyz/sponsor")) },
    { icon: "info", title: "Report a bug", hint: "Open an issue on GitHub", onClick: () => openUrl("https://github.com/codedpool/bulbul/issues/new") },
    { icon: "copy", title: copied ? "Copied" : "Copy support email", hint: "support@bulbultypes.xyz", onClick: copyEmail },
    { icon: "external", title: "Website", hint: "bulbultypes.xyz", onClick: () => openUrl("https://bulbultypes.xyz") },
    { node: <PlayStoreIcon size={26} />, title: "Google Play", hint: "Updates and reviews live on Play", onClick: checkUpdates },
    { icon: "refresh", title: "Run setup again", hint: "Walk through the first-run steps", onClick: onResetSetup },
  ].filter(Boolean);
  return (
    <div className="m-about">
      <div className="m-about-head">
        <img src={bulbulMark} alt="" className="m-about-logo" />
        <div className="m-about-id">
          <div className="m-about-name">Bulbul</div>
          <div className="m-about-ver">Version 1.3.0 &middot; GPL-3.0</div>
        </div>
      </div>
      <ul className="m-about-list">
        {rows.map((r) => (
          <li key={r.title}>
            <button type="button" className={`m-about-row${r.lead ? " lead" : ""}`} onClick={r.onClick}>
              <span className="m-about-ico">{r.node || <Ico name={r.icon} size={28} fallback={null} />}</span>
              <span className="m-about-text">
                <span className="m-about-title">{r.title}</span>
                <span className="m-about-hint">{r.hint}</span>
              </span>
              <span className="m-about-chev"><ChevronIcon /></span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PaneAbout({ checkUpdates, updateState, onResetSetup, onOpenFeedback, onOpenSponsor, stagedUpdate, installUpdate, installing }) {
  const [copied, setCopied] = useState(false);
  const copyEmail = async () => {
    try {
      await navigator.clipboard.writeText("support@bulbultypes.xyz");
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };
  // Once an update is staged — by this same button (check_for_updates now
  // downloads eagerly, not just reports) or by the background watcher
  // finding one first — the button IS the install action, not a second
  // "check again" step. stagedUpdate comes from App.jsx and updates live
  // (the "update-staged" event), so this also reflects the watcher's own
  // finds without the user ever pressing Check for updates.
  const ready = !IS_ANDROID && !!stagedUpdate;
  return (
    <>
      {IS_ANDROID ? (
        <p className="muted small settings-note">Bulbul v1.3.0 &middot; GPL-3.0</p>
      ) : (
      <div className="sk-about">
        <img src={bulbulMark} alt="" />
        <div className="sk-about-text">
          <p className="sk-about-name">Bulbul</p>
          <p className="sk-about-meta">
            Version 1.3.0 &middot; GPL-3.0 &middot; <a
              href="#"
              onClick={(e) => { e.preventDefault(); openUrl("https://bulbultypes.xyz"); }}
            >bulbultypes.xyz</a>
          </p>
        </div>
        <span className={`sk-about-status ${ready ? "ready" : ""}`}>
          {IS_ANDROID
            ? "Updates via Play Store"
            : ready
              ? `v${stagedUpdate} ready`
              : updateState.state === "checking"
                ? "Checking\u2026"
                : updateState.state === "uptodate"
                  ? "Up to date"
                  : "Checks on a schedule"}
        </span>
      </div>
      )}
      <Tabs
        mascot="about"
        label="About Bulbul"
        items={[
          {
            id: "updates",
            label: "Updates and setup",
            node: (
      <Group title="Updates and setup">
      <Row
        title="Updates"
        hint={
          IS_ANDROID
            ? "Play Store keeps Bulbul up to date."
            : ready
              ? "Downloaded. It installs automatically next time Bulbul starts."
              : updateState.state === "error"
                ? <span className="err">{updateState.message}</span>
                : updateState.state === "uptodate" && updateState.message
                  ? updateState.message
                  : "Bulbul checks GitHub releases on a schedule."
        }
      >
        {ready ? (
          <button className="primary sk-help-btn" onClick={installUpdate} disabled={installing}>
            {installing ? "Installing…" : "Install and restart"}
          </button>
        ) : (
          <button className="sk-help-btn" onClick={checkUpdates} disabled={updateState.state === "checking"}>
            {IS_ANDROID
              ? "Open Play Store"
              : updateState.state === "checking"
                ? "Checking…"
                : "Check for updates"}
          </button>
        )}
      </Row>
      <Row title="Setup wizard" hint="Go through the first-run setup again.">
        <button className="sk-help-btn" onClick={onResetSetup}>Re-run setup</button>
      </Row>
      {!IS_ANDROID && (
        <Row title="Get Bulbul for Android" hint="Dictate on your phone too. Free on Google Play.">
          <button className="sk-help-btn sk-play-btn" onClick={() => openUrl(PLAY_STORE_URL).catch(() => {})}>
            <PlayStoreIcon size={16} />
            <span>Google Play</span>
          </button>
        </Row>
      )}
      <Row title="Sponsor" hint="Bulbul is free and open source. Sponsoring helps keep it going.">
        <button className="sk-help-btn" onClick={onOpenSponsor || (() => openUrl("https://bulbultypes.xyz/sponsor"))}>Sponsor Bulbul</button>
      </Row>
      </Group>
            ),
          },
          {
            id: "help",
            label: "Help and support",
            node: (
      <Group title="Help and support">
      {onOpenFeedback && (
        <Row
          title="Write to the developer"
          hint="Ideas, problems, or just a hello. It goes straight to the person who makes Bulbul."
        >
          <button className="primary sk-help-btn" onClick={onOpenFeedback}>
            Write a message
          </button>
        </Row>
      )}
      <Row
        title="Email"
        hint={<span style={{ userSelect: "text" }}>support@bulbultypes.xyz</span>}
      >
        <button className="sk-help-btn" onClick={copyEmail}>
          {copied ? "Copied" : "Copy email"}
        </button>
      </Row>
      <Row
        title="Report a bug"
        hint="Open an issue on GitHub with what happened and what you expected."
      >
        <button className="sk-help-btn" onClick={() => openUrl("https://github.com/codedpool/bulbul/issues/new")}>
          Open GitHub
        </button>
      </Row>
      <Row title="Website" hint="bulbultypes.xyz">
        <button className="sk-help-btn" onClick={() => openUrl("https://bulbultypes.xyz")}>
          Open website
        </button>
      </Row>
      </Group>
            ),
          },
        ]}
      />
    </>
  );
}

// ─────────────── Layout helpers ───────────────

/// One row inside a pane. Title + hint on the left, the control on
/// the right. `stack` flips it to two-row layout (control under the
/// hint) for wider controls like the API key field.
function Row({ title, hint, children, stack, field }) {
  return (
    <div className={`setting-row ${stack ? "setting-row-stack" : ""} ${field ? "setting-row-field" : ""}`}>
      <div className="setting-row-meta">
        <div className="setting-row-title">{title}</div>
        {hint && <div className="setting-row-hint">{hint}</div>}
      </div>
      <div className="setting-row-control">{children}</div>
    </div>
  );
}

function ToggleRow({ title, hint, checked, onChange }) {
  return (
    <Row title={title} hint={hint}>
      <label className={`toggle ${checked ? "on" : ""}`}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="toggle-thumb" />
      </label>
    </Row>
  );
}

function HotkeyControl({ combo, isRecording, error, onStart, onCancel }) {
  return (
    <div className="row hotkey-row">
      <div className="hotkey-display">
        {isRecording ? (
          error ? (
            <span className="hotkey-error">{error}</span>
          ) : (
            <span className="muted">
              {IS_LINUX
                ? "Press a key combo with a regular key (e.g. Ctrl+Alt+Space) — modifier-only chords can't be bound on Wayland. Esc to cancel."
                : IS_MAC
                  ? "Press a shortcut, such as Control + Command. Release the keys to save it, or press Escape to cancel."
                  : "Press a key combo… Modifier-only chords (Ctrl+Win, Alt+Win) also work — just release the keys. Esc to cancel."}
            </span>
          )
        ) : (
          formatHotkey(combo).map((part, i) => (
            <span key={i}>
              {i > 0 && <span className="plus">+</span>}
              <kbd>{part}</kbd>
            </span>
          ))
        )}
      </div>
      <button onClick={isRecording ? onCancel : onStart}>
        {isRecording ? "Cancel" : "Change"}
      </button>
    </div>
  );
}

// ─────────────── Icons ───────────────

function CloseIcon() {
  return <Ico name="close" size={24} fallback={<CloseIconPlain />} />;
}

function BackIcon() {
  return <Ico name="arrow-left" size={30} fallback={<BackIconPlain />} />;
}

function CloseIconPlain() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="6" y1="6" x2="18" y2="18" />
      <line x1="18" y1="6" x2="6" y2="18" />
    </svg>
  );
}

function BackIconPlain() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="19" y1="12" x2="5" y2="12" />
      <polyline points="12 19 5 12 12 5" />
    </svg>
  );
}

function ChevronIcon() {
  return <Ico name="chevron" size={24} fallback={<ChevronIconPlain />} />;
}

function ChevronIconPlain() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

const CATEGORY_PACK = {
  general: "sliders", account: "account-key", providers: "providers", local: "monitor", sponsor: "heart-outline",
  hotkeys: "keyboard", overlay: "record", personalization: "sparkle", startup: "power",
  privacy: "shield", about: "info",
};

function CategoryIcon({ id }) {
  return <Ico name={CATEGORY_PACK[id]} fallback={<CategoryIconPlain id={id} />} />;
}

function CategoryIconPlain({ id }) {
  const props = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true };
  switch (id) {
    case "general":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
    case "account":
      return (
        <svg {...props}>
          <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
        </svg>
      );
    case "providers":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="6" rx="1.5" />
          <rect x="3" y="14" width="18" height="6" rx="1.5" />
          <path d="M7 7h.01M7 17h.01" />
        </svg>
      );
    case "local":
      return (
        <svg {...props}>
          <rect x="6" y="6" width="12" height="12" rx="2" />
          <path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
        </svg>
      );
    case "sponsor":
      return (
        <svg {...props}>
          <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />
        </svg>
      );
    case "hotkeys":
      return (
        <svg {...props}>
          <rect x="2" y="6" width="20" height="12" rx="2" />
          <line x1="6" y1="10" x2="6" y2="10" />
          <line x1="10" y1="10" x2="10" y2="10" />
          <line x1="14" y1="10" x2="14" y2="10" />
          <line x1="18" y1="10" x2="18" y2="10" />
          <line x1="7" y1="14" x2="17" y2="14" />
        </svg>
      );
    case "overlay":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case "personalization":
      return (
        <svg {...props}>
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      );
    case "startup":
      return (
        <svg {...props}>
          <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
          <line x1="12" y1="2" x2="12" y2="12" />
        </svg>
      );
    case "privacy":
      return (
        <svg {...props}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
      );
    case "about":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
      );
    default:
      return <svg {...props}><circle cx="12" cy="12" r="3" /></svg>;
  }
}

// ─────────────── Helpers ───────────────

const MOD_ORDER = ["Ctrl", "Shift", "Alt", "Win"];

function formatHotkey(s) {
  const parts = (s || "").split("+").map((p) => p.trim()).filter(Boolean);
  const mods = parts
    .filter((p) => MOD_ORDER.includes(p))
    .sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
  const keys = parts.filter((p) => !MOD_ORDER.includes(p));
  return [...mods, ...keys].map(macShortcutKeyName);
}

// Map a DOM `KeyboardEvent.code` to the canonical key name that the Rust
// hotkey layer (hotkey.rs: normalize_key_name, key_name_to_code,
// key_name_to_vk) understands. Returning null means "this physical key
// isn't supported as a hotkey" — the recorder surfaces that to the user
// instead of silently aborting.
//
// The names produced here must round-trip through the backend's
// normalize_key_name unchanged, otherwise the saved config drifts
// away from what key_name_to_code can resolve.
function domKeyToName(code) {
  if (!code) return null;
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (/^F\d+$/.test(code)) return code;
  switch (code) {
    case "Space": return "Space";
    case "Enter": return "Enter";
    case "Backspace": return "Backspace";
    case "Tab": return "Tab";
    case "ArrowUp": return "Up";
    case "ArrowDown": return "Down";
    case "ArrowLeft": return "Left";
    case "ArrowRight": return "Right";
    case "Insert": return "Insert";
    case "Delete": return "Delete";
    case "Home": return "Home";
    case "End": return "End";
    case "PageUp": return "PageUp";
    case "PageDown": return "PageDown";
    case "Semicolon": return ";";
    case "Quote": return "'";
    case "Comma": return ",";
    case "Period": return ".";
    case "Slash": return "/";
    case "Backslash": return "\\";
    case "BracketLeft": return "[";
    case "BracketRight": return "]";
    case "Minus": return "-";
    case "Equal": return "=";
    case "Backquote": return "`";
    default: return null;
  }
}
