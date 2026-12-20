// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Desktop setup wizard, second look: one bird scene per step on the left,
// a short headline and a single control on the right. Android keeps the
// original steps in OnboardingWizard.jsx; the logic here (key check, language
// pick, hotkey capture, live dictation test) is the same, only the layout and
// the amount of copy changed.
//
// NOTE: this module and OnboardingWizard.jsx import each other. That is safe
// because everything pulled from the wizard is only read inside render
// functions, never at module top level.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { applyTheme } from "../theme.js";
import { canTranscribe, providerSummary } from "../provider.js";
import ProviderSetupModal from "../components/ProviderSetup.jsx";
import { IS_ANDROID, IS_LINUX, IS_MAC, IS_WINDOWS, THIS_DEVICE } from "../platform.js";
import { useInPageChordFallback } from "../inPageHotkey.js";
import HotkeyConflict from "../components/HotkeyConflict.jsx";
import { commandHotkeyOf, commandModeOn, sameCombo } from "../hotkeyDefaults.js";
import { microphoneOptions, MicrophoneMeter, setMicTest } from "../components/MacMicrophone.jsx";
import MouseButtonRecorder, { mouseButtonLabel } from "../components/MouseButtonRecorder.jsx";
import charWelcome from "../assets/onboarding/welcome.webp";
import charGroq from "../assets/onboarding/groq.webp";
import charLanguage from "../assets/onboarding/language.webp";
import charHotkey from "../assets/onboarding/hotkey.webp";
import charMouse from "../assets/onboarding/mouse.webp";
import charVoice from "../assets/mascot/insights-voice.webp";
import charDone from "../assets/onboarding/done.webp";
import vcPrivacy from "../assets/onboarding/vc-privacy.webp";
import vcOpen from "../assets/onboarding/vc-open.webp";
import vcTime from "../assets/onboarding/vc-time.webp";
import {
  ArrowIcon,
  EyeIcon,
  EyeOffIcon,
  HOTKEY_PRESETS,
  LANG_BADGE,
  LANG_SAMPLES,
  LanguageCombo,
  OTHER_LANGUAGES,
  OTHER_SAMPLES,
  SAMPLE_LINE,
  VIDEO_EMBED,
  VIDEO_URL,
  bucketFromCode,
  codeFromPick,
  detectDefaultLanguage,
  displayPart,
  domKeyToName,
  formatComboForDisplay,
  keyEventToName,
  matchPreset,
  parseChordParts,
  prettyKeyName,
} from "./OnboardingWizard.jsx";
import "./onboarding-v2.css";

/* ───────────────────────── shared pieces ───────────────────────── */

// The app's themed icon pack (the 3D teal-and-cream set used across the
// dashboard). The wizard always shows it, whatever the "Themed icons" setting is.
const ICON_PACK = import.meta.glob("../assets/icons/*.webp", { eager: true, import: "default" });
const iconUrl = (name) => ICON_PACK[`../assets/icons/${name}.webp`];

export function Ico3d({ name, className = "" }) {
  const src = iconUrl(name);
  if (!src) return null;
  return <img className={className} src={src} alt="" aria-hidden draggable={false} />;
}

// The picture side of every step: the bird stands free on a soft halo, with
// three themed icons orbiting at fixed spots. The art box has one fixed size and
// position on every step, so nothing moves or grows when the step or the
// selection changes. `children` are overlays (bubble, keys).
export function Art({ art, variant, floats = [], children }) {
  return (
    <section className={`ob-art ob-art-${variant}`}>
      <span className="ob-halo" aria-hidden />
      {floats.map((name, i) => (
        <Ico3d key={name + i} name={name} className={`ob-float f${i + 1}`} />
      ))}
      <div className="ob-art-box">
        {art && (
          <>
            <span className="ob-ground" aria-hidden />
            <img className="ob-bird" src={art} alt="" aria-hidden draggable={false} />
          </>
        )}
      </div>
      {children}
    </section>
  );
}

// One choice in a radio list: hairline-separated, no boxes. `end` is the right
// side (a hint, or a control that replaces it while the row is selected).
function Row({ on, onSelect, children, end }) {
  return (
    <div
      role="radio"
      aria-checked={on}
      tabIndex={0}
      className={`ob-row${on ? " on" : ""}`}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <span className="ob-radio" aria-hidden />
      <span className="ob-row-name">{children}</span>
      <span className="ob-row-end" onClick={(e) => e.stopPropagation()}>{end}</span>
    </div>
  );
}

export function Nav({ onBack, onNext, nextLabel = "Continue", nextDisabled = false, onSkip, note }) {
  return (
    <nav className="ob-nav">
      {onBack ? (
        <button type="button" className="ob-back" onClick={onBack}>
          <ArrowIcon dir="left" />
          Back
        </button>
      ) : (
        <span />
      )}
      {note ? <p className="ob-nav-note">{note}</p> : <span className="ob-nav-fill" />}
      <div className="ob-nav-r">
        {onSkip && (
          <button type="button" className="ob-skip" onClick={onSkip}>
            Skip
          </button>
        )}
        <button type="button" className="ob-next" onClick={onNext} disabled={nextDisabled}>
          {nextLabel}
          <ArrowIcon dir="right" />
        </button>
      </div>
    </nav>
  );
}

