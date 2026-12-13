// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { endpointKind, isPrivateHost } from "../provider.js";
import { IS_ANDROID, THIS_DEVICE } from "../platform.js";
import { ensureLocalModel, suggestedModelId } from "../localModels.js";
import { STT_PROVIDERS, LLM_PROVIDERS, OTHER_PROVIDER, providerForUrl } from "../providerCatalog.js";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AddModelDialog, LocalModelPicker, LocalModelsPane } from "./LocalModels.jsx";
import Combobox from "./Combobox.jsx";
import BrandIcon from "./BrandIcon.jsx";
import "./ProviderSetup.css";
import { useMascot } from "../mascot.js";
import Ico from "./Ico.jsx";
import { InfoTip } from "./SettingsKit.jsx";

// Where the data goes is the real difference between the options, so every
// one says it in plain words.

const plainIcon = {
  cloud: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.78A6 6 0 1 0 6 18.5" />
      <path d="M6 19h11.5" />
    </svg>
  ),
  network: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
      <path d="M7 7h.01M7 17h.01" />
    </svg>
  ),
  bolt: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
    </svg>
  ),
  chip: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
    </svg>
  ),
};

// Themed pack stand-ins; Groq and the other providers keep their own logos.
const PACK = { cloud: "cloud", network: "providers", chip: "monitor" };
const icon = Object.fromEntries(
  Object.entries(plainIcon).map(([k, v]) => [k, <Ico key={k} name={PACK[k]} size={22} fallback={v} />]),
);

const IDLE = { status: "idle", message: "" };

// Said once, plainly: a speech model only does the first step.
const INTRO = "Transcription turns your voice into text; cleanup polishes it. Groq does both by default.";

function Field({ id, label, hint, extra, children }) {
  return (
    <div className="ps-field">
      <div className="ps-field-head">
        <label htmlFor={id}>
          {label}
          {hint && <span className="ps-field-hint">{hint}</span>}
        </label>
        {extra}
      </div>
      {children}
    </div>
  );
}

// The button lives beside the "Server address" label; the result only takes
// room when there is one.
function TestButton({ state, onTest, disabled }) {
  return (
    <button
      type="button"
      className="ps-chip"
      onClick={onTest}
      disabled={disabled || state.status === "checking"}
    >
      {state.status === "checking" ? "Testing…" : "Test connection"}
    </button>
  );
}

function TestStatus({ state }) {
  if (state.status === "ok") return <p className="ps-test-status ps-ok" role="status">Connected</p>;
  if (state.status === "error") return <p className="ps-test-status ps-err" role="alert">{state.message}</p>;
  return null;
}

// ---------- state shared by the modal and the Settings page ----------

