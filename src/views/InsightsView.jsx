// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IS_ANDROID } from "../platform.js";
import FeatureHero from "../components/FeatureHero.jsx";
import featureInsightsImg from "../assets/feature-insights.png";
import "./FlatPages.css";

export default function InsightsView() {
  const [tab, setTab] = useState("usage");

  return (
    <div className={`page insights-page ${IS_ANDROID ? "" : "flat-page"}`}>
      <header className="page-header ins-head">
        <div className="ins-head-text">
          <h1>Insights</h1>
          <p className="muted small">
            See how you actually use Bulbul: pace, fixes, where you spend your words, and what your dictation voice looks like over time.
          </p>
        </div>
        {!IS_ANDROID && (
          <div className="fp-seg ins-tabs" role="tablist" aria-label="Insights">
            {[
              ["usage", "Your usage"],
              ["voice", "Your voice"],
              ["corrections", "Corrections"],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`fp-seg-btn ${tab === id ? "on" : ""}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </header>

      <FeatureHero
        dismissKey="bulbul.insights.hero.dismissed"
        title={<>Your dictation habit, <em>mapped over time.</em></>}
        blurb="Streaks, word counts, and how your voice changes app to app — all from dictations you've already made."
        image={featureInsightsImg}
      />

      {IS_ANDROID && (
        <div className="tabs">
          <button className={`tab ${tab === "usage" ? "active" : ""}`} onClick={() => setTab("usage")}>Your Usage</button>
          <button className={`tab ${tab === "voice" ? "active" : ""}`} onClick={() => setTab("voice")}>Your Voice</button>
          <button className={`tab ${tab === "corrections" ? "active" : ""}`} onClick={() => setTab("corrections")}>Corrections</button>
        </div>
      )}

      {tab === "usage" && <UsageTab />}
      {tab === "voice" && <VoiceTab />}
      {tab === "corrections" && <CorrectionsTab />}
    </div>
  );
}

// ─────────────── Word diff (Corrections) ───────────────

// Splits text into words, keeping each word's trailing space so the pieces
// join back into the original sentence.
function wordsOf(text) {
  // A word, or one punctuation mark, each with the spaces after it. Keeping
  // punctuation separate means "pricing" -> "pricing," shows as just an added
  // comma instead of a whole replaced word.
  return (text || "").match(/[\p{L}\p{N}'’]+\s*|[^\s\p{L}\p{N}'’]\s*|\s+/gu) || [];
}

// Longest-common-subsequence diff over words. Returns a list of
// { kind: "same" | "del" | "add", text }. Falls back to null for very long
// texts, where the caller shows plain before/after instead.
function diffWords(before, after) {
  const a = wordsOf(before);
  const b = wordsOf(after);
  const n = a.length;
  const m = b.length;
  if (n * m > 400000) return null;
  const key = (w) => w.trim();
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = key(a[i]) === key(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  const push = (kind, text) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (key(a[i]) === key(b[j])) { push("same", b[j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push("del", a[i]); i++; }
    else { push("add", b[j]); j++; }
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("add", b[j++]);
  return out;
}

// Pairs each run of removed words with the run of added words that replaced it.
function changesOf(parts) {
  const out = [];
  for (let k = 0; k < parts.length; k++) {
    if (parts[k].kind === "same") continue;
    const start = k;
    let from = "";
    let to = "";
    while (k < parts.length && parts[k].kind !== "same") {
      if (parts[k].kind === "del") from += parts[k].text;
      else to += parts[k].text;
      k++;
    }
    // The last unchanged word before this edit, so "added ," can say where.
    let after = "";
    for (let b = start - 1; b >= 0 && parts[b].kind === "same"; b--) {
      after = parts[b].text + after;
      if (after.trim().split(/\s+/).length >= 3) break;
    }
    after = after.trim().split(/\s+/).slice(-3).join(" ");
    out.push({ from: from.trim(), to: to.trim(), after });
  }
  return out;
}

function CorrectionFlat({ c }) {
  const [open, setOpen] = useState(false);
  const parts = diffWords(c.injected, c.corrected);
  const changes = parts ? changesOf(parts) : [];
  const app = c.foreground_app ? stripExe(c.foreground_app) : "";
  return (
    <div className={`cf-row ${open ? "open" : ""}`}>
      <button
        type="button"
        className="cf-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="cf-text">{c.corrected}</span>
        <span className="cf-meta">
          {parts && <span>{changes.length} {changes.length === 1 ? "change" : "changes"}</span>}
          {app && <span>{app}</span>}
          <span>{formatDate(c.ts)}</span>
          {c.hit_count > 0 && <span>×{c.hit_count + 1}</span>}
        </span>
        <svg className="cf-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div className="cf-body">
          {parts ? (
            <p className="cf-diff">
              {parts.map((p, i) => (
                <span key={i} className={`cf-${p.kind}`}>{p.text}</span>
              ))}
            </p>
          ) : null}

          {changes.length > 0 && (
            <ul className="cf-changes">
              {changes.map((ch, i) => (
                <li key={i}>
                  {!ch.from ? (
                    <>
                      <span className="cf-to">added</span>
                      <span className="cf-add">{ch.to}</span>
                      {ch.after && <span className="cf-to">after “{ch.after}”</span>}
                    </>
                  ) : !ch.to ? (
                    <>
                      <span className="cf-to">removed</span>
                      <span className="cf-del">{ch.from}</span>
                      {ch.after && <span className="cf-to">after “{ch.after}”</span>}
                    </>
                  ) : (
                    <>
                      <span className="cf-del">{ch.from}</span>
                      <span className="cf-to">became</span>
                      <span className="cf-add">{ch.to}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="cf-full">
            <div>
              <h4>Bulbul typed</h4>
              <p>{c.injected}</p>
            </div>
            <div>
              <h4>You changed it to</h4>
              <p>{c.corrected}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────── Corrections ───────────────

function CorrectionsTab() {
  const [rows, setRows] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const r = await invoke("list_corrections");
        if (mounted) setRows(r);
      } catch (e) {
        console.error("corrections load failed", e);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    const un = listen("bulbul-status", (e) => {
      if (e.payload.state === "done") load();
    });
    return () => { mounted = false; un.then((f) => f()); };
  }, []);

  if (loading) return <div className="empty-state"><p className="muted">Loading…</p></div>;
  if (!rows || rows.length === 0) {
    return (
      <div className="insights-empty">
        <p>No corrections yet. When you edit what Bulbul typed, your fixes land here — and recurring single-word ones become Dictionary suggestions.</p>
      </div>
    );
  }

  if (!IS_ANDROID) {
    return (
      <div className="cf">
        <p className="cf-intro">
          Edits you made to what Bulbul typed. Click one to see exactly what changed. Words you fix again and again are offered as Dictionary suggestions.
        </p>
        <div className="cf-list">
          {rows.map((c, i) => <CorrectionFlat key={i} c={c} />)}
        </div>
      </div>
    );
  }

  return (
    <div className="corrections-list">
      <p className="muted small corrections-intro">
        Edits you made to Bulbul's output. Recurring single-word fixes are offered as Dictionary suggestions.
      </p>
      {rows.map((c, i) => (
        <div className="correction-row" key={i}>
          <div className="correction-diff">
            <span className="correction-before">{c.injected}</span>
            <span className="correction-arrow">→</span>
            <span className="correction-after">{c.corrected}</span>
          </div>
          <div className="correction-meta">
            {c.foreground_app && <span className="correction-app">{stripExe(c.foreground_app)}</span>}
            <span className="correction-date">{formatDate(c.ts)}</span>
            {c.hit_count > 0 && <span className="correction-count">×{c.hit_count + 1}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─────────────── Your Usage ───────────────

function UsageTab() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const s = await invoke("get_insights_usage");
        if (mounted) setStats(s);
      } catch (e) {
        console.error("usage load failed", e);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    const un = listen("bulbul-status", (e) => {
      if (e.payload.state === "done") load();
    });
    return () => { mounted = false; un.then((f) => f()); };
  }, []);

  if (loading) return <div className="empty-state"><p className="muted">Loading…</p></div>;
  if (!stats) return null;

  if (!IS_ANDROID) return <UsageFlat stats={stats} />;

  return (
    <div className="insights-grid">
      <div className="insight-card card-wpm">
        <div className="card-label">Words per minute</div>
        <div className="card-value-row">
          <div className="card-value-big">{Math.round(stats.wpm) || "—"}</div>
          <WpmGauge percentile={stats.wpm_percentile} />
        </div>
        <div className="card-subtitle">Last 7 days · Top {formatPercentile(stats.wpm_percentile)}</div>
      </div>

      <div className="insight-card card-fixes">
        <div className="card-label">Fixes made by Bulbul</div>
        <div className="card-value-big">{formatNumber(stats.total_fixes)}</div>
        <div className="card-breakdown">
          <div className="breakdown-row">
            <span className="dot fix-ai" />
            <span>{formatNumber(stats.ai_fixes)} AI cleanup</span>
          </div>
          <div className="breakdown-row">
            <span className="dot fix-dict" />
            <span>{formatNumber(stats.dictionary_fixes)} dictionary</span>
          </div>
        </div>
      </div>

      <div className="insight-card card-words">
        <div className="card-label">Total words dictated</div>
        <div className="card-value-row">
          <div className="card-value-big">{formatNumber(stats.total_words)}</div>
          {stats.mom_change_pct != null && (
            <div className={`mom-badge ${stats.mom_change_pct >= 0 ? "up" : "down"}`}>
              {stats.mom_change_pct >= 0 ? "↑" : "↓"} {Math.abs(Math.round(stats.mom_change_pct))}%
            </div>
          )}
        </div>
        <div className="card-subtitle">
          {formatNumber(stats.words_this_month)} this · {formatNumber(stats.words_last_month)} last
        </div>
      </div>

      {/* Per-app usage is a desktop concept (window tracking) — hide the
          whole panel on Android rather than show a permanently-empty box. */}
      {!IS_ANDROID && (
      <div className="insight-panel panel-usage">
        <div className="panel-header">
          <h2>Desktop usage</h2>
          <span className="muted small">{stats.total_apps_used} apps used</span>
        </div>
        {stats.app_usage.length === 0 ? (
          <p className="muted small">No data yet — start dictating in different apps.</p>
        ) : (
          <div className="app-bars">
            {stats.app_usage.slice(0, 4).map((a) => (
              <AppBar
                key={a.category}
                category={a.category}
                count={a.count}
                percentage={a.percentage}
                isTop={a === stats.app_usage[0]}
              />
            ))}
            {stats.app_usage.length > 4 && (
              <div className="app-bars-more muted small">
                + {stats.app_usage.length - 4} more {stats.app_usage.length - 4 === 1 ? "category" : "categories"}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      <div className="insight-panel panel-streak">
        <div className="panel-header">
          <h2>{stats.day_streak} day streak</h2>
          <span className="muted small">Longest streak · {stats.longest_streak} days</span>
        </div>
        <Heatmap days={stats.heatmap} />
        <div className="heatmap-legend">
          <span className="muted small">Less</span>
          <span className="legend-cell level-0" />
          <span className="legend-cell level-1" />
          <span className="legend-cell level-2" />
          <span className="legend-cell level-3" />
          <span className="legend-cell level-4" />
          <span className="muted small">More</span>
        </div>
      </div>
    </div>
  );
}

// Desktop "Your usage": the figures are written as a short passage rather than
// stood up as number cards, and the two lists below are plain sections.
function UsageFlat({ stats }) {
  const n = (v) => Math.round(v).toLocaleString();
  const rest = Math.max(0, stats.app_usage.length - 4);
  return (
    <div className="ins-flat">
      <p className="ins-lede">
        {stats.wpm > 0 ? (
          <>
            You dictate about <b>{n(stats.wpm)}</b> words a minute, which puts you in the top{" "}
            <b>{formatPercentile(stats.wpm_percentile)}</b>.{" "}
          </>
        ) : (
          <>Dictate a little and your pace will show up here. </>
        )}
        Bulbul has made <b>{n(stats.total_fixes)}</b> fixes, <b>{n(stats.ai_fixes)}</b> from AI cleanup and{" "}
        <b>{n(stats.dictionary_fixes)}</b> from your dictionary. In all you have dictated{" "}
        <b>{n(stats.total_words)}</b> words, <b>{n(stats.words_this_month)}</b> of them this month
        {stats.words_last_month > 0 ? (
          <>
            , against <b>{n(stats.words_last_month)}</b> last month
            {stats.mom_change_pct != null && (
              <span className={`ins-change ${stats.mom_change_pct >= 0 ? "up" : "down"}`}>
                {" "}({stats.mom_change_pct >= 0 ? "up" : "down"} {Math.abs(Math.round(stats.mom_change_pct))}%)
              </span>
            )}
          </>
        ) : null}
        .
      </p>

      <div className="ins-cols">
        <section className="ins-sec">
          <h3>
            Where you dictate
            <span>{stats.total_apps_used} {stats.total_apps_used === 1 ? "app" : "apps"}</span>
          </h3>
          {stats.app_usage.length === 0 ? (
            <p className="muted small">Nothing yet. Dictate in a few different apps and they will show up here.</p>
          ) : (
            <div className="app-bars">
              {stats.app_usage.slice(0, 4).map((a) => (
                <AppBar
                  key={a.category}
                  category={a.category}
                  count={a.count}
                  percentage={a.percentage}
                  isTop={a === stats.app_usage[0]}
                />
              ))}
              {rest > 0 && (
                <div className="app-bars-more muted small">
                  and {rest} more {rest === 1 ? "category" : "categories"}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="ins-sec">
          <h3>
            {stats.day_streak} day streak
            <span>longest {stats.longest_streak} days</span>
          </h3>
          <Heatmap days={stats.heatmap} />
          <div className="heatmap-legend">
            <span className="muted small">Less</span>
            <span className="legend-cell level-0" />
            <span className="legend-cell level-1" />
            <span className="legend-cell level-2" />
            <span className="legend-cell level-3" />
            <span className="legend-cell level-4" />
            <span className="muted small">More</span>
          </div>
        </section>
      </div>
    </div>
  );
}

// ─────────────── Your Voice ───────────────

function VoiceTab() {
  const [voice, setVoice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const v = await invoke("get_voice_stats");
        if (mounted) setVoice(v);
      } catch (e) {
        console.error("voice load failed", e);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    // Background auto-refresh (after N dictations) emits this — pull the
    // freshly generated narrative in without the user clicking Refresh.
    const un = listen("voice-profile-updated", () => load());
    return () => { mounted = false; un.then((f) => f()); };
  }, []);

  async function refresh() {
    setRefreshing(true);
    setRefreshError("");
    try {
      const v = await invoke("refresh_voice_narrative");
      setVoice(v);
    } catch (e) {
      setRefreshError(String(e));
    } finally {
      setRefreshing(false);
    }
  }

  if (loading) return <div className="empty-state"><p className="muted">Loading…</p></div>;
  if (!voice) return null;

  const hasData = voice.total_words > 0;
  const canRefresh = voice.has_api_key && voice.total_words > 0;
  const readyForFirstGen = voice.last_generated_at == null;
  const wordsToReady = Math.max(0, voice.min_words_to_refresh - voice.total_words);

  if (!IS_ANDROID) {
    const generateLocked = readyForFirstGen && wordsToReady > 0;
    return (
      <div className="vf">
        <section className="vf-profile">
          <div className="vf-profile-head">
            <h2>{deriveTitle(voice)}</h2>
            <button
              className="refresh-btn"
              onClick={refresh}
              disabled={!canRefresh || refreshing || generateLocked}
              title={
                !voice.has_api_key
                  ? "Set your Groq API key in Settings first"
                  : generateLocked
                  ? `Dictate ${wordsToReady} more words to unlock`
                  : "Regenerate using Groq"
              }
            >
              <RefreshIcon spinning={refreshing} />
              {refreshing ? "Generating…" : voice.last_generated_at ? "Refresh" : "Generate"}
            </button>
          </div>
          {voice.voice_narrative ? (
            <p className="vf-narrative">{voice.voice_narrative}</p>
          ) : (
            <p className="vf-narrative vf-muted">
              {generateLocked
                ? `Your voice profile is written from your own dictations. Dictate ${wordsToReady} more words to unlock it.`
                : hasData
                ? "No voice profile yet. Press Generate to write one from your recent dictations."
                : "Dictate something and your voice profile will start to take shape here."}
            </p>
          )}
          {voice.last_generated_at && (
            <p className="vf-meta">
              Written {formatDate(voice.last_generated_at)}.{" "}
              {Math.max(0, voice.min_words_to_refresh - voice.words_since_last_gen) > 0
                ? `A fresh one is worth generating after ${Math.max(0, voice.min_words_to_refresh - voice.words_since_last_gen)} more words.`
                : "Enough new dictation for a fresh one."}
            </p>
          )}
          {refreshError && <p className="err">{refreshError}</p>}
        </section>

        <aside className="vf-side">
        <section className="vf-quotes" aria-label="Your words">
          <VoiceQuote label="Catchphrase" value={voice.catchphrase} />
          <VoiceQuote label="Most used word" value={voice.most_used_word} />
          <VoiceQuote label="Most corrected word" value={voice.most_corrected_word} />
        </section>
        </aside>

        <section className="vf-peak">
          <CategoryIcon category={voice.peak_app_category || "Other"} large />
          <div className="vf-peak-text">
            <h3>
              {voice.peak_day_name && voice.peak_hour_label
                ? `You dictate most on ${voice.peak_day_name} around ${voice.peak_hour_label}`
                : "Your busiest time will show here"}
            </h3>
            <p title={voice.peak_narrative || undefined}>
              {voice.peak_narrative ||
                (voice.peak_app
                  ? `Usually in ${stripExe(voice.peak_app)}.`
                  : "Once you have dictated a little more, Bulbul can tell when and where you are most active.")}
            </p>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="voice-grid">
      <div className="voice-narrative-card">
        <div className="narrative-header">
          <div>
            <div className="card-label">Voice Profile</div>
            <h2 className="narrative-title">{deriveTitle(voice)}</h2>
          </div>
          <button
            className="refresh-btn"
            onClick={refresh}
            disabled={!canRefresh || refreshing || (readyForFirstGen && wordsToReady > 0)}
            title={
              !voice.has_api_key
                ? "Set your Groq API key in Settings first"
                : readyForFirstGen && wordsToReady > 0
                ? `Dictate ${wordsToReady} more words to unlock`
                : "Regenerate using Groq"
            }
          >
            <RefreshIcon spinning={refreshing} />
            {refreshing ? "Generating…" : voice.last_generated_at ? "Refresh" : "Generate"}
          </button>
        </div>

        {voice.voice_narrative ? (
          <p className="narrative-body">{voice.voice_narrative}</p>
        ) : (
          <p className="narrative-body muted">
            {readyForFirstGen && wordsToReady > 0
              ? `Voice profile uses your Groq key to generate a personalized summary. Dictate ${wordsToReady} more words to unlock.`
              : "No voice profile generated yet. Click Generate to create one from your recent dictations."}
          </p>
        )}

        {voice.last_generated_at && (
          <div className="narrative-meta">
            <span>Created {formatDate(voice.last_generated_at)}</span>
            <span className="dot-sep">·</span>
            <span>Next update suggested in {Math.max(0, voice.min_words_to_refresh - voice.words_since_last_gen)} more words</span>
          </div>
        )}

        {refreshError && <p className="err">{refreshError}</p>}
      </div>

      <div className="voice-stats-col">
        <VoiceStatTile
          big={voice.catchphrase ? `"${voice.catchphrase}"` : "—"}
          label="Catchphrase"
          italic
          big_size="md"
        />
        <VoiceStatTile
          big={voice.most_used_word ? `"${voice.most_used_word}"` : "—"}
          label="Most used word"
          italic
        />
        <VoiceStatTile
          big={voice.most_corrected_word ? `"${voice.most_corrected_word}"` : "—"}
          label="Most corrected word"
          italic
        />
      </div>

      <div className="voice-peak-card">
        <div className="peak-header">
          <CategoryIcon category={voice.peak_app_category || "Other"} large />
          <div>
            <h2 className="peak-title">
              {voice.peak_day_name && voice.peak_hour_label
                ? `${voice.peak_day_name} at ${voice.peak_hour_label}`
                : "Not enough data yet"}
            </h2>
            <div className="card-label">Your peak time &amp; place</div>
          </div>
        </div>
        <p className="peak-body">
          {voice.peak_narrative ||
            (voice.peak_app
              ? `Your most active time is ${voice.peak_day_name} around ${voice.peak_hour_label}, usually in ${stripExe(voice.peak_app)}.`
              : "Once you've dictated more, we'll surface when and where you're most active.")}
        </p>
      </div>

      {!hasData && (
        <div className="insights-empty voice-empty">
          <p>Dictate something to start building your voice profile.</p>
        </div>
      )}
    </div>
  );
}

function VoiceQuote({ label, value }) {
  return (
    <figure className="vf-quote">
      <blockquote>{value ? `\u201C${value}\u201D` : "\u2014"}</blockquote>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function VoiceStatTile({ big, label, italic }) {
  return (
    <div className="voice-stat-tile">
      <div className={`voice-stat-big ${italic ? "italic" : ""}`}>{big}</div>
      <div className="voice-stat-label">{label}</div>
    </div>
  );
}

function deriveTitle(voice) {
  if (!voice.peak_app_category) return "Voice Profile";
  switch (voice.peak_app_category) {
    case "AI Prompts": return "Prompt Refiner";
    case "Code": return "Code Whisperer";
    case "Documents": return "The Writer";
    case "Emails": return "The Correspondent";
    case "Work messages": return "The Collaborator";
    case "Personal messages": return "The Conversationalist";
    case "Browsing": return "The Researcher";
    default: return "Voice Profile";
  }
}

// ─────────────── Shared ───────────────

function WpmGauge({ percentile }) {
  const fill = Math.max(2, 100 - percentile);
  return (
    <svg viewBox="0 0 100 60" className="wpm-gauge" aria-hidden>
      <path d="M 10 50 A 40 40 0 0 1 90 50" fill="none" style={{ stroke: "var(--fill-active)" }} strokeWidth="8" strokeLinecap="round" />
      <path
        d="M 10 50 A 40 40 0 0 1 90 50"
        fill="none"
        stroke="#5ec8c0"
        strokeWidth="8"
        strokeLinecap="round"
        pathLength="100"
        strokeDasharray="100"
        strokeDashoffset={100 - fill}
      />
    </svg>
  );
}

function AppBar({ category, count, percentage, isTop }) {
  const pct = Math.round(percentage);
  return (
    <div className={`app-bar-row ${isTop ? "top" : ""}`}>
      <CategoryIcon category={category} />
      <div className="app-bar-name">{category}</div>
      <div className="app-bar-track">
        <div className="app-bar-fill" style={{ width: `${Math.max(3, percentage)}%` }} />
      </div>
      <div className="app-bar-stats">
        <span className="app-bar-pct">{pct}%</span>
        <span className="app-bar-count">{count}</span>
      </div>
    </div>
  );
}

function Heatmap({ days }) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const NUM_DAYS = 91; // 13 weeks
  const cells = [];
  const counts = Object.fromEntries(days.map((d) => [d.date, d.count]));
  for (let i = NUM_DAYS - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const iso = localDateStr(d);
    cells.push({ date: iso, count: counts[iso] || 0, dow: d.getDay() });
  }
  const max = Math.max(1, ...cells.map((c) => c.count));

  // Arrange into 7-row columns by week.
  const columns = [];
  let buf = Array(7).fill(null);
  cells.forEach((c, i) => {
    if (i === 0) {
      buf = Array(7).fill(null);
      buf[c.dow] = c;
    } else {
      if (c.dow === 0 && buf.some(Boolean)) {
        columns.push(buf);
        buf = Array(7).fill(null);
      }
      buf[c.dow] = c;
    }
  });
  if (buf.some(Boolean)) columns.push(buf);

  return (
    <div className="heatmap">
      {columns.map((col, i) => (
        <div key={i} className="heatmap-col">
          {col.map((cell, j) => (
            <div
              key={j}
              className={`heatmap-cell ${cell ? `level-${levelFor(cell.count, max)}` : "empty"}`}
              title={cell ? `${cell.date} — ${cell.count} dictation${cell.count === 1 ? "" : "s"}` : ""}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

// ─────────────── Icons ───────────────

function CategoryIcon({ category, large }) {
  const cls = `cat-icon ${large ? "large" : ""} cat-${slugify(category)}`;
  return (
    <span className={cls} aria-hidden>
      {renderCategoryIconSvg(category)}
    </span>
  );
}

function renderCategoryIconSvg(category) {
  const stroke = "currentColor";
  const props = { width: "100%", height: "100%", viewBox: "0 0 24 24", fill: "none", stroke, strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" };
  switch (category) {
    case "AI Prompts":
      return (
        <svg {...props}>
          <rect x="3" y="11" width="18" height="10" rx="2" />
          <circle cx="12" cy="5" r="2" />
          <path d="M12 7v4" />
          <line x1="8" y1="16" x2="8" y2="16" />
          <line x1="16" y1="16" x2="16" y2="16" />
        </svg>
      );
    case "Code":
      return (
        <svg {...props}>
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      );
    case "Documents":
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
    case "Emails":
      return (
        <svg {...props}>
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <path d="m22 6-10 7L2 6" />
        </svg>
      );
    case "Work messages":
      return (
        <svg {...props}>
          <line x1="4" y1="9" x2="20" y2="9" />
          <line x1="4" y1="15" x2="20" y2="15" />
          <line x1="10" y1="3" x2="8" y2="21" />
          <line x1="16" y1="3" x2="14" y2="21" />
        </svg>
      );
    case "Personal messages":
      return (
        <svg {...props}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case "Browsing":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="10" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
      );
    case "System":
      return (
        <svg {...props}>
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      );
    default:
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
  }
}

function RefreshIcon({ spinning }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={spinning ? "spin" : ""}>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <polyline points="21 4 21 10 15 10" />
    </svg>
  );
}

// ─────────────── Helpers ───────────────

function levelFor(count, max) {
  if (count === 0) return 0;
  const ratio = count / max;
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.75) return 3;
  return 4;
}

function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatNumber(n) {
  if (n == null) return "—";
  if (n >= 10000) return `${Math.round(n / 100) / 10}K`;
  if (n >= 1000) return n.toLocaleString();
  return n.toString();
}

function formatPercentile(p) {
  if (p < 1) return `${p.toFixed(1)}%`;
  return `${Math.round(p)}%`;
}

function formatDate(unix) {
  const d = new Date(unix * 1000);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function stripExe(name) {
  return name.replace(/\.exe$/i, "");
}

function slugify(s) {
  return s.toLowerCase().replace(/\s+/g, "-");
}