function Cap({ part, pressed = false, big = false }) {
  const shown = displayPart(part);
  return (
    <kbd className={`ob-cap${big ? " big" : ""}${pressed ? " pressed" : ""}`} aria-label={part}>
      {shown}
    </kbd>
  );
}

function Caps({ parts, pressedKeys, big = false }) {
  return (
    <span className={`ob-caps${big ? " big" : ""}`}>
      {parts.map((part, i) => (
        <span className="ob-caps-cell" key={`${part}:${i}`}>
          {i > 0 && <span className="ob-plus" aria-hidden>+</span>}
          <Cap part={part} big={big} pressed={pressedKeys ? pressedKeys.has(part) : false} />
        </span>
      ))}
    </span>
  );
}

/* ───────────────────────── top-bar theme switch ───────────────────────── */

const THEME_CHOICES = [
  {
    value: "light",
    label: "Light",
    icon: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </>
    ),
  },
  { value: "dark", label: "Dark", icon: <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" /> },
  {
    value: "system",
    label: "Match system",
    icon: (
      <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </>
    ),
  },
];

export function ThemeSwitch({ config, updateConfig }) {
  const current = config.theme || "light";
  return (
    <div className="ob-theme" role="radiogroup" aria-label="Appearance">
      {THEME_CHOICES.map((t) => (
        <button
          key={t.value}
          type="button"
          role="radio"
          aria-checked={current === t.value}
          className={current === t.value ? "on" : ""}
          title={t.label}
          aria-label={t.label}
          onClick={() => {
            applyTheme(t.value);
            updateConfig({ ...config, theme: t.value });
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {t.icon}
          </svg>
        </button>
      ))}
    </div>
  );
}

/* ───────────────────────── the speech bubble ───────────────────────── */

// What you say, with the fillers marked. They get struck out, then fold away,
// leaving what actually lands. Click the bubble to watch it again.
const SAY = [
  ["Hey, "],
  ["um, ", true],
  ["can you move our call to "],
  ["uh, ", true],
  ["Thursday?"],
];

function SayBubble() {
  const [clean, setClean] = useState(false);
  const [run, setRun] = useState(0);
  useEffect(() => {
    setClean(false);
    const t = setTimeout(() => setClean(true), 1300);
    return () => clearTimeout(t);
  }, [run]);
  return (
    <button
      type="button"
      className={`ob-bubble ob-say${clean ? " clean" : ""}`}
      onClick={() => setRun((r) => r + 1)}
      title="Play again"
      aria-label="Hey, can you move our call to Thursday? Press to replay how Bulbul removes the ums and uhs."
    >
      <span className="ob-say-text" aria-hidden>
        {SAY.map(([text, filler], i) => (
          <span key={i} className={filler ? "f" : undefined}>{text}</span>
        ))}
      </span>
    </button>
  );
}

/* ───────────────────────── live dictation test ───────────────────────── */

// Same event stream the real overlay uses, so the wizard shows exactly what
// the app will do. Shared by the hotkey and mouse steps.
function useDictationTest() {
  const [transcript, setTranscript] = useState("");
  const [state, setState] = useState("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const ref = useRef(null);

  // During setup Bulbul's own window is the focused app, so the transcript is
  // routed as an event instead of typed; drop it into the box at the caret.
  useEffect(() => {
    const un = listen("bulbul-focused-insert", (event) => {
      const text = String(event.payload || "");
      const el = ref.current;
      if (!text || !el) return;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      el.value = el.value.slice(0, start) + text + el.value.slice(end);
      const caret = start + text.length;
      el.focus();
      el.setSelectionRange(caret, caret);
      setTranscript(el.value);
    });
    return () => {
      un.then((f) => f()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const un = listen("bulbul-status", (e) => {
      const { state: s, message } = e.payload || {};
      if (s === "listening") setState("listening");
      else if (s === "processing" || s === "injecting") setState("processing");
      else if (s === "done") setState("done");
      else if (s === "error") {
        setState("error");
        setErrorMsg(message || "");
      } else if (s === "idle") {
        if (message && /too short/i.test(message)) setState("too_short");
        else if (message && /(silence|no speech)/i.test(message)) setState("silent");
        else setState("idle");
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  // A beat after a finished take, go back to ready so the next try starts clean.
  useEffect(() => {
    if (state === "idle" || state === "listening" || state === "processing") return;
    const t = setTimeout(() => setState("idle"), state === "done" ? 2200 : 3000);
    return () => clearTimeout(t);
  }, [state]);

  function clear() {
    setTranscript("");
    if (ref.current) {
      ref.current.value = "";
      ref.current.focus();
    }
  }

  return { transcript, setTranscript, state, errorMsg, ref, clear };
}

function StatusIcon({ state }) {
  if (state === "listening") {
    return (
      <span className="ob-st live" aria-hidden>
        <span className="ob-bars"><i /><i /><i /><i /><i /></span>
      </span>
    );
  }
  if (state === "processing") return <span className="ob-st"><span className="ob-spin" aria-hidden /></span>;
  if (state === "done") return <span className="ob-st ico" aria-hidden><Ico3d name="check-circle" /></span>;
  if (state === "too_short" || state === "silent") return <span className="ob-st warn" aria-hidden>!</span>;
  if (state === "error") return <span className="ob-st bad" aria-hidden>✕</span>;
  return (
    <span className="ob-st ico" aria-hidden>
      <Ico3d name="mic" />
    </span>
  );
}

function TestPane({ test, title, sub, placeholder }) {
  const { transcript, setTranscript, state, ref, clear } = test;
  return (
    <div className={`ob-test state-${state}`}>
      <div className="ob-test-row" role="status" aria-live="polite">
        <StatusIcon state={state} />
        <div className="ob-test-text">
          <b>{title}</b>
          {sub && <span>{sub}</span>}
        </div>
        {transcript.trim().length > 0 && (
          <button type="button" className="ob-link ob-test-clear" onClick={clear}>Clear</button>
        )}
      </div>
      <div className="ob-say-this">
        <span className="ob-say-label">Read this out loud</span>
        <p className="ob-sample">“{SAMPLE_LINE}”</p>
      </div>
      <textarea
        ref={ref}
        className="ob-textarea"
        placeholder={placeholder}
        onChange={(e) => setTranscript(e.target.value)}
        spellCheck={false}
        rows={2}
      />
    </div>
  );
}

/* ───────────────────────── step: welcome ───────────────────────── */

const PERKS = [
  { img: vcPrivacy, title: "Your key, your audio", text: "Speech goes straight to your own account." },
  { img: vcOpen, title: "Free and open source", text: "GPL-3.0 and on GitHub. Read every line." },
  { img: vcTime, title: "Two-minute setup", text: "A key, a language, your talk keys. That's it." },
];

export function DesktopWelcome({ config, updateConfig, onNext }) {
  const [name, setName] = useState(config?.display_name || "");

  function commitAndNext() {
    const trimmed = name.trim();
    if (trimmed !== (config?.display_name || "")) updateConfig({ ...config, display_name: trimmed });
    onNext();
  }

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charWelcome} variant="welcome" floats={["mic", "bubble", "sparkle"]}>
          <SayBubble />
        </Art>
        <div className="ob-body">
          <h1 className="ob-title">Hi, I'm Bulbul.</h1>
          <p className="ob-sub">Hold a key, talk, and the words appear wherever your cursor is.</p>
          <ul className="ob-perks">
            {PERKS.map((p) => (
              <li key={p.title}>
                <img src={p.img} alt="" aria-hidden draggable={false} />
                <span className="ob-perk-text">
                  <b>{p.title}</b>
                  <span>{p.text}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="ob-field">
            <input
              id="ob-name-input"
              type="text"
              className="ob-input"
              placeholder="What should I call you? (optional)"
              aria-label="Your first name (optional)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitAndNext();
                }
              }}
              spellCheck={false}
              autoComplete="off"
              maxLength={48}
            />
            <p className="ob-hint">Your name stays on {THIS_DEVICE}.</p>
          </div>
        </div>
      </div>
      <Nav onNext={commitAndNext} nextLabel="Get started" />
    </div>
  );
}

/* ───────────────────────── step: transcription key ───────────────────────── */

export function DesktopApiKey({ config, updateConfig, onBack, onNext }) {
  const [keyValue, setKeyValue] = useState(config.groq_api_key || "");
  const [keyState, setKeyState] = useState(
    config.groq_api_key && config.groq_api_key.trim().length > 0 ? "valid" : "idle",
  );
  const [keyError, setKeyError] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const [watching, setWatching] = useState(false);
  const usingLocal = config.stt_provider === "local" && canTranscribe(config);
  const usingOther = config.stt_provider === "openai_compatible" || config.stt_provider === "local";
  const summary = providerSummary(config);

  async function validateAndSave(value) {
    const v = (value ?? keyValue).trim();
    if (!v) {
      setKeyState("idle");
      setKeyError("");
      return;
    }
    setKeyState("checking");
    setKeyError("");
    try {
      await invoke("validate_api_key", { apiKey: v });
      setKeyState("valid");
      await updateConfig({ ...config, groq_api_key: v });
    } catch (e) {
      setKeyState("invalid");
      setKeyError(String(e));
    }
  }

  function handlePaste(e) {
    const pasted = e.clipboardData?.getData("text") ?? "";
    if (pasted.trim()) setTimeout(() => validateAndSave(pasted.trim()), 0);
  }

  const verifyLabel =
    keyState === "valid" ? "Verified ✓" : keyState === "checking" ? "Checking…" : keyState === "invalid" ? "Retry" : "Verify";

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={watching ? null : charGroq} variant="key" floats={["shield", "cloud", "sparkle"]}>
          {watching && (
            <div className="ob-video">
              <iframe
                src={VIDEO_EMBED}
                title="How to get a Groq API key"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
              <div className="ob-video-bar">
                <button type="button" className="ob-link" onClick={() => openUrl(VIDEO_URL)}>Open on YouTube</button>
                <button type="button" className="ob-link" onClick={() => setWatching(false)}>Close</button>
              </div>
            </div>
          )}
        </Art>

        <div className="ob-body">
          <h2 className="ob-title">Add your Groq key</h2>
          <p className="ob-sub">It's free. Paste it and I'll check it.</p>

          <div className="ob-keyrow">
            <div className={`ob-keyfield ${keyState === "valid" ? "ok" : keyState === "invalid" ? "bad" : ""}`}>
              <input
                type={showKey ? "text" : "password"}
                className="ob-input flush"
                placeholder="gsk_…"
                aria-label="Groq API key"
                value={keyValue}
                onChange={(e) => {
                  setKeyValue(e.target.value);
                  setKeyState("idle");
                  setKeyError("");
                }}
                onPaste={handlePaste}
                onBlur={() => {
                  if (keyState !== "valid" && keyState !== "checking") validateAndSave();
                }}
                spellCheck={false}
                autoFocus
              />
              <button
                type="button"
                className="ob-eye"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? "Hide key" : "Show key"}
                title={showKey ? "Hide" : "Show"}
                tabIndex={-1}
              >
                {showKey ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
            <button
              type="button"
              className={`ob-verify state-${keyState}`}
              onClick={() => validateAndSave()}
              disabled={keyState === "checking" || keyState === "valid" || keyValue.trim().length === 0}
            >
              {verifyLabel}
            </button>
          </div>
          <p className={`ob-status-line${keyState === "invalid" ? " bad" : ""}`} aria-live="polite">
            {keyState === "invalid" ? keyError : ""}
          </p>

          <div className="ob-links">
            <button type="button" className="ob-pill" onClick={() => openUrl("https://console.groq.com/keys")}>
              Get a free key
              <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 3H3v10h10v-3M9 3h4v4M13 3L7 9" /></svg>
            </button>
            <button type="button" className="ob-pill" onClick={() => setWatching(true)}>
              <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden><path d="M4 2.5v11l9-5.5z" /></svg>
              Watch how
            </button>
          </div>

          <ol className="ob-beats ruled" aria-label="How to get a key">
            <li><Ico3d name="external" /><span>Open Groq</span></li>
            <li className="gap" aria-hidden />
            <li><Ico3d name="account-key" /><span>Create a key</span></li>
            <li className="gap" aria-hidden />
            <li><Ico3d name="copy" /><span>Paste it here</span></li>
          </ol>

          <div className="ob-alt">
            <Ico3d name="providers" />
            <div className="ob-alt-text">
              {usingOther ? (
                <>
                  <b>Using {summary.transcription}</b>
                  <span>Your own provider, not Groq.</span>
                </>
              ) : (
                <>
                  <b>Prefer another provider?</b>
                  <span>Use your own server, or a model on {THIS_DEVICE}.</span>
                </>
              )}
            </div>
            <button type="button" className="ob-pill" onClick={() => setProviderOpen(true)}>
              {usingOther ? "Change" : "Choose"}
            </button>
          </div>
          <ProviderSetupModal
            open={providerOpen}
            config={config}
            updateConfig={updateConfig}
            onClose={() => setProviderOpen(false)}
          />

          <p className="ob-privacy">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="4" y="11" width="16" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
            {usingLocal ? (
              <span>Audio stays on {THIS_DEVICE}. Only text goes to Groq, and only if you add a key.</span>
            ) : usingOther ? (
              <span>Audio and text go to the provider you chose, with your own credentials.</span>
            ) : (
              <span>
                Audio and text go to Groq with your own key.{" "}
                <button type="button" className="ob-textlink" onClick={() => openUrl("https://groq.com/privacy-policy")}>Groq's privacy policy</button>
              </span>
            )}
          </p>
        </div>
      </div>
      <Nav
        onBack={onBack}
        onNext={onNext}
        nextDisabled={keyState !== "valid" && !(canTranscribe(config) && (!IS_ANDROID || usingOther))}
      />
    </div>
  );
}

/* ───────────────────────── step: language ───────────────────────── */

const LANG_ROWS = [
  { bucket: "auto", label: "Auto-detect", hint: "Picks as you speak" },
  { bucket: "english", label: "English", hint: "Just English" },
  { bucket: "hindi", label: "Hindi", hint: "Devanagari script" },
  { bucket: "hinglish", label: "Hinglish", hint: "Hindi in Latin letters" },
];

export function DesktopLanguage({ config, updateConfig, onBack, onNext }) {
  const detected = useRef(detectDefaultLanguage()).current;
  const initialBucket = bucketFromCode(config.language) ?? detected.bucket;
  const initialOther =
    config.language && bucketFromCode(config.language) === "other"
      ? config.language
      : detected.otherCode || "es";
  const [pick, setPick] = useState(initialBucket);
  const [other, setOther] = useState(initialOther);

  // Commit the locale-suggested default on arrival so "Continue" alone is a
  // sensible choice. A no-op for anyone coming back to this step.
  useEffect(() => {
    const code = codeFromPick(initialBucket, initialOther);
    if (code !== config.language) updateConfig({ ...config, language: code });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function choose(nextBucket, nextOther) {
    setPick(nextBucket);
    if (nextOther !== undefined) setOther(nextOther);
    updateConfig({ ...config, language: codeFromPick(nextBucket, nextOther ?? other) });
  }

  const sample = (pick === "other" ? OTHER_SAMPLES[other] : LANG_SAMPLES[pick]) || LANG_SAMPLES.english;
  const label = pick === "other" ? OTHER_LANGUAGES.find((l) => l.code === other)?.label || "Other" : LANG_BADGE[pick];
  const star = (b) => detected.bucket === b && <span className="ob-suggest" title="Suggested for your system">✦</span>;

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charLanguage} variant="language" floats={["bubble", "dictionary", "sparkle"]}>
          <div className="ob-bubble ob-lands" key={`${pick}:${other}`} dir={sample.dir} aria-live="polite" aria-label={`Sample in ${label}`}>
            {sample.lands}
          </div>
        </Art>

        <div className="ob-body">
          <h2 className="ob-title">What do you speak?</h2>
          <p className="ob-sub">Mixing in English is always fine.</p>

          <div className="ob-list roomy" role="radiogroup" aria-label="Dictation language">
            {LANG_ROWS.map((t) => (
              <Row key={t.bucket} on={pick === t.bucket} onSelect={() => choose(t.bucket)} end={<span className="ob-hint-inline">{t.hint}</span>}>
                {t.label}
                {star(t.bucket)}
              </Row>
            ))}
            <Row
              on={pick === "other"}
              onSelect={() => choose("other")}
              end={
                pick === "other" ? (
                  <LanguageCombo value={other} options={OTHER_LANGUAGES} onChange={(code) => choose("other", code)} />
                ) : (
                  <span className="ob-hint-inline">Pick from a list</span>
                )
              }
            >
              Another language
              {star("other")}
            </Row>
          </div>

          <p className="ob-foot">
            <Ico3d name="settings" />
            <span>Change this anytime in Settings.</span>
          </p>
        </div>
      </div>
      <Nav onBack={onBack} onNext={onNext} />
    </div>
  );
}

/* ───────────────────────── step: microphone (macOS) ───────────────────────── */

export function DesktopMicrophone({ config, updateConfig, onBack, onNext }) {
  const [devices, setDevices] = useState(null);
  const [focused, setFocused] = useState(document.hasFocus());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [sample, setSample] = useState(null);
  const { visibleSelection, available, inputs, otherInputs } = microphoneOptions(devices, config);
  const rows = [
    ...inputs.map(({ code, label, detail }) => ({ code, label, hint: detail === "Recommended" ? "Recommended" : detail })),
    ...otherInputs.map(({ name }) => ({ code: name, label: name, hint: "Virtual input" })),
  ];

  useEffect(() => {
    const focus = () => setFocused(true);
    const blur = () => setFocused(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    let disposed = false;
    let timer;
    async function refresh() {
      try {
        const list = await invoke("mac_audio_inputs");
        if (!disposed) setDevices(list);
      } catch {
        // The default input can still work if enumeration fails.
      }
      if (!disposed) timer = setTimeout(refresh, 2000);
    }
    refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // Listen while this window is in front. Two clear peaks (not one click) count as "heard".
  useEffect(() => {
    setSample(null);
    if (!focused || saving || error) return;
    let disposed = false;
    let timer;
    let active;
    let peaks = 0;
    async function poll() {
      try {
        const status = await invoke("mac_audio_status");
        if (disposed) return;
        if (!status.testing || !status.active_device) {
          setError("The microphone test stopped. Reconnect your mic or choose another input.");
          return;
        }
        if (active !== status.active_device) {
          active = status.active_device;
          peaks = 0;
        }
        // Two consecutive peaks above -46 dBFS, so a single click doesn't pass.
        if (peaks < 2) peaks = status.level >= 0.005 ? peaks + 1 : 0;
        setSample({ active, level: status.level, passed: peaks >= 2 });
        timer = setTimeout(poll, 100);
      } catch (e) {
        if (!disposed) setError(String(e));
      }
    }
    setMicTest(true).then(() => {
      if (!disposed) poll();
    }, (e) => {
      if (!disposed) setError(String(e));
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      setMicTest(false).catch(() => {});
    };
  }, [focused, saving, error, config.input_device]);

  async function changeInput(input) {
    if (saving || input === visibleSelection) return;
    setSample(null);
    setSaving(true);
    setError("");
    try {
      await updateConfig({ ...config, input_device: input });
    } catch {
      setError("Couldn’t save that microphone. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const passed = focused && !saving && !error && !!sample?.passed;
  let icon;
  let title;
  let sub;
  if (error) {
    icon = <span className="ob-st bad" aria-hidden>✕</span>;
    title = "Test stopped";
    sub = error;
  } else if (!focused) {
    icon = <span className="ob-st warn" aria-hidden>!</span>;
    title = "Paused";
    sub = "Come back to this window to keep testing.";
  } else if (passed) {
    icon = <span className="ob-st ico" aria-hidden><Ico3d name="check-circle" /></span>;
    title = "Sound detected";
    sub = `${available ? "Using" : "Selected mic unavailable. Using the system default,"} ${sample.active}`;
  } else if (sample) {
    icon = <span className="ob-st live" aria-hidden><span className="ob-bars"><i /><i /><i /><i /><i /></span></span>;
    title = "Listening…";
    sub = "Say a few words.";
  } else {
    icon = <span className="ob-st"><span className="ob-spin" aria-hidden /></span>;
    title = "Starting…";
  }

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charVoice} variant="mic" floats={["sliders", "record", "sparkle"]}>
          <div className={`ob-meter${passed ? " heard" : ""}`}>
            <Ico3d name="mic" />
            <MicrophoneMeter level={sample?.level ?? 0} />
          </div>
        </Art>

        <div className="ob-body">
          <h2 className="ob-title">Test your microphone</h2>
          <p className="ob-sub">Say a few words and watch the bars move.</p>

          <div className="ob-list tight mics" role="radiogroup" aria-label="Microphone for dictation" aria-busy={saving}>
            {rows.map((r) => (
              <Row
                key={r.code || "system-default"}
                on={visibleSelection === r.code}
                onSelect={() => changeInput(r.code)}
                end={r.hint ? <span className="ob-hint-inline">{r.hint}</span> : null}
              >
                {r.label}
              </Row>
            ))}
          </div>

          <div className={`ob-test state-${error ? "error" : passed ? "done" : "listening"}`}>
            <div className="ob-test-row" role="status" aria-live="polite">
              {icon}
              <div className="ob-test-text">
                <b>{title}</b>
                {sub && <span>{sub}</span>}
              </div>
              {error && (
                <button type="button" className="ob-pill sm ob-test-clear" onClick={() => setError("")}>Try again</button>
              )}
            </div>
          </div>

          <p className="ob-foot">
            <Ico3d name="settings" />
            <span>Change this anytime in Settings.</span>
          </p>
        </div>
      </div>
      <Nav
        onBack={onBack}
        onNext={onNext}
        nextDisabled={!passed || saving}
        note={passed ? null : "Continue unlocks once Bulbul hears you."}
      />
    </div>
  );
}

/* ───────────────────────── step: hotkey ───────────────────────── */

const PRESET_TAGS = {
  "Ctrl+Win": "Quickest",
  "Alt+Win": "If the first is taken",
  "Ctrl+Shift+Space": "Safest",
  "Ctrl+Alt+Space": "Works everywhere",
};

export function DesktopHotkey({ config, updateConfig, onBack, onNext }) {
  const [selected, setSelected] = useState(matchPreset(config.hotkey));
  const [customCombo, setCustomCombo] = useState(!matchPreset(config.hotkey).match ? config.hotkey : "");
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState("");
  // Set when the combo picked is the one Command mode already holds; nothing
  // changes until the person agrees to swap the two.
  const [conflict, setConflict] = useState(null);
  // Keys held inside the wizard window, only so the big keycaps can light up as
  // the chord is assembled. The real hotkey still fires from the OS shortcut.
  const [pressedKeys, setPressedKeys] = useState(() => new Set());
  const test = useDictationTest();

  const activeHotkey = selected.value === "custom" ? customCombo || config.hotkey : selected.value;
  const requiredParts = parseChordParts(activeHotkey);
  const usedInPageFallback = useInPageChordFallback(activeHotkey);

  useEffect(() => {
    test.ref.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected.value]);

  useEffect(() => {
    const onDown = (e) => {
      const name = keyEventToName(e);
      if (!name) return;
      setPressedKeys((prev) => {
        if (prev.has(name)) return prev;
        const next = new Set(prev);
        next.add(name);
        return next;
      });
    };
    const onUp = (e) => {
      const name = keyEventToName(e);
      if (!name) return;
      setPressedKeys((prev) => {
        if (!prev.has(name)) return prev;
        const next = new Set(prev);
        next.delete(name);
        return next;
      });
    };
    const onBlur = () => setPressedKeys(new Set());
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const takenByCommand = (combo) =>
    commandModeOn(config) && sameCombo(combo, commandHotkeyOf(config)) && !sameCombo(combo, config.hotkey);

  async function applySwap({ combo, otherCombo, custom }) {
    setConflict(null);
    test.setTranscript("");
    if (custom) {
      setCustomCombo(combo);
      setSelected(HOTKEY_PRESETS.find((p) => p.value === "custom") || HOTKEY_PRESETS[0]);
    } else {
      setSelected(HOTKEY_PRESETS.find((p) => p.value === combo) || HOTKEY_PRESETS[0]);
    }
    await updateConfig({ ...config, hotkey: combo, command_hotkey: otherCombo });
    setTimeout(() => test.ref.current?.focus(), 50);
  }

  async function choose(value) {
    test.setTranscript("");
    if (value !== "custom" && takenByCommand(value)) {
      setConflict({ combo: value, otherCombo: config.hotkey, custom: false });
      return;
    }
    setConflict(null);
    setSelected(HOTKEY_PRESETS.find((p) => p.value === value) || HOTKEY_PRESETS[0]);
    if (value !== "custom") await updateConfig({ ...config, hotkey: value });
    setTimeout(() => test.ref.current?.focus(), 50);
  }

  // Record a custom combo. Modifier-only chords (Ctrl+Win) are supported by
  // waiting for the final keyup; a lone modifier tap is never committed.
  useEffect(() => {
    if (!capturing) return undefined;
    setCaptureError("");
    let peak = { ctrl: false, shift: false, alt: false, meta: false };
    let nonModPressed = false;
    const reset = () => {
      peak = { ctrl: false, shift: false, alt: false, meta: false };
      nonModPressed = false;
    };
    const commit = (combo) => {
      setCapturing(false);
      setCaptureError("");
      if (takenByCommand(combo)) {
        setConflict({ combo, otherCombo: config.hotkey, custom: true });
        return;
      }
      setConflict(null);
      setCustomCombo(combo);
      updateConfig({ ...config, hotkey: combo });
      test.setTranscript("");
    };
    const partsOf = () => {
      const parts = [];
      if (peak.ctrl) parts.push("Ctrl");
      if (peak.shift) parts.push("Shift");
      if (peak.alt) parts.push("Alt");
      if (peak.meta) parts.push("Win");
      return parts;
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCapturing(false);
        setCaptureError("");
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      peak = {
        ctrl: e.ctrlKey || peak.ctrl,
        shift: e.shiftKey || peak.shift,
        alt: e.altKey || peak.alt,
        meta: e.metaKey || peak.meta,
      };
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      nonModPressed = true;
      const k = domKeyToName(e.code);
      if (!k) {
        setCaptureError(`"${e.key || e.code}" isn't supported. Try a letter, digit, F-key or arrow.`);
        return;
      }
      commit([...partsOf(), k].join("+"));
    };
    const onKeyUp = (e) => {
      if (nonModPressed) return;
      if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
      const parts = partsOf();
      if (parts.length < 2) {
        reset();
        return;
      }
      commit(parts.join("+"));
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, config, updateConfig]);

  // One line of coaching that follows the chord as it's assembled.
  const hotkeyText = formatComboForDisplay(activeHotkey);
  let title;
  let sub;
  switch (test.state) {
    case "listening":
      title = "Listening — keep holding";
      break;
    case "processing":
      title = "Transcribing…";
      break;
    case "done":
      title = "Got it!";
      break;
    case "too_short":
      title = "Too quick";
      sub = "Hold a little longer.";
      break;
    case "silent":
      title = "Couldn't hear you";
      sub = "Speak up, or check your mic.";
      break;
    case "error":
      title = "Something went wrong";
      sub = test.errorMsg || "Try again.";
      break;
    default: {
      const held = requiredParts.filter((k) => pressedKeys.has(k));
      const missing = requiredParts.filter((k) => !pressedKeys.has(k));
      if (requiredParts.length === 0) title = "Pick your keys above";
      else if (held.length === 0) title = `Hold ${hotkeyText}`;
      else if (missing.length > 0) title = `Now hold ${missing.map(prettyKeyName).join(" + ")}`;
      else title = "Holding — start speaking";
    }
  }

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charHotkey} variant="hotkey" floats={["keyboard", "hand", "mic"]}>
          {requiredParts.length > 0 && (
            <div className="ob-bigkeys" role="group" aria-label="Your hotkey">
              <Caps parts={requiredParts} pressedKeys={pressedKeys} big />
            </div>
          )}
        </Art>

        <div className="ob-body">
          <h2 className="ob-title">Pick your talk keys</h2>
          <p className="ob-sub">Hold them, speak, let go.</p>

          {conflict && (
            <HotkeyConflict
              message={`${formatComboForDisplay(conflict.combo)} is set aside for Command mode, where you hold it and say what to do with your text. Use it for dictation instead, and move Command mode to ${formatComboForDisplay(conflict.otherCombo)}?`}
              onSwap={() => applySwap(conflict)}
              onCancel={() => setConflict(null)}
            />
          )}

          <div className="ob-list tight" role="radiogroup" aria-label="Dictation hotkey">
            {HOTKEY_PRESETS.map((p) => {
              const on = selected.value === p.value;
              const custom = p.value === "custom";
              return (
                <Row
                  key={p.value}
                  on={on}
                  onSelect={() => choose(p.value)}
                  end={
                    custom && on ? (
                      <span className="ob-record">
                        {capturing ? (
                          <span className={`ob-record-msg${captureError ? " bad" : ""}`}>
                            {captureError || (IS_LINUX ? "Add a key like Space" : "Press your keys…")}
                          </span>
                        ) : (
                          <code>{customCombo ? formatComboForDisplay(customCombo) : "None yet"}</code>
                        )}
                        <button type="button" className="ob-pill sm" onClick={() => { setCaptureError(""); setCapturing(true); }}>
                          {capturing ? "Listening" : "Record"}
                        </button>
                      </span>
                    ) : (
                      <span className="ob-hint-inline">{custom ? "Record any combo" : PRESET_TAGS[p.value] || ""}</span>
                    )
                  }
                >
                  {custom ? "Your own keys" : <Caps parts={parseChordParts(p.value)} />}
                </Row>
              );
            })}
          </div>

          <TestPane test={test} title={title} sub={sub} placeholder="Your words land here" />

        </div>
      </div>
      <Nav
        onBack={onBack}
        onNext={onNext}
        note={
          usedInPageFallback
            ? `If ${hotkeyText} doesn't fire in other apps, switch to ${formatComboForDisplay("Ctrl+Shift+Space")} in Settings.`
            : IS_WINDOWS
              ? `Not responding? Security software may block it. Try ${formatComboForDisplay("Ctrl+Shift+Space")}.`
              : null
        }
      />
    </div>
  );
}

/* ───────────────────────── step: mouse ───────────────────────── */

export function DesktopMouse({ config, updateConfig, onBack, onNext }) {
  const test = useDictationTest();
  const mouseButton = config.mouse_button || "middle";
  // "Custom" is its own radio so choosing it shows a record prompt instead of
  // quietly pretending some side button was already picked.
  const [customPicked, setCustomPicked] = useState(mouseButton !== "middle");

  const buttonName = mouseButtonLabel(mouseButton);
  const clickVerb = /click$/i.test(buttonName) ? buttonName : `Click ${buttonName.toLowerCase()}`;

  let title;
  let sub;
  switch (test.state) {
    case "listening":
      title = "Listening — click again to stop";
      break;
    case "processing":
      title = "Transcribing…";
      break;
    case "done":
      title = "Got it!";
      break;
    case "too_short":
      title = "Too quick";
      sub = "Leave a moment between clicks.";
      break;
    case "silent":
      title = "Couldn't hear you";
      sub = "Speak up, or check your mic.";
      break;
    case "error":
      title = "Something went wrong";
      sub = test.errorMsg || "Try again.";
      break;
    default:
      title = customPicked && mouseButton === "middle" ? "Record a button above" : `${clickVerb} to start`;
      sub = customPicked && mouseButton === "middle" ? undefined : "Click again when you're done.";
  }

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charMouse} variant="mouse" floats={["hand", "bubble", "sparkle"]} />

        <div className="ob-body">
          <h2 className="ob-title">Or just click</h2>
          <p className="ob-sub">Click to start, click to stop. No holding.</p>

          <div className="ob-list" role="radiogroup" aria-label="Mouse button">
            <Row
              on={!customPicked}
              onSelect={() => {
                setCustomPicked(false);
                updateConfig({ ...config, mouse_button: "middle" });
              }}
              end={<span className="ob-hint-inline">The wheel button</span>}
            >
              Middle click
            </Row>
            <Row
              on={customPicked}
              onSelect={() => setCustomPicked(true)}
              end={
                customPicked ? (
                  <MouseButtonRecorder
                    value={mouseButton === "middle" ? null : mouseButton}
                    onChange={(v) => updateConfig({ ...config, mouse_button: v })}
                  />
                ) : (
                  <span className="ob-hint-inline">Record your own</span>
                )
              }
            >
              A side button
            </Row>
          </div>

          <ol className="ob-beats" aria-label="How it works">
            <li><Ico3d name="mouse" /><span>Click</span></li>
            <li className="gap" aria-hidden />
            <li><Ico3d name="mic" /><span>Talk</span></li>
            <li className="gap" aria-hidden />
            <li><Ico3d name="check-circle" /><span>Click again</span></li>
          </ol>

          <TestPane test={test} title={title} sub={sub} placeholder="Your words land here" />
        </div>
      </div>
      <Nav onBack={onBack} onNext={onNext} onSkip={onNext} />
    </div>
  );
}

/* ───────────────────────── step: done ───────────────────────── */

const TIPS = IS_ANDROID
  ? [
      { icon: "transforms", text: <>Select text, tap <b>Bulbul</b> to rewrite it.</> },
      { icon: "dictionary", text: <><b>Dictionary</b> and <b>Snippets</b> keep it your way.</> },
      { icon: "settings", text: <>Bubble, cleanup and theme live in Settings.</> },
    ]
  : [
      {
        icon: "transforms",
        text: (
          <>
            Select text, press <b>{displayPart(IS_MAC ? "Win" : "Alt")} + 1–6</b> to rewrite it.
          </>
        ),
      },
      { icon: "monitor", text: <>Close the window and I stay in the tray.</> },
      { icon: "settings", text: <>Everything else lives in Settings.</> },
    ];

export function DesktopDone({ onFinish, hotkey, language, sttSummary, telemetryEnabled, onToggleTelemetry }) {
  const hotkeyText = formatComboForDisplay(hotkey);
  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charDone} variant="done" floats={["heart-filled", "check-circle", "sparkle"]} />
        <div className="ob-body">
          <h2 className="ob-title">You're all set.</h2>
          <p className="ob-sub">
            {IS_ANDROID ? (
              <>Tap the floating bubble in any app and talk.</>
            ) : (
              <>
                Press <b className="ob-strong">{hotkeyText}</b> anywhere and talk.
              </>
            )}
          </p>

          <dl className="ob-recap" aria-label="Your setup">
            <div>
              <Ico3d name="account-key" />
              <dt>Transcription</dt>
              <dd>{sttSummary}</dd>
            </div>
            <div>
              <Ico3d name="case" />
              <dt>Language</dt>
              <dd>{language}</dd>
            </div>
          </dl>

          <ul className="ob-tips">
            {TIPS.map((t, i) => (
              <li key={i}>
                <Ico3d name={t.icon} className="ob-tip-ic" />
                <span>{t.text}</span>
              </li>
            ))}
          </ul>

          <label className="ob-opt">
            <span className={`toggle ${telemetryEnabled ? "on" : ""}`}>
              <input type="checkbox" checked={telemetryEnabled} onChange={(e) => onToggleTelemetry(e.target.checked)} />
              <span className="toggle-thumb" />
            </span>
            <span className="ob-opt-text">
              <b>Share anonymous usage stats</b>
              <span>Counts and error types only. Never your words, audio or apps.</span>
            </span>
          </label>
        </div>
      </div>
      <Nav onNext={onFinish} nextLabel="Open Bulbul" />
    </div>
  );
}
