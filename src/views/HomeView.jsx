// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import FeatureHero from "../components/FeatureHero.jsx";
import HowToCard from "../components/HowToCard.jsx";
import ConfirmDialog from "../components/ConfirmDialog.jsx";
import { OS_NOUN, IS_ANDROID } from "../platform.js";
import featureHomeImg from "../assets/feature-home.png";
import greetingBird from "../assets/home-greeting.webp";
import { homeRouteLine } from "../provider.js";
import "./FlatPages.css";
import { useMascot } from "../mascot.js";
import Ico from "../components/Ico.jsx";

const PAGE_SIZE = 50;

export default function HomeView({ displayName, config, updateConfig }) {
  useMascot("page", "home");
  const [stats, setStats] = useState(null);
  const [recent, setRecent] = useState([]);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState(null);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const [s, r] = await Promise.all([
          invoke("get_home_stats"),
          invoke("get_recent_dictations", { limit: PAGE_SIZE, offset: 0 }),
        ]);
        if (mounted) {
          setStats(s);
          setRecent(r);
          setHasMore(r.length === PAGE_SIZE);
        }
      } catch (e) {
        console.error("home load failed", e);
      }
    }
    load();

    const un = listen("bulbul-status", (e) => {
      if (e.payload.state === "done") load();
    });
    return () => {
      mounted = false;
      un.then((f) => f());
    };
  }, []);

  async function loadOlder() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const next = await invoke("get_recent_dictations", {
        limit: PAGE_SIZE,
        offset: recent.length,
      });
      setRecent((prev) => [...prev, ...next]);
      setHasMore(next.length === PAGE_SIZE);
    } catch (e) {
      console.error("load older failed", e);
    } finally {
      setLoadingMore(false);
    }
  }

  // Splice the row out locally (no need to re-fetch the whole page, which
  // would also reset any "load older" progress) and separately refresh
  // stats, since word/streak totals need to drop the deleted entry too.
  async function confirmDelete() {
    const id = pendingDeleteId;
    setPendingDeleteId(null);
    if (id == null) return;
    try {
      await invoke("delete_dictation", { id });
      setRecent((prev) => prev.filter((d) => d.id !== id));
      invoke("get_home_stats").then(setStats).catch(() => {});
    } catch (e) {
      console.error("delete dictation failed", e);
    }
  }

  const grouped = groupByDay(recent);

  return (
    <div className="page home">
      <header className={`page-header${IS_ANDROID ? "" : " home-head"}`}>
        {!IS_ANDROID && <img className="home-greet-bird" src={greetingBird} alt="" aria-hidden draggable={false} />}
        <h1>
          Welcome back
          {displayName && displayName.trim() ? (
            <>
              , <span className="user-gold">{displayName.trim()}</span>
            </>
          ) : (
            ""
          )}
        </h1>
        <p className="muted small">{homeRouteLine(config)}</p>
      </header>

      <FeatureHero
        dismissKey="bulbul.home.hero.dismissed"
        title={<>Speak. Edit. <em>Move on.</em></>}
        blurb={
          IS_ANDROID
            ? "Tap the floating bubble in any app, talk, and Bulbul types the cleaned-up text right where your cursor is."
            : `Hold your hotkey anywhere on ${OS_NOUN}, talk, release. Bulbul transcribes, cleans up, and pastes the result right at your cursor.`
        }
        image={featureHomeImg}
      />

      {/* Superseded by the FeatureHero banner photo above — kept here,
          not deleted, in case the image treatment doesn't cover this
          ground well enough and the explicit steps need to come back.
      {IS_ANDROID && (
        <HowToCard title="How to dictate" storageKey="bulbul.home.howto">
          <ol className="howto-steps">
            <li>Open any app and tap a text field — the Bulbul bubble appears above the keyboard.</li>
            <li>Tap the bubble to start, tap again to stop. Or press and hold to talk, and release to send.</li>
            <li>Your words are transcribed and typed right where your cursor is.</li>
          </ol>
          <p className="howto-tip">
            Drag the bubble down onto the snooze circle to hide it for a while. Adjust its size, opacity, and snooze time in Settings → Overlay.
          </p>
        </HowToCard>
      )}
      */}

      {IS_ANDROID && (
        <>
          <section className="m-pulse">
            <div className="m-pulse-main">
              <div className="m-pulse-num">{stats ? formatNumber(stats.total_words) : "—"}</div>
              <div className="m-pulse-cap">
                words spoken
                {stats ? ` across ${formatNumber(stats.total_dictations)} dictations` : ""}
              </div>
            </div>
            <div className="m-pulse-row">
              <div className="m-pulse-cell">
                <div className="m-pulse-val">{stats && stats.wpm > 0 ? Math.round(stats.wpm) : "—"}</div>
                <div className="m-pulse-lab">words a minute</div>
                <div className="m-pulse-sub">{stats?.wpm_window === "all" ? "all time" : "last 7 days"}</div>
              </div>
              <div className="m-pulse-cell">
                <div className="m-pulse-val">{stats ? stats.day_streak : "—"}</div>
                <div className="m-pulse-lab">day streak</div>
                <div className="m-pulse-sub">
                  {!stats ? "" : stats.day_streak > 0 ? "keep it going" : "dictate to start"}
                </div>
              </div>
              <div className="m-pulse-cell">
                <div className="m-pulse-val">{stats ? formatNumber(stats.total_fixes) : "—"}</div>
                <div className="m-pulse-lab">fixes made</div>
                <div className="m-pulse-sub">cleaned up</div>
              </div>
            </div>
          </section>
          {updateConfig && config && (
            <label className={`m-lower${config.lowercase_mode ? " on" : ""}`}>
              <span className="m-lower-icon">
                <Ico name="case" size={28} fallback={<span aria-hidden>aa</span>} />
              </span>
              <span className="m-lower-text">
                <span className="m-lower-title">All lowercase</span>
                <span className="m-lower-hint">Type everything in small letters, no capitals</span>
              </span>
              <span className={`toggle ${config.lowercase_mode ? "on" : ""}`}>
                <input
                  type="checkbox"
                  checked={!!config.lowercase_mode}
                  onChange={(e) => updateConfig({ ...config, lowercase_mode: e.target.checked })}
                />
                <span className="toggle-thumb" />
              </span>
            </label>
          )}
        </>
      )}

      {!IS_ANDROID && (
      <section className="stat-cards">
        <StatCard
          label="Total words"
          value={stats ? formatNumber(stats.total_words) : "—"}
          subtitle={stats ? `${formatNumber(stats.total_dictations)} dictations` : ""}
        />
        <StatCard
          label="Words per minute"
          value={stats ? Math.round(stats.wpm).toString() : "—"}
          subtitle="Last 7 days"
        />
        <StatCard
          label="Day streak"
          value={stats ? `${stats.day_streak}` : "—"}
          subtitle={
            !stats
              ? ""
              : stats.day_streak > 1
                ? "days in a row"
                : stats.day_streak === 1
                  ? "Come back tomorrow"
                  : "Dictate today to start"
          }
        />
        <StatCard
          label="Fixes by Bulbul"
          value={stats ? formatNumber(stats.total_fixes) : "—"}
          subtitle="Words cleaned up"
        />
      </section>
      )}

      <section className="timeline-section">
        {IS_ANDROID ? <h3>Recent activity</h3> : <h2 className="hm-activity-title">Recent activity</h2>}
        {recent.length === 0 ? (
          <div className="empty-state">
            <p>
              No dictations yet.{" "}
              {IS_ANDROID
                ? "Tap the bubble in any app and start talking."
                : `Hold your hotkey anywhere on ${OS_NOUN} and start talking.`}
            </p>
          </div>
        ) : (
          <div className="timeline">
            {grouped.map(({ day, items }) => (
              <div key={day} className="day-group">
                <div className="day-label">{day}</div>
                <div className="day-card">
                  {items.map((d) => (
                    <DictationRow key={d.id} d={d} onRequestDelete={setPendingDeleteId} />
                  ))}
                </div>
              </div>
            ))}
            {hasMore && (
              <button
                className="load-older"
                onClick={loadOlder}
                disabled={loadingMore}
              >
                {loadingMore ? "Loading…" : "Load older activity"}
              </button>
            )}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={pendingDeleteId !== null}
        title="Delete this dictation?"
        message="This removes it from your history. This can't be undone."
        confirmLabel="Delete"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setPendingDeleteId(null)}
      />
    </div>
  );
}

