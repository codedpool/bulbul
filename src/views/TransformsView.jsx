// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import FeatureHero from "../components/FeatureHero.jsx";
import HowToCard from "../components/HowToCard.jsx";
import ConfirmDialog from "../components/ConfirmDialog.jsx";
import { IS_MAC, IS_ANDROID, META_KEY_NAME } from "../platform.js";
import featureTransformsImg from "../assets/feature-transforms.png";
import "./FlatPages.css";
import { useMascot } from "../mascot.js";
import Ico from "../components/Ico.jsx";

const TRANSFORMS_HERO_SAMPLES = [
  { trigger: "Polish", expansion: "Fix grammar, tighten flow, keep meaning." },
  { trigger: "Make formal", expansion: "Rewrite in a professional register." },
  { trigger: "Bullet points", expansion: "Restructure prose as a clean list." },
];

export default function TransformsView() {
  const [transforms, setTransforms] = useState([]);
  const [slotStatuses, setSlotStatuses] = useState([]);
  // The caution pose shows while a shortcut conflict warning is on the page.
  useMascot("page", slotStatuses.some((s) => s && !s.registered) ? "transforms-caution" : "transforms");
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null | { id?, name, description, system_prompt }

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const [rows, statuses] = await Promise.all([
        invoke("list_transforms"),
        invoke("list_transform_slot_statuses"),
      ]);
      setTransforms(rows);
      setSlotStatuses(statuses || []);
    } catch (e) {
      console.error("transforms load failed", e);
    } finally {
      setLoading(false);
    }
  }

  function statusForTransform(id) {
    return slotStatuses.find((s) => s.transform_id === id) || null;
  }

  async function saveTransform(payload) {
    if (payload.id) {
      await invoke("update_transform", {
        id: payload.id,
        name: payload.name,
        description: payload.description,
        systemPrompt: payload.system_prompt,
        hotkey: payload.hotkey ?? null,
      });
    } else {
      await invoke("add_transform", {
        name: payload.name,
        description: payload.description,
        systemPrompt: payload.system_prompt,
        hotkey: payload.hotkey ?? null,
      });
    }
    setEditing(null);
    await load();
  }

  // Dialog state: each pending confirmation drives a themed ConfirmDialog.
  const [pendingDeleteId, setPendingDeleteId] = useState(null);
  const [confirmingReset, setConfirmingReset] = useState(false);

  function remove(id) {
    setPendingDeleteId(id);
  }

  async function confirmDelete() {
    const id = pendingDeleteId;
    setPendingDeleteId(null);
    if (id == null) return;
    await invoke("delete_transform", { id });
    if (editing?.id === id) setEditing(null);
    await load();
  }

  async function setDefault(id) {
    await invoke("set_default_transform", { id });
    await load();
  }

  function resetAll() {
    setConfirmingReset(true);
  }

  async function confirmReset() {
    setConfirmingReset(false);
    await invoke("reset_transforms");
    setEditing(null);
    await load();
  }

  // Android, editing: replace the whole page with a full-screen editor
  // instead of the inline card desktop uses. The inline card sits between
  // the hero and the grid in normal page flow — on a phone, with the
  // keyboard open, there isn't enough visible height left to reach the
  // System prompt field or the Save button, and long prompts scroll inside
  // a cramped box instead of the page itself. A dedicated full-screen view
  // (same master/detail pattern as Scratchpad's editor) gives the prompt
  // real room and lets normal page scroll — not a nested scroll box — carry
  // the focused field into view above the keyboard.
  if (IS_ANDROID && editing) {
    return (
      <div className="page transforms-page">
        <TransformEditor initial={editing} onSave={saveTransform} onCancel={() => setEditing(null)} />
      </div>
    );
  }

  return (
    <div className={`page transforms-page ${IS_ANDROID ? "" : "flat-page"}`}>
      <header className="page-header dictionary-header">
        <div>
          <h1>Transforms</h1>
          <p className="muted small">
            {IS_ANDROID
              ? "One-tap rewrite styles — polish, retone, or restructure. The one marked default is what Bulbul uses everywhere else."
              : `Select text anywhere, press ${IS_MAC ? "⌘1 through ⌘6" : "Alt+1 through Alt+6"}, and Bulbul rewrites it — polish, retone, or restructure.`}
          </p>
        </div>
        <div className="header-actions">
          <button onClick={resetAll} title="Reset to default transforms">
            <ResetIcon /> Reset to defaults
          </button>
          <button
            className="primary"
            onClick={() => setEditing({ name: "", description: "", system_prompt: "" })}
          >
            <PlusIcon /> Create new
          </button>
        </div>
      </header>

      <FeatureHero
        dismissKey="bulbul.transforms.hero.dismissed"
        title={
          IS_ANDROID ? (
            <>Rewrite any text — <em>right from the menu.</em></>
          ) : (
            <>Rewrite anything you write — with <em>one hotkey.</em></>
          )
        }
        samples={TRANSFORMS_HERO_SAMPLES}
        image={featureTransformsImg}
      />

      {/* Superseded by the FeatureHero banner photo above — kept here,
          not deleted, in case the image treatment doesn't cover this
          ground well enough and the explicit steps need to come back.
      {IS_ANDROID && (
        <HowToCard title="How transforms work" storageKey="bulbul.transforms.howto">
          <ol className="howto-steps">
            <li>Select text in any app.</li>
            <li>
              In the pop-up toolbar (Copy · Paste · …), tap <strong>Bulbul</strong> — it may
              be under the ⋮ / "More" button.
            </li>
            <li>Pick a style below. Bulbul rewrites the selection in place.</li>
          </ol>
          <p className="howto-tip">
            Each card's prompt is exactly what the AI is told to do — tap a card to edit it, or create your own.
          </p>
        </HowToCard>
      )}
      */}

      <BindingFailureBanner
        slotStatuses={slotStatuses}
        transforms={transforms}
        loading={loading}
      />

      {editing && (
        <TransformEditor
          initial={editing}
          onSave={saveTransform}
          onCancel={() => setEditing(null)}
        />
      )}

      {loading ? (
        <div className="empty-state"><p className="muted">Loading…</p></div>
      ) : transforms.length === 0 ? (
        <div className="empty-state">
          <p>No transforms yet. Click "Create new" or "Reset to defaults".</p>
        </div>
      ) : (
        IS_ANDROID ? (
          <ul className="m-tf-list">
            {transforms.map((t) => (
              <TransformItem
                key={t.id}
                transform={t}
                onEdit={() => setEditing(t)}
                onDelete={() => remove(t.id)}
                onSetDefault={() => setDefault(t.id)}
              />
            ))}
          </ul>
        ) : (
          <ul className="fp-list">
            {transforms.map((t) => (
              <TransformRow
                key={t.id}
                transform={t}
                slotStatus={statusForTransform(t.id)}
                onEdit={() => setEditing(t)}
                onDelete={() => remove(t.id)}
              />
            ))}
          </ul>
        )
      )}

      <ConfirmDialog
        open={pendingDeleteId !== null}
        title="Delete this transform?"
        message="This can't be undone."
        confirmLabel="Delete"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setPendingDeleteId(null)}
      />
      <ConfirmDialog
        open={confirmingReset}
        title="Reset to default transforms?"
        message="This deletes any custom transforms you've added. Defaults will be restored."
        confirmLabel="Reset"
        danger
        onConfirm={confirmReset}
        onCancel={() => setConfirmingReset(false)}
      />
    </div>
  );
}