function useProviderDraft(config, updateConfig) {
  const [choice, setChoice] = useState("groq"); // groq | self | cloud | local
  const [localModel, setLocalModel] = useState("");
  const [stt, setStt] = useState({ url: "", model: "", key: "" });
  const [llmChoice, setLlmChoice] = useState("groq"); // groq | self | cloud
  const [llm, setLlm] = useState({ url: "", model: "", key: "" });
  // Which well-known provider the "Another cloud provider" form is on:
  // "" (not chosen yet), a catalog id, or OTHER_PROVIDER (type an address).
  const [sttProvider, setSttProvider] = useState("");
  const [llmProvider, setLlmProvider] = useState("");
  const [fallback, setFallback] = useState(true);
  const [sttTest, setSttTest] = useState(IDLE);
  const [llmTest, setLlmTest] = useState(IDLE);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // JSON of the draft as last loaded or saved; "" until the first load.
  const [baseline, setBaseline] = useState("");
  const current = JSON.stringify({ choice, localModel, stt, llmChoice, llm, fallback, sttProvider, llmProvider });
  const dirty = baseline !== "" && baseline !== current;

  const hasGroqKey = !!(config?.groq_api_key || "").trim();

  // What the form should show for a saved config. Also the baseline the
  // "unsaved changes" check compares against.
  function draftFromConfig(c) {
    return {
      choice:
        c.stt_provider === "openai_compatible" ? endpointKind(c.stt_endpoint_url) : c.stt_provider === "local" ? "local" : "groq",
      localModel: c.local_stt_model || suggestedModelId(c.language),
      stt: { url: c.stt_endpoint_url || "", model: c.stt_endpoint_model || "", key: c.stt_endpoint_key || "" },
      llmChoice: c.llm_provider === "openai_compatible" ? endpointKind(c.llm_endpoint_url) : "groq",
      llm: { url: c.llm_endpoint_url || "", model: c.llm_endpoint_model || "", key: c.llm_endpoint_key || "" },
      fallback: c.stt_cloud_fallback !== false,
      sttProvider:
        c.stt_provider === "openai_compatible" && endpointKind(c.stt_endpoint_url) === "cloud"
          ? providerForUrl(STT_PROVIDERS, c.stt_endpoint_url)
          : "",
      llmProvider:
        c.llm_provider === "openai_compatible" && endpointKind(c.llm_endpoint_url) === "cloud"
          ? providerForUrl(LLM_PROVIDERS, c.llm_endpoint_url)
          : "",
    };
  }

  // Load the saved settings. Called when the modal opens / the page mounts.
  function load() {
    const v = draftFromConfig(config || {});
    setChoice(v.choice);
    setLocalModel(v.localModel);
    setStt(v.stt);
    setLlmChoice(v.llmChoice);
    setLlm(v.llm);
    setSttProvider(v.sttProvider);
    setLlmProvider(v.llmProvider);
    setFallback(v.fallback);
    setBaseline(JSON.stringify(v));
    setSttTest(IDLE);
    setLlmTest(IDLE);
    setError("");
    setSaved(false);
  }

  function touch() {
    setError("");
    setSaved(false);
  }

  // Opening the cloud form: a local address left over from "A server I run"
  // doesn't belong there, so start clean; otherwise show the saved provider.
  function cloudStart(v, list, setV, setProvider) {
    const url = v.url.trim();
    if (url && endpointKind(url) === "self") {
      setV({ url: "", model: "", key: "" });
      setProvider("");
    } else {
      setProvider(url ? providerForUrl(list, url) : "");
    }
  }
  function pickChoice(next) {
    setChoice(next);
    if (next === "cloud") cloudStart(stt, STT_PROVIDERS, setStt, setSttProvider);
    setSttTest(IDLE);
    touch();
  }
  function pickLlm(next) {
    setLlmChoice(next);
    if (next === "cloud") cloudStart(llm, LLM_PROVIDERS, setLlm, setLlmProvider);
    setLlmTest(IDLE);
    touch();
  }
  // Choosing a provider fills in its address and a starting model. The key is
  // cleared so one provider's key is never sent to another.
  function pickProvider(list, current, id, setV, setProvider, setTest) {
    if (id === current) return;
    setProvider(id);
    const p = list.find((x) => x.id === id);
    setV({ url: p ? p.url : "", model: p ? p.model : "", key: "" });
    setTest(IDLE);
    touch();
  }
  function pickSttProvider(id) {
    pickProvider(STT_PROVIDERS, sttProvider, id, setStt, setSttProvider, setSttTest);
  }
  function pickLlmProvider(id) {
    pickProvider(LLM_PROVIDERS, llmProvider, id, setLlm, setLlmProvider, setLlmTest);
  }
  function editStt(patch) {
    setStt((s) => ({ ...s, ...patch }));
    setSttTest(IDLE);
    touch();
  }
  function editLlm(patch) {
    setLlm((s) => ({ ...s, ...patch }));
    setLlmTest(IDLE);
    touch();
  }
  function pickLocalModel(id) {
    setLocalModel(id);
    touch();
  }
  function editFallback(v) {
    setFallback(v);
    touch();
  }
  // A model was deleted in the manager. If the form was pointing at it, it
  // falls back to Groq, and the saved copy was already switched there, so the
  // page shouldn't claim there's something unsaved.
  function modelRemoved(id) {
    if (localModel !== id) return;
    if (choice === "local") setChoice("groq");
    setBaseline((b) => {
      try {
        const v = JSON.parse(b);
        if (v.choice === "local" && v.localModel === id) return JSON.stringify({ ...v, choice: "groq" });
      } catch {
        /* keep it */
      }
      return b;
    });
  }

  async function runTest(cmd, values, setState) {
    setState({ status: "checking", message: "" });
    try {
      await invoke(cmd, { url: values.url, model: values.model, key: values.key });
      setState({ status: "ok", message: "" });
    } catch (e) {
      setState({ status: "error", message: String(e) });
    }
  }

  // The plain-http-with-a-key rule is enforced by the backend too; catching
  // it here just saves a round trip.
  function addressProblem(v, needKey) {
    if (!v.url.trim()) return "Enter the server address.";
    if (!/^https?:\/\//i.test(v.url.trim())) return "The address needs to start with http:// or https://";
    if (!v.model.trim()) return "Enter the model name.";
    if (needKey && !v.key.trim()) return "This provider needs an API key.";
    try {
      const u = new URL(v.url.trim());
      if (v.key.trim() && u.protocol === "http:" && !isPrivateHost(u.hostname)) {
        return "Your key would be sent unencrypted. Use https:// for servers outside your own network.";
      }
    } catch {
      return "That address isn't a valid URL.";
    }
    return "";
  }

  // Resolves true when saved.
  async function save() {
    let problem = "";
    if (choice === "local") problem = localModel ? "" : "Pick a model to download.";
    else if (choice === "cloud" && !sttProvider) problem = "Choose a transcription provider.";
    else if (choice !== "groq") problem = addressProblem(stt, choice === "cloud");
    if (!problem && llmChoice === "cloud" && !llmProvider) problem = "Choose a cleanup provider.";
    if (!problem && llmChoice !== "groq") problem = addressProblem(llm, llmChoice === "cloud");
    if (problem) {
      setError(problem);
      return false;
    }
    setSaving(true);
    try {
      const patch = {
        stt_provider: choice === "groq" ? "groq" : choice === "local" ? "local" : "openai_compatible",
        stt_cloud_fallback: fallback && hasGroqKey,
        llm_provider: llmChoice === "groq" ? "groq" : "openai_compatible",
      };
      if (choice === "local") patch.local_stt_model = localModel;
      if (choice === "self" || choice === "cloud") {
        patch.stt_endpoint_url = stt.url.trim();
        patch.stt_endpoint_model = stt.model.trim();
        patch.stt_endpoint_key = stt.key.trim();
      }
      if (llmChoice !== "groq") {
        patch.llm_endpoint_url = llm.url.trim();
        patch.llm_endpoint_model = llm.model.trim();
        patch.llm_endpoint_key = llm.key.trim();
      }
      await updateConfig({ ...config, ...patch });
      // Start fetching in the background; the progress pill shows where it is.
      if (choice === "local") ensureLocalModel(localModel);
      setBaseline(current);
      setSaved(true);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return {
    choice, localModel, stt, llmChoice, llm, fallback, sttTest, llmTest, error, saving, saved, hasGroqKey,
    sttProvider, llmProvider, pickSttProvider, pickLlmProvider, dirty,
    load, pickChoice, pickLocalModel, pickLlm, editStt, editLlm, editFallback, modelRemoved, save,
    testStt: () => runTest("test_stt_endpoint", stt, setSttTest),
    testLlm: () => runTest("test_llm_endpoint", llm, setLlmTest),
  };
}

// ---------- the form itself ----------

// One step of a dictation (transcription, then cleanup). In the Settings page
// the steps hang off a rail, because the second really does follow the first.
// On the desktop Settings page the title stands alone and any detail sits behind
// an "i"; the setup dialog and the phone keep the one-line summary.
function Step({ id, title, lede, info, compact, children }) {
  return (
    <section className="ps-step" aria-labelledby={id}>
      <header className="ps-step-head">
        <h3 id={id}>
          {title}
          {compact && info && <InfoTip label={`More about ${title.toLowerCase()}`}>{info}</InfoTip>}
        </h3>
        {!compact && <p>{lede}</p>}
      </header>
      {children}
    </section>
  );
}

// "Where does this step run?" as one segmented control, not a stack of radio
// rows. Arrow keys move the choice, like a native radio group.
function RouteTabs({ label, value, routes, onChange }) {
  function onKeyDown(e) {
    const i = routes.findIndex((r) => r.value === value);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = routes[(i + step + routes.length) % routes.length];
    onChange(next.value);
    e.currentTarget.querySelector(`[data-route="${next.value}"]`)?.focus();
  }
  return (
    <div className="ps-seg" role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {routes.map((r) => (
        <button
          key={r.value}
          type="button"
          role="radio"
          data-route={r.value}
          aria-checked={value === r.value}
          tabIndex={value === r.value ? 0 : -1}
          className={`ps-seg-btn ${value === r.value ? "selected" : ""}`}
          onClick={() => onChange(r.value)}
        >
          {r.brand ? <BrandIcon id={r.brand} size={14} /> : icon[r.icon]}
          <span>{r.label}</span>
        </button>
      ))}
    </div>
  );
}

// The panel under the tabs: what the chosen route is, where your data goes,
// then its settings.
function RoutePanel({ route, children, extra }) {
  const where = (
    <p className={`ps-where ${route.where.icon === "chip" ? "ps-where-local" : ""} ${children ? "ps-where-inline" : ""}`}>
      {icon[route.where.icon]}
      {route.where.text}
    </p>
  );
  return (
    <div className="ps-route" role="group" aria-label={route.title}>
      <div className="ps-route-head">
        {route.brand && <BrandIcon id={route.brand} size={16} />}
        <strong>{route.title}</strong>
        {route.tag && <span className="ps-tag">{route.tag}</span>}
        {!children && route.hint && <span className="ps-route-hint">{route.hint}</span>}
        {/* A route with a form explains itself, so where the data goes shares
            the heading's row instead of taking two more lines of height. */}
        {children && where}
      </div>
      {!children && route.desc && <p className="ps-route-desc">{route.desc}</p>}
      {!children && where}
      {children}
      {extra}
    </div>
  );
}

// "Another cloud provider": provider on the left, API key on the right. The
// model (pre-filled) and Test button sit underneath; only "Other" shows the
// server address.
function CloudFields({ idp, providers, provider, onProvider, v, onEdit, test, onTest }) {
  const options = [
    ...providers.map((p) => ({ code: p.id, label: p.name, icon: <BrandIcon id={p.icon} size={16} /> })),
    {
      code: OTHER_PROVIDER,
      label: "Other (enter a server address)",
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.5 4.5" />
          <path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07l1.33-1.33" />
        </svg>
      ),
    },
  ];
  // The dropdown needs a value; until one is chosen it shows a prompt.
  const withPrompt = provider ? options : [{ code: "", label: "Choose a provider…" }, ...options];
  const other = provider === OTHER_PROVIDER;
  const chosen = !!provider;
  const entry = providers.find((p) => p.id === provider);
  return (
    <div className="ps-form">
      <div className="ps-row">
        <Field id={`${idp}-provider`} label="Provider">
          <Combobox value={provider} options={withPrompt} onChange={onProvider} width="100%" ariaLabel="Provider" />
        </Field>
        <Field
          id={`${idp}-key`}
          label="API key"
          extra={
            entry?.keyUrl ? (
              <button type="button" className="ps-link" onClick={() => openUrl(entry.keyUrl).catch(() => {})}>
                Get a key
              </button>
            ) : null
          }
        >
          <input
            id={`${idp}-key`}
            type="password"
            value={v.key}
            disabled={!chosen}
            placeholder={chosen ? "Paste your key" : "Choose a provider first"}
            onChange={(e) => onEdit({ key: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      </div>
      {other && (
        <Field id={`${idp}-url`} label="Server address">
          <input
            id={`${idp}-url`}
            type="text"
            value={v.url}
            placeholder="https://api.example.com/v1"
            onChange={(e) => onEdit({ url: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      )}
      {chosen && (
        <Field
          id={`${idp}-model`}
          label="Model"
          extra={
            <span className="ps-field-actions">
              <TestButton state={test} disabled={!v.url.trim() || !v.model.trim()} onTest={onTest} />
            </span>
          }
        >
          <input
            id={`${idp}-model`}
            type="text"
            value={v.model}
            placeholder="Model name"
            onChange={(e) => onEdit({ model: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      )}
      {chosen && <TestStatus state={test} />}
    </div>
  );
}

function ProviderForm({ d, variant, onManage, onAddOwn, groq }) {
  const pane = variant === "pane";
  const compact = pane && !IS_ANDROID;
  const { choice, stt, llmChoice, llm, fallback } = d;
  const noCleanup = llmChoice === "groq" && !d.hasGroqKey;
  const sttGroqKey = groq ? <GroqKey groq={groq} step="stt" /> : null;
  const llmGroqKey = groq ? <GroqKey groq={groq} step="llm" /> : null;

  const sttForm = (
    <div className="ps-form">
      <Field
        id="ps-stt-url"
        label="Server address"
        extra={
          <span className="ps-field-actions">
            <TestButton state={d.sttTest} disabled={!stt.url.trim() || !stt.model.trim()} onTest={d.testStt} />
          </span>
        }
      >
        <input
          id="ps-stt-url"
          type="text"
          value={stt.url}
          placeholder="http://localhost:11434/v1"
          onChange={(e) => d.editStt({ url: e.target.value })}
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      <div className="ps-row">
        <Field id="ps-stt-model" label="Model">
          <input
            id="ps-stt-model"
            type="text"
            value={stt.model}
            placeholder="whisper-1"
            onChange={(e) => d.editStt({ model: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <Field id="ps-stt-key" label="API key" hint="optional">
          <input
            id="ps-stt-key"
            type="password"
            value={stt.key}
            placeholder="If your server asks"
            onChange={(e) => d.editStt({ key: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      </div>
      <TestStatus state={d.sttTest} />
    </div>
  );

  const llmForm = (
    <div className="ps-form">
      <Field
        id="ps-llm-url"
        label="Server address"
        extra={
          <span className="ps-field-actions">
            <TestButton state={d.llmTest} disabled={!llm.url.trim() || !llm.model.trim()} onTest={d.testLlm} />
          </span>
        }
      >
        <input
          id="ps-llm-url"
          type="text"
          value={llm.url}
          placeholder="http://localhost:1234/v1"
          onChange={(e) => d.editLlm({ url: e.target.value })}
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      <div className="ps-row">
        <Field id="ps-llm-model" label="Model">
          <input
            id="ps-llm-model"
            type="text"
            value={llm.model}
            placeholder="qwen2.5-7b-instruct"
            onChange={(e) => d.editLlm({ model: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <Field id="ps-llm-key" label="API key" hint="optional">
          <input
            id="ps-llm-key"
            type="password"
            value={llm.key}
            placeholder="If your server asks"
            onChange={(e) => d.editLlm({ key: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
      </div>
      <TestStatus state={d.llmTest} />
    </div>
  );


  // Retrying on Groq needs a Groq key. Without one the switch is off and says
  // so, rather than looking on while there's nothing to retry on.
  const fallbackOn = fallback && d.hasGroqKey;
  const fallbackToggle =
    choice !== "groq" ? (
      <label className={`toggle-row ps-fallback ${d.hasGroqKey ? "" : "off"}`}>
        <span className="toggle-text">
          <span className="toggle-label">
            If transcription fails, retry on Groq
            {!d.hasGroqKey && <span className="ps-tag ps-tag-off">Groq disconnected</span>}
          </span>
          <span className="toggle-hint">
            {d.hasGroqKey ? (
              "Sends that recording to Groq, and tells you."
            ) : groq ? (
              <>
                Add your Groq key to turn this on.{" "}
                <button type="button" className="ps-link" onClick={(e) => { e.preventDefault(); d.pickChoice("groq"); }}>
                  Connect Groq
                </button>
              </>
            ) : (
              "Add your Groq key on the previous screen to turn this on."
            )}
          </span>
        </span>
        <span className={`toggle ${fallbackOn ? "on" : ""}`}>
          <input
            type="checkbox"
            checked={fallbackOn}
            disabled={!d.hasGroqKey}
            onChange={(e) => d.editFallback(e.target.checked)}
          />
          <span className="toggle-thumb" />
        </span>
      </label>
    ) : null;

  const sttRoutes = [
    {
      value: "groq", label: "Groq", icon: "bolt", brand: "groq", title: "Groq", tag: "Default",
      desc: "Fast, and free with your own key.",
      where: { icon: "cloud", text: "Audio is sent to Groq." },
    },
    {
      value: "cloud", label: "Cloud", icon: "cloud", title: "Another cloud provider", hint: "OpenAI, Together, Fireworks…",
      desc: "Pick a provider and paste your API key. Anything else works too, with its server address.",
      where: { icon: "cloud", text: "Audio is sent to that provider." },
    },
    {
      value: "self", label: "My server", icon: "network", title: "A server I run", hint: "Ollama, whisper.cpp…",
      desc: "Any server on your network that speaks the OpenAI transcription API.",
      where: { icon: "network", text: "Audio goes only to the address you enter." },
    },
    {
      value: "local", label: "On device", icon: "chip", title: `A model on ${THIS_DEVICE}`, hint: "Works offline",
      desc: "Download a speech model once and transcribe without the internet.",
      where: { icon: "chip", text: `Audio never leaves ${THIS_DEVICE}.` },
    },
  ];
  const llmRoutes = [
    {
      value: "groq", label: "Groq", icon: "bolt", brand: "groq", title: "Groq", tag: "Default",
      where: { icon: "cloud", text: "Your transcript text is sent to Groq." },
    },
    {
      value: "cloud", label: "Cloud", icon: "cloud", title: "Another cloud provider", hint: "OpenAI, Claude, Gemini…",
      desc: "Pick a provider and paste your API key. Anything else works too, with its server address.",
      where: { icon: "cloud", text: "Your transcript text is sent to that provider." },
    },
    {
      value: "self", label: "My server", icon: "network", title: "A server I run", hint: "Ollama, LM Studio…",
      desc: "Any OpenAI-compatible chat server.",
      where: { icon: "network", text: "Text goes only to the address you enter." },
    },
  ];
  const sttRoute = sttRoutes.find((r) => r.value === choice) || sttRoutes[0];
  const llmRoute = llmRoutes.find((r) => r.value === llmChoice) || llmRoutes[0];

  return (
    <div className={`ps-flow ${pane ? "ps-flow-pane" : ""}`}>
      <Step id="ps-stt-title" title="Transcription" lede="Turns your voice into text." compact={compact}>
        <RouteTabs label="Transcription provider" value={choice} routes={sttRoutes} onChange={d.pickChoice} />
        <RoutePanel route={sttRoute} extra={choice === "groq" ? sttGroqKey : null}>
          {choice === "self" && sttForm}
          {choice === "cloud" && (
            <CloudFields
              idp="ps-stt-cloud" providers={STT_PROVIDERS} provider={d.sttProvider}
              onProvider={d.pickSttProvider} v={stt} onEdit={d.editStt}
              test={d.sttTest} onTest={d.testStt}
            />
          )}
          {choice === "local" && <LocalModelPicker selected={d.localModel} onSelect={d.pickLocalModel} showState onManage={onManage} onAddOwn={onAddOwn} onNone={() => d.pickChoice("groq")} />}
        </RoutePanel>
        {pane && fallbackToggle}
      </Step>

      <Step
        id="ps-clean-title"
        title="Cleanup"
        lede="Punctuation, filler words and polish. Needs a language model."
        info="Punctuation, filler words and polish. Needs a language model."
        compact={compact}
      >
        <RouteTabs label="Cleanup provider" value={llmChoice} routes={llmRoutes} onChange={d.pickLlm} />
        {/* One Groq key serves both steps, so it shows once, under Transcription. */}
        <RoutePanel route={llmRoute} extra={llmChoice === "groq" && choice !== "groq" ? llmGroqKey : null}>
          {llmChoice === "self" && llmForm}
          {llmChoice === "cloud" && (
            <CloudFields
              idp="ps-llm-cloud" providers={LLM_PROVIDERS} provider={d.llmProvider}
              onProvider={d.pickLlmProvider} v={llm} onEdit={d.editLlm}
              test={d.llmTest} onTest={d.testLlm}
            />
          )}
        </RoutePanel>
        {!pane && fallbackToggle}
        {noCleanup && (
          <p className="ps-note ps-note-warn">
            No cleanup set. Your words are typed as you said them.
          </p>
        )}
      </Step>
    </div>
  );
}

// ---------- modal (setup wizard) ----------

export default function ProviderSetupModal({ open, config, updateConfig, onClose }) {
  const d = useProviderDraft(config, updateConfig);
  const cardRef = useRef(null);

  // Layout effect so the first painted frame already shows the saved choice.
  useLayoutEffect(() => {
    if (open) d.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Escape closes; Tab stays inside the dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Tab" && cardRef.current) {
        const nodes = cardRef.current.querySelectorAll(
          'button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
        );
        if (!nodes.length) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    // One frame later, once the saved choice has been rendered as checked.
    const raf = requestAnimationFrame(() => {
      cardRef.current?.querySelector('input[type="radio"]:checked')?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="ps-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ps-card" role="dialog" aria-modal="true" aria-labelledby="ps-title" ref={cardRef}>
        <header className="ps-head">
          <h2 id="ps-title">Transcription and cleanup</h2>
          <p>{INTRO}</p>
        </header>

        <div className="ps-body">
          <ProviderForm d={d} variant="modal" />
        </div>

        <footer className="ps-foot">
          {d.error && <span className="ps-err ps-foot-err" role="alert">{d.error}</span>}
          <button type="button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="primary"
            disabled={d.saving}
            onClick={async () => {
              if (await d.save()) onClose();
            }}
          >
            {d.saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}

// ---------- Settings > Providers page ----------

// Groq's key lives with Groq: it shows on the Groq tab of each step and
// nowhere else. It saves by itself (after checking the key works), separately
// from the rest of the page.
function GroqKey({ groq, step = "stt" }) {
  const { hasKey, draftKey, setDraftKey, saveKey, removeKey, canRemove, keyState, keyError, setKeyState, editing, setEditing } = groq;
  useEffect(() => {
    if (keyState === "valid") setEditing(false);
  }, [keyState, setEditing]);
  const open = editing || !hasKey;
  return (
    <div className="ps-groq">
      <div className="ps-groq-line">
        <span className={`lm-dot ${hasKey ? "ok" : ""}`} aria-hidden />
        <span className="ps-groq-state">{hasKey ? "Groq key connected" : "Groq isn't connected"}</span>
        {!hasKey && (
          <button type="button" className="ps-link" onClick={() => openUrl("https://console.groq.com/keys").catch(() => {})}>
            Get a free key
          </button>
        )}
        {hasKey && !open && (
          <span className="ps-groq-actions">
            <button type="button" className="ps-link" onClick={() => setEditing(true)}>Change key</button>
            <button
              type="button"
              className="ps-link ps-link-quiet"
              disabled={!canRemove}
              onClick={removeKey}
            >
              Remove
            </button>
            {!canRemove && !IS_ANDROID && (
              <InfoTip label="Why the key can't be removed yet">
                {step === "llm"
                  ? "Transcription still uses this key. Choose another way to transcribe and save, then you can remove it."
                  : "Transcription is set to Groq. Choose another way to transcribe and save, then you can remove the key."}
              </InfoTip>
            )}
          </span>
        )}
      </div>
      {hasKey && !open && !canRemove && IS_ANDROID && (
        <p className="ps-groq-note">
          {step === "llm"
            ? "Transcription still uses this key. Choose another way to transcribe and save, then you can remove it."
            : "Transcription is set to Groq. Choose another way to transcribe and save, then you can remove the key."}
        </p>
      )}
      {open && (
        <div className="ps-groq-edit">
          <input
            type="password"
            value={draftKey}
            placeholder="gsk_…"
            aria-label="Groq API key"
            onChange={(e) => { setDraftKey(e.target.value); setKeyState("idle"); }}
            spellCheck={false}
            autoComplete="off"
          />
          <button type="button" className="primary" disabled={!draftKey.trim() || keyState === "checking"} onClick={saveKey}>
            {keyState === "checking" ? "Checking…" : hasKey ? "Update" : "Save"}
          </button>
          {hasKey && (
            <button type="button" onClick={() => { setEditing(false); setKeyState("idle"); }}>Cancel</button>
          )}
        </div>
      )}
      {open && keyState === "invalid" && <p className="ps-err" role="alert">{keyError}</p>}
    </div>
  );
}

export function ProviderSetupPane({ config, updateConfig, guardRef, groq }) {
  const d = useProviderDraft(config, updateConfig);
  // One bird per way of transcribing: Groq, another cloud, my own server, this device.
  useMascot("settings", `providers-${d.choice}`);
  // "main" is the form; "models" is the on-device model manager laid over it.
  const [view, setView] = useState("main");
  const [adding, setAdding] = useState(false);
  const [editingKey, setEditingKey] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    rootRef.current?.closest(".settings-modal-pane")?.scrollTo({ top: 0 });
  }, [view]);

  useLayoutEffect(() => {
    d.load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Kept current on every render so `save` never closes over stale edits.
  useEffect(() => {
    if (guardRef) guardRef.current = { dirty: d.dirty, save: d.save };
  });
  useEffect(
    () => () => {
      if (guardRef) guardRef.current = null;
    },
    [guardRef]
  );

  // The dialog sits over whichever view is showing; picking "Add your own
  // model" in the dropdown and the button on the manager open the same one.
  const addDialog = adding && (
    <AddModelDialog
      config={config}
      updateConfig={updateConfig}
      onClose={() => setAdding(false)}
      onAdded={(id) => d.pickLocalModel(id)}
    />
  );

  if (view === "models") {
    return (
      <div className="ps-pane ps-sheet" ref={rootRef}>
        <header className="ps-sheet-head">
          <button type="button" className="ps-back" onClick={() => setView("main")}>
            <svg width="7" height="11" viewBox="0 0 7 11" aria-hidden>
              <path d="M6 1L1.5 5.5 6 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Providers
          </button>
          <div className="ps-sheet-title">
            <h3>Models on {THIS_DEVICE}</h3>
            <p>Download once, then dictate offline.</p>
          </div>
        </header>
        <LocalModelsPane
          config={config}
          updateConfig={updateConfig}
          embedded
          selectedId={d.choice === "local" ? d.localModel : null}
          onPick={(id) => {
            d.pickLocalModel(id);
            setView("main");
          }}
          onGone={d.modelRemoved}
          onAddOwn={IS_ANDROID ? undefined : () => setAdding(true)}
        />
        {addDialog}
      </div>
    );
  }

  return (
    <div className="ps-pane" ref={rootRef}>
      <ProviderForm
        d={d}
        variant="pane"
        onManage={() => setView("models")}
        onAddOwn={IS_ANDROID ? undefined : () => setAdding(true)}
        groq={groq && { ...groq, editing: editingKey, setEditing: setEditingKey }}
      />
      {addDialog}
      <div className={`ps-pane-foot ${d.dirty ? "dirty" : ""}`}>
        <span className="ps-foot-status" role="status">
          {d.error ? (
            <span className="ps-err" role="alert">{d.error}</span>
          ) : d.dirty ? (
            <span className="ps-unsaved">Unsaved changes</span>
          ) : d.saved ? (
            <span className="ps-ok">Saved</span>
          ) : null}
        </span>
        {d.dirty && (
          <button type="button" disabled={d.saving} onClick={() => d.load()}>
            Discard
          </button>
        )}
        <button type="button" className="primary" disabled={d.saving || !d.dirty} onClick={() => d.save()}>
          {d.saving ? "Saving…" : "Save changes"}
        </button>
      </div>
    </div>
  );
}
