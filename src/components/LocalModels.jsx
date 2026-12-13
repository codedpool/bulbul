// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import Combobox from "./Combobox.jsx";
import { InfoTip } from "./SettingsKit.jsx";
import ConfirmDialog from "./ConfirmDialog.jsx";
import {
  ENGINE_ID,
  deleteLocalModel,
  describeError,
  downloadLocalModel,
  formatBytes,
  pauseLocalModel,
  percent,
  refreshLocalModels,
  phaseLabel,
  ensureLocalModel,
  retryEngineInstall,
  suggestedModelId,
  useLocalModels,
} from "../localModels.js";
import { IS_ANDROID, THIS_DEVICE } from "../platform.js";
import { modelBrand } from "../brandIcons.js";
import BrandIcon from "./BrandIcon.jsx";
import "./LocalModels.css";

function languagesOf(m) {
  if (m.multilingual) return m.languages.length ? m.languages.join(", ") : "Many languages";
  return "English";
}

function Bar({ value, label }) {
  return (
    <div className="lm-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={label}>
      <div className="lm-bar-fill" style={{ width: `${value}%` }} />
    </div>
  );
}

// What a card (or picker row) should show for one model right now.
function modelState(m, store) {
  const progress = store.progress[m.id];
  if (progress || m.downloading) return { kind: "downloading", progress };
  if (m.status === "installed") return { kind: "installed" };
  if (m.status === "incomplete") return { kind: "paused" };
  return { kind: "idle" };
}

// ---------- Settings > Local models ----------

function EngineRow({ store }) {
  const progress = store.progress[ENGINE_ID];
  const err = store.errors[ENGINE_ID];
  let text;
  if (progress) text = `${phaseLabel(progress)} the speech engine… ${percent(progress)}%`;
  else if (store.engineInstalled) text = "Installed. It runs models in a separate process, so a crash can't take Bulbul down.";
  else text = "Downloaded once, about 7 MB, the first time you get a model.";
  const ready = store.engineInstalled && !progress;
  return (
    <div className="lm-cell">
      <span className="lm-cell-title">
        <span className={`lm-dot ${ready ? "ok" : ""}`} aria-hidden />
        Speech engine
      </span>
      <span className="lm-cell-text">{text}</span>
      {err && <span className="lm-err" role="alert">{describeError(err)}</span>}
      {!store.engineInstalled && !progress && (
        <button type="button" className="lm-btn lm-cell-btn" onClick={retryEngineInstall}>
          {err ? "Try again" : "Download now"}
        </button>
      )}
    </div>
  );
}

// A model with no bundled logo still gets a tile, so the rows line up.
function ModelMark({ id }) {
  const brand = modelBrand(id);
  return (
    <span className="lm-logo" aria-hidden>
      {brand ? (
        <BrandIcon id={brand} size={20} />
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M4 10v4M8 6v12M12 3v18M16 8v8M20 11v2" />
        </svg>
      )}
    </span>
  );
}

