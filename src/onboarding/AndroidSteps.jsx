// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// The Android setup steps that come after the native permission screens: name,
// bubble look, and the live dictation rehearsal. They share the look of the
// desktop wizard (DesktopSteps.jsx: free-standing bird on a halo, themed icons,
// a pinned headline, hairline rows). The key, language and finish steps are the
// desktop components, reflowed to one column by onboarding-android-v2.css.
//
// NOTE: like DesktopSteps.jsx, this module and OnboardingWizard.jsx import each
// other; that is safe because the wizard exports are only read inside render
// functions and effects, never at module top level.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import bulbulMark from "../assets/bulbul-mark.png";
import charWelcome from "../assets/onboarding/welcome.webp";
import charLanguage from "../assets/onboarding/language.webp";
import chickLook from "../assets/mascot/general-look.webp";
import vcPrivacy from "../assets/onboarding/vc-privacy.webp";
import vcOpen from "../assets/onboarding/vc-open.webp";
import vcTime from "../assets/onboarding/vc-time.webp";
import { THIS_DEVICE } from "../platform.js";
import { Art, Ico3d, Nav } from "./DesktopSteps.jsx";
import { SAMPLE_LINE, encodeWav } from "./OnboardingWizard.jsx";
import "./onboarding-android-v2.css";

/* ───────────────────────── step: name ───────────────────────── */

const PERKS = [
  { img: vcPrivacy, title: "Your key, your audio", text: "Speech goes straight to your own account." },
  { img: vcOpen, title: "Free and open source", text: "GPL-3.0 and on GitHub. Read every line." },
  { img: vcTime, title: "Two-minute setup", text: "A key, a language, a quick test. That's it." },
];

export function AndroidName({ config, updateConfig, onBack, onNext }) {
  const [name, setName] = useState(config?.display_name || "");

  function commitAndNext() {
    const trimmed = name.trim();
    if (trimmed !== (config?.display_name || "")) updateConfig({ ...config, display_name: trimmed });
    onNext();
  }

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charWelcome} variant="welcome" floats={["mic", "bubble", "sparkle"]} />
        <div className="ob-body">
          <h2 className="ob-title">What should I call you?</h2>
          <p className="ob-sub">Optional. Your name stays on {THIS_DEVICE}.</p>

          <input
            id="ob-name-input"
            type="text"
            className="ob-input"
            placeholder="First name"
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
        </div>
      </div>
      <Nav onBack={onBack} onNext={commitAndNext} />
    </div>
  );
}

/* ───────────────────────── step: bubble look ───────────────────────── */