// Translate Windows' raw RegisterHotKey error text into something a
// non-technical user can act on. Falls back to the raw error if we can't
// recognise it (better than silently swallowing).
function humanizeBindingError(raw) {
  if (!raw) return "another app on your computer is already using this combo";
  const s = raw.toLowerCase();
  if (s.includes("already") || s.includes("1409")) {
    return "another app is already using this combo";
  }
  if (s.includes("access") || s.includes("denied")) {
    return "Windows denied the registration (try restarting Bulbul as the same user)";
  }
  if (s.includes("not representable")) {
    return "this combo isn't a Windows-valid shortcut";
  }
  return raw;
}

function BindingFailureBanner({ slotStatuses, transforms, loading }) {
  if (loading) return null;
  const blocked = slotStatuses.filter((s) => s && !s.registered);
  if (blocked.length === 0) return null;
  const transformById = new Map(transforms.map((t) => [t.id, t]));
  return (
    <div className="transforms-binding-banner" role="status">
      <div className="transforms-binding-banner-head">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
          className="transforms-binding-banner-icon"
        >
          <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
        <div>
          <strong>
            {blocked.length === 1
              ? "1 transform shortcut couldn't be claimed"
              : `${blocked.length} transform shortcuts couldn't be claimed`}
          </strong>
          <p className="muted small">
            Windows only lets one app own each global hotkey, and another
            app on your computer registered first. The transforms below
            still work — you can still trigger them by clicking their
            card — the keyboard shortcut just won't fire until the
            conflict is resolved.
          </p>
        </div>
      </div>
      <ul className="transforms-binding-banner-list">
        {blocked.map((s) => {
          const t = transformById.get(s.transform_id);
          return (
            <li key={s.transform_id}>
              <code className="transforms-binding-combo">{s.combo}</code>
              {t && (
                <span className="transforms-binding-name">{t.name}</span>
              )}
              <span className="transforms-binding-reason">
                — {humanizeBindingError(s.error)}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="transforms-binding-banner-hint muted small">
        Common culprits: OBS, Steam, AutoHotkey scripts, screenshot tools,
        and launcher apps. Close or reconfigure the offender, then click{" "}
        <em>Reset to defaults</em> above to retry.
      </div>
    </div>
  );
}

// Desktop list row. The shortcut is drawn as keycaps, since that is what a
// person looks for; everything else is plain text on one hairline-separated
// list, no card per item.
function TransformRow({ transform, slotStatus, onEdit, onDelete }) {
  const blocked = slotStatus && !slotStatus.registered;
  const uses = transform.hit_count || 0;
  return (
    <li className="fp-row">
      <div
        className={`fp-keys ${blocked ? "blocked" : ""}`}
        title={
          !slotStatus
            ? undefined
            : blocked
              ? `${slotStatus.combo} is unavailable: another app already owns this shortcut${slotStatus.error ? ` (${slotStatus.error})` : ""}`
              : `Press ${slotStatus.combo} to run this on selected text`
        }
      >
        {slotStatus
          ? slotStatus.combo.split("+").map((k, i) => <kbd key={i}>{k}</kbd>)
          : <span className="fp-nokey">No shortcut</span>}
      </div>
      <button type="button" className="fp-row-main" onClick={onEdit}>
        <span className="fp-name">
          {transform.name}
        </span>
        {transform.description && <span className="fp-desc">{transform.description}</span>}
      </button>
      <span className="fp-uses">
        {uses > 0 ? `Used ${uses} ${uses === 1 ? "time" : "times"}` : "Not used yet"}
      </span>
      <span className="fp-actions">
        <button type="button" className="icon-btn" onClick={onEdit} aria-label={`Edit ${transform.name}`} title="Edit"><EditIcon /></button>
        <button type="button" className="icon-btn danger" onClick={onDelete} aria-label={`Delete ${transform.name}`} title="Delete"><TrashIcon /></button>
      </span>
    </li>
  );
}

// Phone list row. No card per item: a radio on the left says which one is the
// default (tap another to change it), the name and what it does sit in the
// middle, and edit / delete are small icons on the right. There is no
// keyboard shortcut here, since transforms run from the text-selection menu.
function TransformItem({ transform, onEdit, onDelete, onSetDefault }) {
  const uses = transform.hit_count || 0;
  return (
    <li className={`m-tf-row${transform.is_default ? " default" : ""}`}>
      <button
        type="button"
        className="m-tf-radio"
        onClick={transform.is_default ? undefined : onSetDefault}
        aria-label={transform.is_default ? `${transform.name} is the default` : `Make ${transform.name} the default`}
        aria-pressed={!!transform.is_default}
      >
        <span className="m-tf-dot" />
      </button>
      <button type="button" className="m-tf-main" onClick={onEdit}>
        <span className="m-tf-name">{transform.name}</span>
        {transform.description && <span className="m-tf-desc">{transform.description}</span>}
        <span className="m-tf-meta">
          {transform.is_default ? "Default · " : ""}
          {uses > 0 ? `used ${uses} ${uses === 1 ? "time" : "times"}` : "not used yet"}
        </span>
      </button>
      <span className="m-tf-actions">
        <button type="button" className="icon-btn" onClick={onEdit} aria-label={`Edit ${transform.name}`}><EditIcon /></button>
        <button type="button" className="icon-btn danger" onClick={onDelete} aria-label={`Delete ${transform.name}`}><TrashIcon /></button>
      </span>
    </li>
  );
}

function TransformCard({ transform, slotStatus, onEdit, onDelete, onSetDefault }) {
  return (
    <div className={`transform-card ${transform.is_default ? "default" : ""}`}>
      <div className="transform-card-top">
        {slotStatus ? (
          <span
            className={`slot-chip ${slotStatus.registered ? "ok" : "blocked"}`}
            title={
              slotStatus.registered
                ? `Press ${slotStatus.combo} to run this transform on selected text`
                : `${slotStatus.combo} is unavailable — another app already owns this combo${slotStatus.error ? ` (${slotStatus.error})` : ""}`
            }
          >
            {slotStatus.combo}
            {!slotStatus.registered && <span className="slot-chip-x" aria-hidden>×</span>}
          </span>
        ) : (
          <span />
        )}
        <div className="transform-card-actions">
          {transform.is_default ? (
            <span className="default-pill">Default</span>
          ) : (
            <button
              className="text-btn small"
              onClick={onSetDefault}
              title="Mark this as your default transform. The slot binding (Alt+N) stays its own thing."
            >
              Set default
            </button>
          )}
        </div>
      </div>
      <div className="transform-card-body" onClick={onEdit}>
        <h3 className="transform-name">{transform.name}</h3>
        {transform.description && (
          <p className="transform-desc">{transform.description}</p>
        )}
        <p className="transform-hits muted small">
          {transform.hit_count > 0 ? `Used ${transform.hit_count} ${transform.hit_count === 1 ? "time" : "times"}` : "Not used yet"}
        </p>
      </div>
      <div className="transform-card-bottom">
        <button className="icon-btn" onClick={onEdit} aria-label="Edit"><EditIcon /></button>
        <button className="icon-btn danger" onClick={onDelete} aria-label="Delete"><TrashIcon /></button>
      </div>
    </div>
  );
}

function TransformEditor({ initial, onSave, onCancel }) {
  const [name, setName] = useState(initial.name || "");
  const [description, setDescription] = useState(initial.description || "");
  const [prompt, setPrompt] = useState(initial.system_prompt || "");
  const [hotkey, setHotkey] = useState(initial.hotkey || null);
  const [error, setError] = useState("");

  async function submit() {
    const n = name.trim();
    const p = prompt.trim();
    if (!n) { setError("Name is required."); return; }
    if (!p) { setError("System prompt is required."); return; }
    try {
      await onSave({ id: initial.id, name: n, description: description.trim(), system_prompt: p, hotkey });
    } catch (e) {
      setError(String(e));
    }
  }

  function onKey(e) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    if (e.key === "Escape") { e.preventDefault(); onCancel(); }
  }

  const fields = (
    <>
      <div className="snippet-form-row">
        <label>Name</label>
        <input
          type="text"
          placeholder='e.g. "Bulletize", "Translate to Hindi"'
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={onKey}
          autoFocus={!IS_ANDROID}
          spellCheck={false}
        />
      </div>
      <div className="snippet-form-row">
        <label>Description</label>
        <input
          type="text"
          placeholder="One-line description shown on the card"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
        />
      </div>
      <div className="snippet-form-row">
        <label>System prompt</label>
        <textarea
          className={IS_ANDROID ? "m-transform-prompt" : undefined}
          placeholder="Tell the LLM how to rewrite the user's text. Be specific. End with 'Return ONLY the rewritten text.'"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={onKey}
          rows={IS_ANDROID ? undefined : 8}
        />
      </div>
      {!IS_ANDROID && (
        <div className="snippet-form-row">
          <label>Hotkey <span className="muted small">(optional)</span></label>
          <HotkeyRecorder value={hotkey} onChange={setHotkey} />
        </div>
      )}
    </>
  );

  if (IS_ANDROID) {
    return (
      <div className="m-transform-editor-view">
        <div className="m-scratch-editor-head">
          <button className="m-icon-btn" onClick={onCancel} aria-label="Cancel">
            <BackArrowIcon />
          </button>
          <span className="m-transform-editor-title">
            {initial.id ? "Edit transform" : "New transform"}
          </span>
        </div>
        <div className="m-transform-editor-body">
          {fields}
          {error && <p className="err">{error}</p>}
        </div>
        <div className="dict-form-actions m-transform-editor-actions">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" onClick={submit} disabled={!name.trim() || !prompt.trim()}>
            {initial.id ? "Save" : "Create"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="transform-editor">
      {fields}
      <div className="dict-form-actions">
        <span className="muted small">Tip: <kbd>Ctrl</kbd> + <kbd>Enter</kbd> to save</span>
        <div className="spacer" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={submit} disabled={!name.trim() || !prompt.trim()}>
          {initial.id ? "Save" : "Create"}
        </button>
      </div>
      {error && <p className="err">{error}</p>}
    </div>
  );
}

// Compact key-combo recorder for a transform's custom hotkey. Records a
// regular combo (>=1 modifier + a key); a bare key is rejected so it can't
// hijack normal typing. Emits the same "Ctrl+Shift+P" string the backend
// parses; onChange(null) clears back to the default slot key. Fail-safe: even
// if a recorded combo is odd, the backend falls back to the default binding.
function HotkeyRecorder({ value, onChange }) {
  const [recording, setRecording] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!recording) return;
    let peak = { ctrl: false, shift: false, alt: false, meta: false };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault(); e.stopImmediatePropagation();
        setRecording(false); setErr("");
        return;
      }
      e.preventDefault(); e.stopImmediatePropagation();
      peak = {
        ctrl: e.ctrlKey || peak.ctrl,
        shift: e.shiftKey || peak.shift,
        alt: e.altKey || peak.alt,
        meta: e.metaKey || peak.meta,
      };
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return; // wait for the key
      const k = domKeyToName(e.code);
      if (!k) {
        setErr(`"${e.key || e.code}" can't be used — try a letter, digit, or function key.`);
        return;
      }
      if (!(peak.ctrl || peak.shift || peak.alt || peak.meta)) {
        setErr("Add a modifier (Ctrl / Alt / Shift / ⌘) so it doesn't clash with normal typing.");
        return;
      }
      const parts = [];
      if (peak.ctrl) parts.push("Ctrl");
      if (peak.shift) parts.push("Shift");
      if (peak.alt) parts.push("Alt");
      if (peak.meta) parts.push("Win");
      parts.push(k);
      onChange(parts.join("+"));
      setRecording(false);
      setErr("");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recording, onChange]);

  return (
    <div className="hotkey-recorder">
      {recording ? (
        <button
          type="button"
          className="hotkey-record-btn recording"
          onClick={() => { setRecording(false); setErr(""); }}
        >
          Press a combo… <span className="muted small">Esc to cancel</span>
        </button>
      ) : (
        <>
          <button
            type="button"
            className="hotkey-record-btn"
            onClick={() => { setErr(""); setRecording(true); }}
          >
            {value ? formatComboDisplay(value) : "Set custom hotkey"}
          </button>
          {value ? (
            <button type="button" className="text-btn small" onClick={() => onChange(null)}>
              Reset to default
            </button>
          ) : (
            <span className="muted small">Using the default slot hotkey.</span>
          )}
        </>
      )}
      {err && <p className="err small">{err}</p>}
    </div>
  );
}

// Render a stored combo string ("Ctrl+Shift+P") for display, mapping the
// meta modifier to the platform glyph/name (⌘ on macOS, Super on Linux).
function formatComboDisplay(combo) {
  return combo
    .split("+")
    .map((p) => (p === "Win" ? META_KEY_NAME : p))
    .join(" + ");
}

// DOM KeyboardEvent.code → the key name the backend's ParsedHotkey::parse
// expects. Mirrors SettingsView.jsx's domKeyToName.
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

function PlusIcon() {
  return <Ico name="plus" size={20} fallback={<PlusIconPlain />} />;
}

function PlusIconPlain() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ResetIcon() {
  return <Ico name="refresh" size={20} fallback={<ResetIconPlain />} />;
}

function ResetIconPlain() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <polyline points="3 4 3 10 9 10" />
    </svg>
  );
}

function EditIcon() {
  return <Ico name="edit" size={20} fallback={<EditIconPlain />} />;
}

function EditIconPlain() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function TrashIcon() {
  return <Ico name="trash" size={20} fallback={<TrashIconPlain />} />;
}

function TrashIconPlain() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function BackArrowIcon() {
  return <Ico name="arrow-left" size={30} fallback={<BackArrowIconPlain />} />;
}

function BackArrowIconPlain() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="19" y1="12" x2="5" y2="12" />
      <polyline points="12 19 5 12 12 5" />
    </svg>
  );
}