function ModelRow({ m, store, inUse, inUseLabel = "In use", onUse, onDelete }) {
  const st = modelState(m, store);
  const err = store.errors[m.id];
  const pct = percent(st.progress);
  const paused = st.kind === "paused";
  const partial = m.partial_bytes;

  return (
    <li className={`lm-row ${inUse ? "in-use" : ""}`}>
      <ModelMark id={m.id} />
      <div className="lm-row-main">
        <div className="lm-card-title">
          <h4>{m.name}</h4>
          {m.experimental && <span className="lm-tag lm-tag-warn">Experimental</span>}
          {inUse && <span className="lm-tag lm-tag-accent">{inUseLabel}</span>}
          {st.kind === "installed" && !inUse && <span className="lm-tag">Ready</span>}
        </div>
        <p className="lm-summary">{m.summary}</p>
        {m.custom ? (
          <p className="lm-facts">
            <span className="lm-folder" title={m.folder}>{m.folder}</span>
            <span>{formatBytes(m.disk_bytes)}</span>
          </p>
        ) : (
          <p className="lm-facts">
            <span><span className="lm-fact-strong">{formatBytes(m.download_bytes)}</span> download</span>
            <span title={`${formatBytes(m.disk_bytes)} on disk. While loaded, a model uses about as much memory as its size on disk (a rough estimate).`}>
              needs about {formatBytes(m.disk_bytes)} of memory
            </span>
            {/* The group heading already says "many languages" or "English only". */}
            {m.multilingual && m.languages.length > 0 && <span>{languagesOf(m)}</span>}
            <span>{m.license.spdx}</span>
          </p>
        )}

        {st.kind === "downloading" && (
          <div className="lm-progress">
            <Bar value={pct} label={`${m.name} download`} />
            <span className="lm-progress-text">
              {phaseLabel(st.progress)}
              {st.progress?.total ? ` · ${formatBytes(st.progress.done)} of ${formatBytes(st.progress.total)}` : "…"}
            </span>
          </div>
        )}
        {paused && (
          <p className="lm-paused">
            Paused{partial ? ` with ${formatBytes(partial)} already on ${THIS_DEVICE}` : ""}. Resuming carries on from there.
          </p>
        )}
        {err && <p className="lm-err" role="alert">{describeError(err)}</p>}
        {m.license.attribution && <p className="lm-credit">{m.license.attribution}</p>}
        {m.custom && st.kind === "idle" && (
          <p className="lm-err" role="alert">Bulbul can't find a usable model in that folder any more. Move it back or remove this entry.</p>
        )}
        {st.kind === "installed" && !m.verified && (
          <p className="lm-credit">
            {m.custom ? "You added this one yourself, so Bulbul can't verify it." : "These files were added by hand, so Bulbul hasn't checked them."}
          </p>
        )}
      </div>

      <div className="lm-actions">
        {st.kind === "idle" && !m.custom && (
          <button type="button" className="lm-btn primary" onClick={() => downloadLocalModel(m.id)}>
            Download
          </button>
        )}
        {st.kind === "idle" && m.custom && (
          <button type="button" className="lm-btn lm-btn-quiet" onClick={() => onDelete(m)}>
            Remove
          </button>
        )}
        {st.kind === "downloading" && (
          <button type="button" className="lm-btn" onClick={() => pauseLocalModel(m.id)}>
            Pause
          </button>
        )}
        {paused && (
          <>
            <button type="button" className="lm-btn primary" onClick={() => downloadLocalModel(m.id)}>
              Resume
            </button>
            <button type="button" className="lm-btn lm-btn-quiet" onClick={() => onDelete(m)}>
              Discard
            </button>
          </>
        )}
        {st.kind === "installed" && (
          <>
            {!inUse && (
              <button type="button" className="lm-btn primary" onClick={() => onUse(m)}>
                Use this
              </button>
            )}
            <button type="button" className="lm-btn lm-btn-quiet" onClick={() => onDelete(m)}>
              {m.custom ? "Remove" : "Delete"}
            </button>
          </>
        )}
      </div>
    </li>
  );
}

const IDLE_CHOICES = [
  [0, "Keep it loaded"],
  [1, "After 1 minute"],
  [5, "After 5 minutes"],
  [15, "After 15 minutes"],
  [30, "After 30 minutes"],
  [60, "After 1 hour"],
];
const toOptions = (pairs) => pairs.map(([code, label]) => ({ code: String(code), label }));

function IdleSetting({ config, updateConfig }) {
  const value = config.local_idle_unload_minutes ?? 5;
  const choices = IDLE_CHOICES.some(([v]) => v === value) ? IDLE_CHOICES : [...IDLE_CHOICES, [value, `After ${value} minutes`]];
  return (
    <div className="lm-cell">
      <span className="lm-cell-title">Free memory</span>
      <span className="lm-cell-text">
        Unloads the model when you haven't dictated for a while.
        <InfoTip label="More about free memory">The next dictation takes a few seconds to load it again.</InfoTip>
      </span>
      <Combobox
        value={String(value)}
        options={toOptions(choices)}
        onChange={(v) => updateConfig({ ...config, local_idle_unload_minutes: Number(v) })}
        width={190}
        ariaLabel="Unload the model after"
      />
    </div>
  );
}

const FAMILIES = [
  ["whisper", "Whisper"],
  ["transducer", "Transducer (Parakeet-style)"],
  ["nemo_ctc", "NeMo CTC"],
  ["moonshine", "Moonshine"],
  ["qwen3_asr", "Qwen3-ASR"],
  ["omnilingual_ctc", "Omnilingual CTC"],
];