function DictationRow({ d, onRequestDelete }) {
  // Idle → copied → idle. The copied state is purely cosmetic (icon
  // swaps to a check, button stays highlighted) so the user sees the
  // copy succeeded without needing a toast.
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(d.cleaned_text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch (e) {
      console.error("copy failed", e);
    }
  }

  return (
    <div className="dictation-row">
      <div className="dictation-time">{formatTime(d.ts)}</div>
      <div className="dictation-body">
        <div className="dictation-text">{d.cleaned_text}</div>
        <div className="dictation-meta">
          {d.foreground_app && <span className="badge">{stripExe(d.foreground_app)}</span>}
          <span className="badge muted-badge">{d.mode}</span>
          <span className="badge muted-badge">{d.word_count}w</span>
        </div>
      </div>
      <div className="dictation-actions">
        <button
          type="button"
          className={`dictation-copy ${copied ? "copied" : ""}`}
          onClick={copy}
          aria-label={copied ? "Copied" : "Copy text"}
          title={copied ? "Copied" : "Copy text"}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </button>
        <button
          type="button"
          className="dictation-delete"
          onClick={() => onRequestDelete(d.id)}
          aria-label="Delete"
          title="Delete this dictation"
        >
          <TrashIcon />
        </button>
      </div>
    </div>
  );
}

function CopyIcon() {
  return <Ico name="copy" size={20} fallback={<CopyIconPlain />} />;
}

function CopyIconPlain() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="20 6 9 17 4 12" />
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

function StatCard({ label, value, subtitle }) {
  return (
    <div className="stat-card">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {subtitle && <div className="stat-subtitle">{subtitle}</div>}
    </div>
  );
}

function formatNumber(n) {
  if (n == null) return "—";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toString();
}

function formatTime(unix) {
  const d = new Date(unix * 1000);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function stripExe(name) {
  return name.replace(/\.exe$/i, "");
}

function groupByDay(rows) {
  const out = [];
  let currentDay = null;
  for (const r of rows) {
    const day = dayLabel(r.ts);
    if (day !== currentDay) {
      out.push({ day, items: [] });
      currentDay = day;
    }
    out[out.length - 1].items.push(r);
  }
  return out;
}

function dayLabel(unix) {
  const d = new Date(unix * 1000);
  const now = new Date();
  const oneDay = 86_400_000;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfRow = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = startOfToday - startOfRow;
  if (diff === 0) return "Today";
  if (diff === oneDay) return "Yesterday";
  if (diff < 7 * oneDay) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