// Live-tunes the same config.overlay_size / overlay_opacity fields Settings →
// Overlay uses, so what you see here is what the real floating bubble becomes.
// The tile matches BubbleView's own drawing (a black rounded square, bird at
// 56%), see .onb-pill-demo in onboarding.css.
export function AndroidBubble({ config, updateConfig, onBack, onNext }) {
  const opacityPct = Math.round((config.overlay_opacity ?? 0.65) * 100);
  const size = config.overlay_size ?? 52;
  const pct = (v, lo, hi) => `${((v - lo) / (hi - lo)) * 100}%`;

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={chickLook} variant="bubble" floats={["sliders", "sparkle"]}>
          <div className="ob-live" aria-hidden>
            <div
              className="onb-pill-demo"
              style={{ width: `${size}px`, height: `${size}px`, opacity: opacityPct / 100 }}
            >
              <img src={bulbulMark} alt="" />
            </div>
          </div>
        </Art>
        <div className="ob-body">
          <h2 className="ob-title">Make the bubble yours</h2>
          <p className="ob-sub">Drag and watch it change.</p>

          <div className="ob-sliders">
            <label className="ob-slider">
              <Ico3d name="eye" />
              <span className="ob-slider-name">Opacity</span>
              <input
                type="range"
                min="30"
                max="100"
                step="5"
                value={opacityPct}
                style={{ "--p": pct(opacityPct, 30, 100) }}
                onChange={(e) => updateConfig({ ...config, overlay_opacity: Number(e.target.value) / 100 })}
                aria-label="Bubble opacity"
              />
              <span className="ob-slider-val">{opacityPct}%</span>
            </label>
            <label className="ob-slider">
              <Ico3d name="maximize" />
              <span className="ob-slider-name">Size</span>
              <input
                type="range"
                min="44"
                max="96"
                step="4"
                value={size}
                style={{ "--p": pct(size, 44, 96) }}
                onChange={(e) => updateConfig({ ...config, overlay_size: Number(e.target.value) })}
                aria-label="Bubble size"
              />
              <span className="ob-slider-val">{size}</span>
            </label>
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

/* ───────────────────────── step: try it ───────────────────────── */

const PROMPTS = {
  idle: "Tap the bubble to start.",
  listening: "Listening. Tap again to stop.",
  processing: "Cleaning it up…",
  done: "That's how it feels in any app.",
  empty: "Didn't catch that. Try again.",
  error: "Something went wrong. Tap to retry.",
};

// A rehearsal that follows the real bubble's own gesture (one tap starts, a
// second tap stops) and real transcription: the webview records the mic, encodes
// WAV itself and hands it to transcribe_dictate_sample, the same chain the
// service uses. Only the landing spot differs: the text shows in the field
// below instead of being typed into another app.
export function AndroidTry({ onBack, onNext }) {
  const [phase, setPhase] = useState("idle"); // idle | listening | processing | done | empty | error
  const [resultText, setResultText] = useState("");
  const [errorText, setErrorText] = useState("");
  const audioCtxRef = useRef(null);
  const streamRef = useRef(null);
  const processorRef = useRef(null);
  const sourceRef = useRef(null);
  const gainRef = useRef(null);
  const chunksRef = useRef([]);
  const timersRef = useRef([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach(clearTimeout);
      teardownAudio();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function schedule(fn, ms) {
    timersRef.current.push(setTimeout(fn, ms));
  }

  function teardownAudio() {
    try { processorRef.current?.disconnect(); } catch {}
    try { sourceRef.current?.disconnect(); } catch {}
    try { gainRef.current?.disconnect(); } catch {}
    try { streamRef.current?.getTracks().forEach((t) => t.stop()); } catch {}
    try { audioCtxRef.current?.close(); } catch {}
    processorRef.current = null;
    sourceRef.current = null;
    gainRef.current = null;
    streamRef.current = null;
    audioCtxRef.current = null;
  }

  async function startListening() {
    setErrorText("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      // A ScriptProcessorNode only runs while it reaches the destination, so
      // it goes through a zero-gain node: the mic is never played back.
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      chunksRef.current = [];
      processor.onaudioprocess = (e) => {
        chunksRef.current.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      streamRef.current = stream;
      audioCtxRef.current = ctx;
      sourceRef.current = source;
      processorRef.current = processor;
      gainRef.current = silentGain;
      setPhase("listening");
    } catch {
      setErrorText("Couldn't reach the microphone.");
      setPhase("error");
      schedule(() => setPhase("idle"), 2200);
    }
  }

  async function stopAndTranscribe() {
    const ctx = audioCtxRef.current;
    const sampleRate = ctx?.sampleRate || 48000;
    const chunks = chunksRef.current;
    chunksRef.current = [];
    teardownAudio();

    if (chunks.length === 0) {
      setPhase("idle");
      return;
    }
    setPhase("processing");
    try {
      const wav = encodeWav(chunks, sampleRate);
      const text = await invoke("transcribe_dictate_sample", { wavBytes: Array.from(wav) });
      if (!text || !text.trim()) {
        setPhase("empty");
        schedule(() => setPhase("idle"), 1800);
        return;
      }
      setResultText(text.trim());
      setPhase("done");
    } catch (err) {
      setErrorText(typeof err === "string" ? err : "Transcription failed.");
      setPhase("error");
      schedule(() => setPhase("idle"), 2400);
    }
  }

  function handleTap() {
    if (phase === "listening") {
      stopAndTranscribe();
    } else if (phase !== "processing") {
      setResultText("");
      startListening();
    }
  }

  const prompt = phase === "error" && errorText ? errorText : PROMPTS[phase];
  const fieldText =
    phase === "done" ? resultText : phase === "listening" ? "Listening…" : phase === "processing" ? "Cleaning it up…" : "";

  return (
    <div className="ob-step">
      <div className="ob-grid">
        <Art art={charLanguage} variant="try" floats={["mic", "bubble", "sparkle"]} />
        <div className="ob-body">
          <h2 className="ob-title">Try it yourself</h2>
          <p className="ob-sub">Tap the bubble, say this, tap again.</p>

          <div className="ob-say-this">
            <p className="ob-sample">“{SAMPLE_LINE}”</p>
          </div>

          <div className="ob-try">
            <div className="onb-dictate-pill-wrap">
              {phase === "idle" && <span className="onb-dictate-invite" aria-hidden />}
              <button
                type="button"
                className={`onb-dictate-pill state-${phase}`}
                onClick={handleTap}
                aria-label={phase === "listening" ? "Tap to stop and transcribe" : "Tap to start dictating"}
              >
                <img src={bulbulMark} alt="" />
              </button>
            </div>
            <p className={`ob-try-prompt state-${phase}`} role="status" aria-live="polite">{prompt}</p>
          </div>

          <div className={`ob-try-field state-${phase}`}>
            <span className={`ob-try-text${phase === "done" ? " filled" : ""}`}>
              {fieldText || "Your words land here"}
            </span>
            {phase === "done" && <span className="onb-dictate-cursor" aria-hidden />}
          </div>
        </div>
      </div>
      <Nav onBack={onBack} onNext={onNext} />
    </div>
  );
}