// Advanced: point Bulbul at a folder of sherpa-onnx model files.
function AddCustomModel({ config, onAdd, startOpen = false, onCancel }) {
  const [open, setOpen] = useState(startOpen);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("whisper");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!name.trim()) return setError("Give it a name.");
    if (!folder.trim()) return setError("Enter the folder the model files are in.");
    setBusy(true);
    try {
      await invoke("check_custom_model", { kind, folder: folder.trim() });
      const taken = new Set((config.local_custom_models || []).map((c) => c.id));
      let id;
      do id = `custom-${Math.random().toString(36).slice(2, 8)}`;
      while (taken.has(id));
      await onAdd({ id, name: name.trim(), kind, folder: folder.trim() });
      setName("");
      setFolder("");
      setOpen(false);
      onCancel?.();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="lm-btn lm-add" onClick={() => setOpen(true)}>
        Add your own model
      </button>
    );
  }
  return (
    <form className="lm-custom" onSubmit={submit}>
      <h4>Add your own model</h4>
      <p className="lm-engine-text">
        A folder of sherpa-onnx model files you've downloaded. Bulbul can't verify them, so only use sources you trust.
      </p>
      <div className="lm-custom-row">
        <label htmlFor="lm-c-name">Name</label>
        <input id="lm-c-name" type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </div>
      <div className="lm-custom-row">
        <span id="lm-c-kind-label">Model family</span>
        <Combobox value={kind} options={toOptions(FAMILIES)} onChange={setKind} width={240} ariaLabel="Model family" />
      </div>
      <div className="lm-custom-row">
        <label htmlFor="lm-c-folder">Folder</label>
        <input
          id="lm-c-folder"
          type="text"
          value={folder}
          placeholder="C:\models\my-whisper"
          onChange={(e) => setFolder(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
      </div>
      {error && <p className="lm-err" role="alert">{error}</p>}
      <div className="lm-custom-actions">
        <button
          type="button"
          className="lm-btn lm-btn-quiet"
          onClick={() => {
            setOpen(false);
            onCancel?.();
          }}
        >
          Cancel
        </button>
        <button type="submit" className="lm-btn primary" disabled={busy}>{busy ? "Checking…" : "Check and add"}</button>
      </div>
    </form>
  );
}

// How the list is grouped: by what you'd ask first, "does it speak my language?".
const GROUPS = [
  { key: "multi", title: "Many languages", blurb: "For when you dictate in more than English.", test: (m) => !m.custom && !m.experimental && m.multilingual },
  { key: "en", title: "English only", blurb: "Smaller and quicker, for English.", test: (m) => !m.custom && !m.experimental && !m.multilingual },
  { key: "exp", title: "Experimental", blurb: "Newer, and less proven.", test: (m) => !m.custom && m.experimental },
  { key: "mine", title: "Added by you", blurb: "Folders you pointed Bulbul at.", test: (m) => m.custom },
];

function Logo({ brand }) {
  return (
    <span className="lm-logo" aria-hidden>
      {brand ? (
        <BrandIcon id={brand} size={20} />
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M4 10v4M8 6v12M12 3v18M16 8v8M20 11v2" />
        </svg>
      )}
    </span>
  );
}

// One box per group on the manager page: whose logos, how many, how many are
// already downloaded. Opens the group's list.
function GroupTile({ group, list, store, hasSelected, onOpen }) {
  const ready = list.filter((m) => modelState(m, store).kind === "installed").length;
  const brands = [];
  let plain = false;
  for (const m of list) {
    const b = modelBrand(m.id);
    if (!b) plain = true;
    else if (!brands.includes(b)) brands.push(b);
  }
  return (
    <button type="button" className={`lm-tile ${hasSelected ? "has-selected" : ""}`} onClick={onOpen} aria-haspopup="dialog">
      <span className="lm-tile-logos">
        {brands.slice(0, 3).map((b) => <Logo key={b} brand={b} />)}
        {plain && brands.length < 3 && <Logo brand="" />}
      </span>
      {hasSelected && <span className="lm-tag lm-tag-accent lm-tile-flag">In use</span>}
      <span className="lm-tile-body">
        <span className="lm-tile-title">{group.title}</span>
        <span className="lm-tile-blurb">{group.blurb}</span>
        <span className="lm-tile-meta">
          {list.length} {list.length === 1 ? "model" : "models"}
          {ready > 0 && (
            <>
              <span className="lm-dot ok" aria-hidden /> {ready} ready
            </>
          )}
        </span>
      </span>
    </button>
  );
}

// A group's models, in a dialog over the Settings window.
function GroupDialog({ group, list, onClose, children }) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="lm-cat-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lm-cat-card" role="dialog" aria-modal="true" aria-labelledby="lm-cat-title">
        <header className="lm-cat-head">
          <div>
            <h3 id="lm-cat-title">{group.title}</h3>
            <p>{group.blurb}</p>
          </div>
          <button ref={closeRef} type="button" className="lm-cat-close" onClick={onClose} aria-label="Close">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <path d="M2 2l8 8M10 2l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="lm-cat-body">{children}</div>
      </div>
    </div>
  );
}

