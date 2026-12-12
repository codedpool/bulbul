// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useState } from "react";
import Combobox from "../components/Combobox.jsx";
import FeatureHero from "../components/FeatureHero.jsx";
import featureStyleImg from "../assets/feature-style.png";
import { IS_ANDROID } from "../platform.js";
import "./FlatPages.css";
import { useMascot } from "../mascot.js";

const APP_CATEGORY_OPTIONS = [
  { code: "personal", label: "Personal" },
  { code: "work", label: "Work" },
  { code: "email", label: "Email" },
  { code: "other", label: "Other" },
];

const CATEGORIES = [
  {
    id: "personal",
    label: "Personal messages",
    field: "style_personal",
    apps: ["WhatsApp", "Telegram", "Signal", "Messenger"],
    blurb: "Style applies in personal messengers.",
  },
  {
    id: "work",
    label: "Work messages",
    field: "style_work",
    apps: ["Slack", "Teams", "Discord"],
    blurb: "Style applies in work messaging tools.",
  },
  {
    id: "email",
    label: "Email",
    field: "style_email",
    apps: ["Outlook", "Thunderbird", "Gmail"],
    blurb: "Style applies in email clients.",
  },
  {
    id: "other",
    label: "Other",
    field: "style_other",
    apps: ["Anywhere else"],
    blurb: "Default style for everything outside the categories above.",
  },
];

const STYLES = [
  {
    id: "formal",
    label: "Formal.",
    rule: "Caps + Punctuation",
    sample: "Hey, are you free for lunch tomorrow? Let's do 12 if that works for you.",
  },
  {
    id: "casual",
    label: "Casual",
    rule: "Caps + Less punctuation",
    sample: "Hey are you free for lunch tomorrow? Let's do 12 if that works for you",
  },
  {
    id: "very_casual",
    label: "very casual",
    rule: "No Caps + Less punctuation",
    sample: "hey are you free for lunch tomorrow? let's do 12 if that works for you",
  },
];

const TONE_NAMES = { formal: "Formal", casual: "Casual", very_casual: "Very casual" };
const TONE_RULES = {
  formal: "Capitals and full punctuation",
  casual: "Capitals, lighter punctuation",
  very_casual: "No capitals, lighter punctuation",
};

function listApps(apps) {
  if (apps.length <= 1) return apps.join("");
  return `${apps.slice(0, -1).join(", ")} and ${apps[apps.length - 1]}`;
}