// "Add your own model", as a dialog, for the dropdown and the manager page.
export function AddModelDialog({ config, updateConfig, onClose, onAdded }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function add(entry) {
    await updateConfig({ ...config, local_custom_models: [...(config.local_custom_models || []), entry] });
    refreshLocalModels();
    onAdded?.(entry.id);
  }
  return (
    <div className="lm-cat-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lm-cat-card lm-add-card" role="dialog" aria-modal="true" aria-label="Add your own model">
        <AddCustomModel config={config} onAdd={add} startOpen onCancel={onClose} />
      </div>
    </div>
  );
}

// `embedded` is the version that lives inside Settings > Providers. There the
// model you pick joins the page's unsaved choices (`onPick`) instead of being
// written straight to the config, and `selectedId` is what's picked there.
export function LocalModelsPane({ config, updateConfig, embedded = false, selectedId = "", onPick, onGone, onAddOwn }) {
  const store = useLocalModels();
  const [toDelete, setToDelete] = useState(null);
  const [openGroup, setOpenGroup] = useState(null);

  async function use(m) {
    if (embedded) {
      onPick?.(m.id);
      return;
    }
    await updateConfig({ ...config, stt_provider: "local", local_stt_model: m.id });
  }

  async function remove(m) {
    const inUse = config.stt_provider === "local" && config.local_stt_model === m.id;
    onGone?.(m.id);
    if (m.custom) {
      // Only the entry goes; the user's files are never touched.
      await updateConfig({
        ...config,
        ...(inUse ? { stt_provider: "groq" } : {}),
        local_custom_models: (config.local_custom_models || []).filter((c) => c.id !== m.id),
      });
      refreshLocalModels();
      return;
    }
    // Deleting the model in use leaves nothing to transcribe with locally.
    if (inUse) await updateConfig({ ...config, stt_provider: "groq" });
    await deleteLocalModel(m.id);
  }

  async function addCustom(entry) {
    await updateConfig({ ...config, local_custom_models: [...(config.local_custom_models || []), entry] });
    refreshLocalModels();
  }

  return (
    <div className="lm-pane">
      {!embedded && (
      <p className="lm-lede">
        {IS_ANDROID
          ? "Download a speech model once and Bulbul can turn your voice into text on this phone, without the internet. Your audio never leaves the phone. Cleanup is a separate step and still uses your Groq key."
          : `Download a speech model once and Bulbul can turn your voice into text without the internet. Your audio never leaves ${THIS_DEVICE}. Cleanup is a separate step and still needs a language model, set under Providers.`}
      </p>
      )}
      {IS_ANDROID && !embedded && config.stt_provider === "local" && (
        <div className="lm-engine">
          <div className="lm-engine-main">
            <span className="lm-engine-title">Using this phone</span>
            <span className="lm-engine-text">Dictation is transcribed on the phone. If it fails, Bulbul can retry on Groq.</span>
          </div>
          <button type="button" className="lm-btn" onClick={() => updateConfig({ ...config, stt_provider: "groq" })}>
            Use Groq instead
          </button>
        </div>
      )}
      <div className="lm-status">
        {!IS_ANDROID && <EngineRow store={store} />}
        <IdleSetting config={config} updateConfig={updateConfig} />
      </div>
      {!store.loaded ? (
        <p className="lm-empty">Loading…</p>
      ) : store.models.length === 0 ? (
        <p className="lm-empty">No models are available on this platform.</p>
      ) : embedded ? (
        <>
          <div className="lm-tiles">
            {GROUPS.map((g) => {
              const list = store.models.filter(g.test);
              if (!list.length) return null;
              return (
                <GroupTile
                  key={g.key}
                  group={g}
                  list={list}
                  store={store}
                  hasSelected={list.some((m) => m.id === selectedId)}
                  onOpen={() => setOpenGroup(g.key)}
                />
              );
            })}
          </div>
          {GROUPS.filter((g) => g.key === openGroup).map((g) => {
            const list = store.models.filter(g.test);
            return (
              <GroupDialog key={g.key} group={g} list={list} onClose={() => setOpenGroup(null)}>
                <ul className="lm-list">
                  {list.map((m) => (
                    <ModelRow
                      key={m.id}
                      m={m}
                      store={store}
                      inUse={selectedId === m.id}
                      inUseLabel="Selected"
                      onUse={use}
                      onDelete={(model) => (model.status === "installed" && !model.custom ? setToDelete(model) : remove(model))}
                    />
                  ))}
                </ul>
              </GroupDialog>
            );
          })}
        </>
      ) : (
        GROUPS.map((g) => {
          const list = store.models.filter(g.test);
          if (!list.length) return null;
          return (
            <section className="lm-group" key={g.key} aria-label={g.title}>
              <h3 className="lm-group-title">{g.title}</h3>
              <ul className="lm-list">
                {list.map((m) => (
                  <ModelRow
                    key={m.id}
                    m={m}
                    store={store}
                    inUse={config.stt_provider === "local" && config.local_stt_model === m.id}
                    inUseLabel="In use"
                    onUse={use}
                    onDelete={(model) => (model.status === "installed" && !model.custom ? setToDelete(model) : remove(model))}
                  />
                ))}
              </ul>
            </section>
          );
        })
      )}
      {embedded ? (
        onAddOwn && (
          <button type="button" className="lm-btn lm-add" onClick={onAddOwn}>
            Add your own model
          </button>
        )
      ) : (
        !IS_ANDROID && <AddCustomModel config={config} onAdd={addCustom} />
      )}
      <p className="lm-note">
        Your dictionary still applies after transcription.
        <InfoTip label="More about the dictionary">
          On-device models can't be steered toward your spellings while they listen, the way Groq's can, so cleanup does that part.
        </InfoTip>
      </p>
      <ConfirmDialog
        open={!!toDelete}
        title={toDelete ? `Delete ${toDelete.name}?` : ""}
        message={
          toDelete && config.stt_provider === "local" && config.local_stt_model === toDelete.id
            ? "It's the model you dictate with. Bulbul will switch to Groq until you pick another. You can download it again later."
            : "Frees the disk space. You can download it again later."
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          const m = toDelete;
          setToDelete(null);
          remove(m);
        }}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}

// ---------- the model list inside the provider setup modal ----------

// Where the chosen model stands, with the one thing you can do about it.
function ModelState({ m, store, onManage }) {
  const st = modelState(m, store);
  const err = store.errors[m.id];
  const partial = m.partial_bytes;
  let text;
  if (st.kind === "installed") text = `Ready on ${THIS_DEVICE}`;
  else if (st.kind === "downloading")
    text = `${phaseLabel(st.progress)}${st.progress?.total ? ` · ${formatBytes(st.progress.done)} of ${formatBytes(st.progress.total)}` : "…"}`;
  else if (st.kind === "paused") text = partial ? `Paused · ${formatBytes(partial)} downloaded` : "Paused";
  else if (m.custom) text = "Folder missing";
  else text = `Not downloaded · ${formatBytes(m.download_bytes)}, starts when you save`;
  return (
    <>
      <div className="lm-state">
        <span className="lm-state-text">
          <span className={`lm-dot ${st.kind === "installed" ? "ok" : ""}`} aria-hidden />
          <span>{text}</span>
        </span>
        {st.kind === "idle" && !m.custom && (
          <button type="button" className="lm-btn primary" onClick={() => downloadLocalModel(m.id)}>Download now</button>
        )}
        {st.kind === "downloading" && (
          <button type="button" className="lm-btn" onClick={() => pauseLocalModel(m.id)}>Pause</button>
        )}
        {st.kind === "paused" && (
          <button type="button" className="lm-btn primary" onClick={() => downloadLocalModel(m.id)}>Resume</button>
        )}
        {onManage && (
          <button type="button" className="lm-manage" onClick={onManage}>
            Manage models
            <svg width="7" height="11" viewBox="0 0 7 11" aria-hidden>
              <path d="M1 1l4.5 4.5L1 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
      {st.kind === "downloading" && <Bar value={percent(st.progress)} label={`${m.name} download`} />}
      {err && <p className="lm-err" role="alert">{describeError(err)}</p>}
      <EngineNote store={store} />
    </>
  );
}

// Every model needs the speech engine, a small one-off download. A first-time
// user hears about it here, next to the model, not only inside Manage models.
function EngineNote({ store }) {
  if (store.engineInstalled !== false) return null; // installed, or not known yet
  const progress = store.progress[ENGINE_ID];
  const err = store.errors[ENGINE_ID];
  if (err) {
    return (
      <p className="lm-engine-note lm-err" role="alert">
        <span>The speech engine didn't download. {describeError(err)}</span>
        <button type="button" className="lm-btn" onClick={retryEngineInstall}>Try again</button>
      </p>
    );
  }
  return (
    <p className="lm-engine-note">
      <span className="lm-dot" aria-hidden />
      <span>
        {progress
          ? `${phaseLabel(progress)} the speech engine… ${percent(progress)}%`
          : "Needs the speech engine too, about 7 MB. It downloads with your first model."}
      </span>
    </p>
  );
}

const ADD_OWN = "__add-own__";
const NONE = "__none__";

export function LocalModelPicker({ selected, onSelect, showState = false, onManage, onAddOwn, onNone }) {
  const store = useLocalModels();
  if (!store.loaded) return <p className="lm-empty">Loading models…</p>;
  if (!store.models.length) return <p className="lm-empty">No models are available on this platform.</p>;
  // One dropdown instead of a long list, so the page below it stays in view.
  // Each entry says what it will cost (or that it's already here).
  const options = store.models.map((m) => {
    const st = modelState(m, store);
    const note =
      st.kind === "installed" ? "Ready"
        : st.kind === "downloading" ? "Downloading"
        : st.kind === "paused" ? "Partly downloaded"
        : m.custom ? "Folder missing"
        : formatBytes(m.download_bytes);
    const brand = modelBrand(m.id);
    return {
      code: m.id,
      label: `${m.name}${m.experimental ? " (experimental)" : ""} · ${note}`,
      icon: brand ? (
        <BrandIcon id={brand} size={15} />
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M4 10v4M8 6v12M12 3v18M16 8v8M20 11v2" />
        </svg>
      ),
    };
  });
  // Downloaded models stay on disk; this just stops using them for dictation.
  if (onNone) {
    options.push({
      code: NONE,
      label: "None, use Groq instead",
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="8" />
          <path d="M6.3 6.3l11.4 11.4" />
        </svg>
      ),
    });
  }
  if (onAddOwn) {
    options.push({
      code: ADD_OWN,
      label: "Add your own model…",
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M12 5v14M5 12h14" />
        </svg>
      ),
    });
  }
  const current = store.models.find((m) => m.id === selected);
  return (
    <>
      <Combobox
        value={selected}
        options={options}
        onChange={(v) => (v === ADD_OWN ? onAddOwn() : v === NONE ? onNone() : onSelect(v))}
        width="100%"
        ariaLabel="On-device model"
      />
      {showState && current && <ModelState m={current} store={store} onManage={onManage} />}
      {current?.summary && <p className="lm-pick-desc">{current.summary}</p>}
    </>
  );
}