export default function StyleView({ config, updateConfig }) {
  const [activeCategory, setActiveCategory] = useState("personal");
  useMascot("page", `style-${activeCategory}`);

  if (!config) return null;
  const cat = CATEGORIES.find((c) => c.id === activeCategory) || CATEGORIES[0];
  const selected = config[cat.field] || "casual";

  async function pick(styleId) {
    await updateConfig({ ...config, [cat.field]: styleId });
  }

  async function toggleEnabled(next) {
    await updateConfig({ ...config, style_enabled: next });
  }

  async function setOverrides(next) {
    await updateConfig({ ...config, style_app_overrides: next });
  }

  if (!IS_ANDROID) {
    return (
      <div className="page style-page flat-page">
        <header className="page-header dictionary-header">
          <div>
            <h1>
              Style <span className="beta-badge">Beta</span>
            </h1>
            <p className="muted small">
              Bulbul notices which app you're dictating into and sets the tone to match: formal in email, relaxed in chat.
            </p>
          </div>
          <label className="style-master-toggle">
            <span className="muted small">{config.style_enabled ? "On" : "Off"}</span>
            <span className={`toggle ${config.style_enabled ? "on" : ""}`}>
              <input
                type="checkbox"
                checked={!!config.style_enabled}
                onChange={(e) => toggleEnabled(e.target.checked)}
              />
              <span className="toggle-thumb" />
            </span>
          </label>
        </header>

        <FeatureHero
          dismissKey="bulbul.style.hero.dismissed"
          title={<>One voice, <em>many tones.</em></>}
          blurb="Bulbul detects the app you're dictating into and adjusts the tone to match — formal in email, casual in chat."
          image={featureStyleImg}
        />

        <div className="fp-seg" role="radiogroup" aria-label="Kind of app">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={activeCategory === c.id}
              className={`fp-seg-btn ${activeCategory === c.id ? "on" : ""}`}
              onClick={() => setActiveCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>

        <p className="fp-where">
          {cat.id === "other" ? (
            <>Used in every other app.</>
          ) : (
            <>Used in {listApps(cat.apps)} and similar apps.</>
          )}{" "}
          <span className="fp-where-note">
            {config.style_enabled
              ? "Applied on top of your cleanup mode."
              : "Style is off, so this doesn't apply yet."}
          </span>
        </p>

        <div
          className={`fp-tones ${config.style_enabled ? "" : "off"}`}
          role="radiogroup"
          aria-label={`Tone for ${cat.label.toLowerCase()}`}
        >
          {STYLES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={selected === t.id}
              className={`fp-tone ${selected === t.id ? "on" : ""}`}
              disabled={!config.style_enabled}
              onClick={() => pick(t.id)}
            >
              <span className="fp-radio" aria-hidden />
              <span className="fp-tone-main">
                <span className="fp-tone-head">
                  <span className="fp-tone-name">{TONE_NAMES[t.id]}</span>
                  <span className="fp-tone-rule">{TONE_RULES[t.id]}</span>
                </span>
                <span className="fp-tone-sample">{t.sample}</span>
              </span>
            </button>
          ))}
        </div>

        <AppOverrides
          overrides={config.style_app_overrides || []}
          onChange={setOverrides}
          disabled={!config.style_enabled}
        />
      </div>
    );
  }

  const off = !config.style_enabled;
  return (
    <div className="page style-page m-style">
      <header className="m-style-head">
        <div className="m-style-title">
          <h1>
            Style <span className="beta-badge">Beta</span>
          </h1>
          <p>Bulbul reads which app you're dictating into and sets the tone to match.</p>
        </div>
        <label className="style-master-toggle" aria-label="Style on or off">
          <span className="muted small">{config.style_enabled ? "On" : "Off"}</span>
          <span className={`toggle ${config.style_enabled ? "on" : ""}`}>
            <input
              type="checkbox"
              checked={!!config.style_enabled}
              onChange={(e) => toggleEnabled(e.target.checked)}
            />
            <span className="toggle-thumb" />
          </span>
        </label>
      </header>

      <FeatureHero
        dismissKey="bulbul.style.hero.dismissed"
        title={<>One voice, <em>many tones.</em></>}
        blurb="Bulbul detects the app you're dictating into and adjusts the tone to match — formal in email, casual in chat."
        image={featureStyleImg}
      />

      <div className="m-style-cats" role="radiogroup" aria-label="Kind of app">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={activeCategory === c.id}
            className={`m-style-cat ${activeCategory === c.id ? "on" : ""}`}
            onClick={() => setActiveCategory(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>

      <p className="m-style-where">
        {cat.id === "other" ? (
          <>Used in every other app.</>
        ) : (
          <>Used in {listApps(cat.apps)} and similar apps.</>
        )}{" "}
        {off && <span className="m-style-off">Style is off, so this doesn't apply yet.</span>}
      </p>

      <div className={`m-style-stage ${off ? "off" : ""}`}>
        <div className="m-style-seg" role="radiogroup" aria-label={`Tone for ${cat.label.toLowerCase()}`}>
          {STYLES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={selected === t.id}
              className={`m-style-seg-btn ${selected === t.id ? "on" : ""}`}
              disabled={off}
              onClick={() => pick(t.id)}
            >
              {TONE_NAMES[t.id]}
            </button>
          ))}
        </div>
        <div className="m-style-chat" aria-live="polite">
          <div className="m-style-bubble">
            <p>{(STYLES.find((t) => t.id === selected) || STYLES[1]).sample}</p>
          </div>
          <span className="m-style-rule">{TONE_RULES[selected] || TONE_RULES.casual}</span>
        </div>
      </div>

      <AppOverrides
        overrides={config.style_app_overrides || []}
        onChange={setOverrides}
        disabled={off}
      />
    </div>
  );
}