// ---------- download progress, anywhere in the app ----------

// Floats over the app while anything is downloading, or after one fails, so
// a download started in the setup wizard is never out of sight.
export function DownloadPill() {
  const store = useLocalModels();
  const active = Object.keys(store.progress);
  const failed = Object.keys(store.errors).filter((id) => store.errors[id].kind !== "cancelled");
  const [dismissed, setDismissed] = useState({});

  // A fresh failure for something previously dismissed should show again.
  useEffect(() => {
    setDismissed((d) => {
      const next = { ...d };
      for (const id of Object.keys(next)) if (!store.errors[id]) delete next[id];
      return next;
    });
  }, [store.errors]);

  const nameOf = (id) => (id === ENGINE_ID ? "the speech engine" : store.models.find((m) => m.id === id)?.name || id);

  if (active.length) {
    // Prefer the model over the 7 MB engine: that's the part people wait for.
    const id = active.find((a) => a !== ENGINE_ID) || active[0];
    const p = store.progress[id];
    return createPortal(
      <div className="lm-pill" role="status">
        <div className="lm-pill-text">
          <span className="lm-pill-title">
            {phaseLabel(p)} {nameOf(id)}
          </span>
          <span className="lm-pill-sub">{p.total ? `${percent(p)}% of ${formatBytes(p.total)}` : "Starting…"}</span>
        </div>
        <Bar value={percent(p)} label="Download progress" />
        {id !== ENGINE_ID && (
          <button type="button" className="lm-btn lm-btn-quiet" onClick={() => pauseLocalModel(id)}>
            Pause
          </button>
        )}
      </div>,
      document.body
    );
  }

  const shown = failed.find((id) => !dismissed[id]);
  if (shown) {
    return createPortal(
      <div className="lm-pill lm-pill-error" role="alert">
        <div className="lm-pill-text">
          <span className="lm-pill-title">Couldn't download {nameOf(shown)}</span>
          <span className="lm-pill-sub">{describeError(store.errors[shown])}</span>
        </div>
        <div className="lm-pill-actions">
          <button
            type="button"
            className="lm-btn primary"
            onClick={() => (shown === ENGINE_ID ? retryEngineInstall() : downloadLocalModel(shown))}
          >
            Try again
          </button>
          <button type="button" className="lm-btn lm-btn-quiet" onClick={() => setDismissed((d) => ({ ...d, [shown]: true }))}>
            Dismiss
          </button>
        </div>
      </div>,
      document.body
    );
  }
  return null;
}

// ---------- a half-finished download, noticed at startup ----------

export function InterruptedDownloadModal({ config, updateConfig, onChooseAnother }) {
  const store = useLocalModels();
  const [closed, setClosed] = useState(false);

  const id = config?.stt_provider === "local" ? config.local_stt_model : "";
  const model = store.models.find((m) => m.id === id);
  const downloading = !!store.progress[id] || !!model?.downloading;
  const open = !closed && !!model && !downloading && model.status !== "installed";
  const hasGroqKey = !!(config?.groq_api_key || "").trim();

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && setClosed(true);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  const partial = model.status === "incomplete" ? model.partial_bytes : 0;

  return createPortal(
    <div className="lm-overlay" onMouseDown={(e) => e.target === e.currentTarget && setClosed(true)}>
      <div className="lm-dialog" role="dialog" aria-modal="true" aria-labelledby="lm-int-title">
        <h2 id="lm-int-title">{model.name} isn't finished downloading</h2>
        <p>
          {partial
            ? `${formatBytes(partial)} of ${formatBytes(model.download_bytes)} is already on ${THIS_DEVICE}, so resuming is quick.`
            : `It needs a ${formatBytes(model.download_bytes)} download before it can transcribe.`}{" "}
          Until it's ready, {hasGroqKey && config.stt_cloud_fallback !== false ? "Bulbul will use Groq instead." : "dictation will show an error."}
        </p>
        <div className="lm-dialog-actions">
          <button
            type="button"
            className="lm-btn primary"
            onClick={() => {
              setClosed(true);
              downloadLocalModel(model.id);
            }}
          >
            {partial ? "Resume download" : "Download"}
          </button>
          <button
            type="button"
            className="lm-btn"
            onClick={() => {
              setClosed(true);
              onChooseAnother?.();
            }}
          >
            Choose another model
          </button>
          <button
            type="button"
            className="lm-btn lm-btn-quiet"
            disabled={!hasGroqKey}
            title={hasGroqKey ? "" : "Add a Groq key in Settings first"}
            onClick={async () => {
              setClosed(true);
              await updateConfig({ ...config, stt_provider: "groq" });
            }}
          >
            Use Groq instead
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ---------- choosing a model during setup (Android) ----------

// A small dialog for the setup wizard: pick a model, it downloads in the
// background while setup carries on.
export function PhoneModelSetupModal({ open, config, updateConfig, onClose }) {
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setSelected(config.local_stt_model || suggestedModelId(config.language, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  async function save() {
    setSaving(true);
    try {
      await updateConfig({ ...config, stt_provider: "local", local_stt_model: selected });
      ensureLocalModel(selected);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="lm-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lm-dialog lm-dialog-wide" role="dialog" aria-modal="true" aria-labelledby="lm-phone-title">
        <h2 id="lm-phone-title">Use a model on this phone</h2>
        <p>
          Your audio stays on the phone and works offline. The model downloads in the background while you finish setup.
          Cleanup still needs a Groq key; without one, your words are typed as you said them.
        </p>
        <LocalModelPicker selected={selected} onSelect={setSelected} />
        <div className="lm-dialog-actions">
          <button type="button" className="lm-btn lm-btn-quiet" onClick={onClose}>Cancel</button>
          <button type="button" className="lm-btn primary" disabled={!selected || saving} onClick={save}>
            {saving ? "Saving…" : "Use this model"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