function StyleCard({ style, selected, disabled, onSelect }) {
  return (
    <button
      className={`style-card ${selected ? "selected" : ""} ${disabled ? "disabled" : ""}`}
      onClick={onSelect}
      disabled={disabled}
    >
      <div className="style-card-top">
        <h3 className="style-card-title">{style.label}</h3>
        <p className="style-card-rule">{style.rule}</p>
      </div>
      <div className="style-sample">
        <p>{style.sample}</p>
      </div>
      {selected && <div className="style-card-check" aria-hidden>✓</div>}
    </button>
  );
}

function AppOverrides({ overrides, onChange, disabled }) {
  const [draftExe, setDraftExe] = useState("");
  const [draftCategory, setDraftCategory] = useState("work");
  const [open, setOpen] = useState(false);

  function add() {
    const exe = draftExe.trim();
    if (!exe) return;
    const stem = exe.toLowerCase().replace(/\.exe$/, "");
    const dedup = overrides.filter(
      (o) => o.exe.toLowerCase().replace(/\.exe$/, "") !== stem,
    );
    onChange([...dedup, { exe, category: draftCategory }]);
    setDraftExe("");
  }

  function remove(idx) {
    onChange(overrides.filter((_, i) => i !== idx));
  }

  function updateRow(idx, patch) {
    onChange(overrides.map((o, i) => (i === idx ? { ...o, ...patch } : o)));
  }

  return (
    <section className={`style-overrides ${disabled ? "disabled" : ""}`}>
      {(
        <button
          type="button"
          className="fp-disclose"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="fp-disclose-title">Custom apps</span>
          <span className="fp-disclose-count">
            {overrides.length > 0 ? `${overrides.length} set` : "None yet"}
          </span>
          <svg className="fp-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      )}
      {open && (<>
      <header className="style-overrides-header">
        <h3>Custom apps</h3>
        <p className="muted small">
          Map a specific app to a category. Overrides Bulbul's built-in
          mappings — useful when an app you use (e.g. Notion, Obsidian, Cursor)
          doesn't fit the defaults.
        </p>
      </header>

      {overrides.length > 0 && (
        <ul className="style-overrides-list">
          {overrides.map((ov, i) => (
            <li key={i} className="style-override-row">
              <input
                type="text"
                value={ov.exe}
                onChange={(e) => updateRow(i, { exe: e.target.value })}
                placeholder="App name"
                disabled={disabled}
              />
              <Combobox
                value={ov.category}
                options={APP_CATEGORY_OPTIONS}
                onChange={(code) => updateRow(i, { category: code })}
                disabled={disabled}
                width={140}
                ariaLabel={`Category for ${ov.exe}`}
              />
              <button
                type="button"
                className="style-override-remove"
                onClick={() => remove(i)}
                disabled={disabled}
                aria-label={`Remove ${ov.exe}`}
                title="Remove"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="style-override-add">
        <input
          type="text"
          value={draftExe}
          onChange={(e) => setDraftExe(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder="e.g. WhatsApp, Notion"
          disabled={disabled}
        />
        <Combobox
          value={draftCategory}
          options={APP_CATEGORY_OPTIONS}
          onChange={(code) => setDraftCategory(code)}
          disabled={disabled}
          width={140}
          ariaLabel="Category for new app"
        />
        <button
          type="button"
          className="primary"
          onClick={add}
          disabled={disabled || !draftExe.trim()}
        >
          Add
        </button>
      </div>
      </>)}
    </section>
  );
}
