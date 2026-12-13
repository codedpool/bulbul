// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import HomeView from "./views/HomeView.jsx";
import SettingsView from "./views/SettingsView.jsx";
import { DownloadPill, InterruptedDownloadModal } from "./components/LocalModels.jsx";
import DictionaryView from "./views/DictionaryView.jsx";
import InsightsView from "./views/InsightsView.jsx";
import SnippetsView from "./views/SnippetsView.jsx";
import TransformsView from "./views/TransformsView.jsx";
import StyleView from "./views/StyleView.jsx";
import ScratchpadView from "./views/ScratchpadView.jsx";
import SponsorView from "./views/SponsorView.jsx";
import { useFocusedInsert } from "./focusedInsert.js";
import Mascot, { MobileBird } from "./components/Mascot.jsx";
import bulbulMark from "./assets/bulbul-mark.png";
import {
  // QuickCorner, QuickDial, QuickDock, QuickFloat, QuickIndex, QuickMagnify, QuickShelf, QuickTiles, QuickTitlebar,
  // VariantPicker, readVariant, saveVariant,
  QuickTab,
} from "./components/QuickSwitches.jsx";
import modeStripBird from "./assets/mode-strip-bird.webp";
import OnboardingWizard from "./onboarding/OnboardingWizard.jsx";
import TooltipProvider from "./components/TooltipProvider.jsx";
import FeedbackDialog from "./FeedbackDialog.jsx";
import LinuxSupportBanner from "./LinuxSupportBanner.jsx";
import HotkeyHealthBanner from "./HotkeyHealthBanner.jsx";
import { applyTheme } from "./theme.js";
import Ico from "./components/Ico.jsx";
import { setThemedIcons } from "./themedIcons.js";
import { canTranscribe } from "./provider.js";
import { IS_LINUX, IS_MAC, RELAUNCH_HINT, IS_ANDROID } from "./platform.js";
import "./App.css";
import "./android-cute.css";


function HeartIconPlain({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden style={{ display: "block", overflow: "visible" }}>
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </svg>
  );
}

function NoteIconPlain({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ display: "block" }}>
      <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.2 3.6a.5.5 0 0 1-.8-.4V16h-.5A1.5 1.5 0 0 1 4 14.5z" />
      <path d="M8 9h8M8 12h5" />
    </svg>
  );
}

function HeartIcon({ size = 14 }) {
  return <Ico name="heart-filled" size={Math.round(size * 1.9)} fallback={<HeartIconPlain size={size} />} />;
}

function NoteIcon({ size = 14 }) {
  return <Ico name="bubble" size={Math.round(size * 1.9)} fallback={<NoteIconPlain size={size} />} />;
}

const PLAIN_ICONS = {
  tap: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11" />
      <path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2m0-.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.2a6 6 0 0 1-4.8-2.4L4 15.5a1.6 1.6 0 0 1 2.6-1.8L9 16" />
    </svg>
  ),
  mouse: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="6" y="2.5" width="12" height="19" rx="6" />
      <path d="M12 2.5v6.5M6 9h12" />
    </svg>
  ),
  lower: (
    <svg className="ico-lower" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden>
      <text x="0.5" y="16.5" fontSize="11.5" fontWeight="700" fontFamily="'DM Sans', 'Segoe UI', system-ui, sans-serif">A</text>
      <path d="M10.2 12h3.6M12.4 10l1.9 2-1.9 2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <text x="15.6" y="16.5" fontSize="11.5" fontWeight="700" fontFamily="'DM Sans', 'Segoe UI', system-ui, sans-serif">a</text>
    </svg>
  ),
  window: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 2v10" />
      <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
    </svg>
  ),
  tray: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
      <path d="M1 1l22 22" />
    </svg>
  ),
  icons: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="16" rx="4" />
      <path d="M12 4v16" />
      <rect x="6" y="9" width="3" height="6" rx="1" />
    </svg>
  ),
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M9 22V12h6v10" />
    </svg>
  ),
  insights: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="6" x2="6" y1="20" y2="10" />
      <line x1="12" x2="12" y1="20" y2="4" />
      <line x1="18" x2="18" y1="20" y2="14" />
    </svg>
  ),
  dictionary: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
    </svg>
  ),
  snippets: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="6" cy="6" r="3" />
      <path d="M8.12 8.12 12 12" />
      <path d="M20 4 8.12 15.88" />
      <circle cx="6" cy="18" r="3" />
      <path d="M14.8 14.8 20 20" />
    </svg>
  ),
  transforms: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M15 4V2" />
      <path d="M15 16v-2" />
      <path d="M8 9h2" />
      <path d="M20 9h2" />
      <path d="M17.8 11.8 19 13" />
      <path d="M17.8 6.2 19 5" />
      <path d="m3 21 9-9" />
      <path d="M12.2 6.2 11 5" />
    </svg>
  ),
  style: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 7V4h16v3" />
      <path d="M9 20h6" />
      <path d="M12 4v16" />
    </svg>
  ),
  scratchpad: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M14 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
      <path d="m18 2 4 4-10 10H8v-4z" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
};

// Which themed-pack icon stands in for each plain one.
const PACK_NAME = {
  tap: "hand", mouse: "mouse", lower: "case", window: "power", tray: "eye-slash", icons: "toggle-themed",
  home: "home", insights: "insights", dictionary: "dictionary", snippets: "snippets",
  transforms: "transforms", style: "style", scratchpad: "scratchpad", settings: "settings",
};
// The "Themed icons" switch is the one exception: it shows the look you would
// switch to (themed while the app is plain, plain while the app is themed).
const ICONS = Object.fromEntries(
  Object.entries(PLAIN_ICONS).map(([k, v]) => [k, <Ico key={k} name={PACK_NAME[k]} invert={k === "icons"} fallback={v} />]),
);

const SECTIONS = [
  { id: "home", label: "Home", working: true },
  { id: "insights", label: "Insights", working: true },
  { id: "dictionary", label: "Dictionary", working: true },
  { id: "snippets", label: "Snippets", working: true },
  { id: "transforms", label: "Transforms", working: true },
  { id: "style", label: "Style", working: true },
  { id: "scratchpad", label: "Scratchpad", working: true },
  { id: "settings", label: "Settings", working: true },
];

function App() {
  // Dictation while Bulbul is in front lands in whichever text field is focused.
  useFocusedInsert();
  const [section, setSection] = useState("home");
  const goSponsor = () => {
    setSettingsOpen(false);
    setSection("sponsor");
  };
  const [moreOpen, setMoreOpen] = useState(false); // mobile "More" sheet
  // Settings now lives as a modal popup over the rest of the app, not
  // a routed page. The sidebar's Settings button toggles this; the
  // modal owns its own internal category sidebar + content pane.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsCategory, setSettingsCategory] = useState(null);
  // Which settings section is drilled into on Android (null = the section
  // list). Lifted here so the hardware-back handler can treat it as its own
  // navigation level.
  const [settingsSection, setSettingsSection] = useState(null);
  const [config, setConfig] = useState(null);
  // Themed (clay) icons: an opt-in on desktop, the default on Android where
  // Settings > General offers plain line icons instead.
  useEffect(() => {
    setThemedIcons(IS_ANDROID ? !config?.plain_icons : !!config?.themed_icons);
  }, [config?.themed_icons, config?.plain_icons]);
  // Keep a field that was just tapped in view once the keyboard is up. The
  // keyboard animates in, so wait for it to settle before scrolling.
  useEffect(() => {
    if (!IS_ANDROID) return undefined;
    const onFocus = (e) => {
      const t = e.target;
      if (!t || !/^(INPUT|TEXTAREA)$/.test(t.tagName)) return;
      setTimeout(() => t.scrollIntoView({ block: "center", behavior: "smooth" }), 320);
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);
  // The native side pushes the system-bar and keyboard heights into CSS
  // variables, but its first pushes can arrive before this page has loaded and
  // are then lost. Pull the latest values from the native bridge once mounted,
  // and again when the app comes back to the front.
  useEffect(() => {
    if (!IS_ANDROID) return undefined;
    const pull = () => {
      try {
        const raw = window.BulbulInsets?.get?.();
        if (!raw) return;
        const [nav, ime, top] = String(raw).split("|").map(Number);
        const root = document.documentElement;
        if (nav > 0) root.style.setProperty("--android-nav-inset", `${nav}px`);
        if (top > 0) root.style.setProperty("--android-status-inset", `${top}px`);
        if (Number.isFinite(ime)) {
          root.style.setProperty("--android-ime-inset", `${ime}px`);
          root.classList.toggle("kbd-open", ime > 80);
        }
      } catch { /* bridge missing: keep the CSS fallbacks */ }
    };
    pull();
    const timers = [300, 1000, 2500].map((ms) => setTimeout(pull, ms));
    const onVis = () => { if (!document.hidden) pull(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", pull);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", pull);
    };
  }, []);
  // A completed Mac setup can lose its usable Accessibility grant after an
  // ad-hoc-signed update. Keep the dashboard behind a one-purpose recovery
  // gate until the native trust check answers, rather than briefly showing a
  // dashboard whose dictation cannot type anywhere.
  const [macAccessibilityTrusted, setMacAccessibilityTrusted] = useState(
    IS_MAC ? null : true,
  );
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false); // "Write to me" dialog
  const [status, setStatus] = useState({ state: "idle" });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Preview of the quick-switch layouts (v1.3.1). Only dev builds show the
  // picker and honour the saved choice; everything else stays on "current".
  // Edge tab is the only quick-switch layout now; the layout picker and the other
  // layouts are commented out (see QuickSwitches.jsx).
  // const [qsPick, setQsPick] = useState(readVariant);
  // const showQsPicker = import.meta.env.DEV && !IS_ANDROID;
  // const qsVariant = showQsPicker ? qsPick : "current";
  // const pickQsVariant = (v) => { setQsPick(v); saveVariant(v); };
  const qsVariant = IS_ANDROID ? "none" : "tab";
  // Dev only: Ctrl+Shift+O opens the setup wizard as a throwaway preview. It
  // works on a copy of the config, so nothing it does touches the real one.
  const [onbPreview, setOnbPreview] = useState(null);
  useEffect(() => {
    if (!import.meta.env.DEV || IS_ANDROID) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setOnbPreview((p) =>
          p
            ? null
            : config
              ? // Show what a fresh install sees: the platform's default talk keys, not whatever this machine has saved.
                { ...config, onboarding_completed: false, hotkey: IS_LINUX ? "Ctrl+Alt+Space" : "Ctrl+Win", mouse_button: "middle" }
              : null,
        );
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [config]);
  // Dev only: Ctrl+Shift+P shows the Android UI in a phone-sized frame (an iframe
  // of this same page with ?androidPreview); inside the frame it opens the setup
  // wizard preview on its own.
  const inAndroidFrame = import.meta.env.DEV && new URLSearchParams(window.location.search).has("androidPreview");
  const [androidFrame, setAndroidFrame] = useState(false);
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (!import.meta.env.DEV || inAndroidFrame) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setAndroidFrame((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inAndroidFrame]);
  useEffect(() => {
    if (inAndroidFrame && config && !autoOpenedRef.current) {
      autoOpenedRef.current = true;
      setOnbPreview({ ...config, onboarding_completed: false, onboarding_ever_completed: false });
    }
  }, [inAndroidFrame, config]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [autostartError, setAutostartError] = useState("");
  const [stagedUpdate, setStagedUpdate] = useState(null);
  const [installing, setInstalling] = useState(false);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches
  );

  useEffect(() => {
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const h = (e) => setSystemDark(e.matches);
    if (m.addEventListener) m.addEventListener("change", h);
    else m.addListener(h);
    return () => {
      if (m.removeEventListener) m.removeEventListener("change", h);
      else m.removeListener(h);
    };
  }, []);

  // Android hardware/gesture back. Without this, Back on any open overlay
  // falls straight through to the OS and exits the whole app. We model the
  // open overlays as a stack with a "depth" and keep the browser history depth
  // in sync, so each Back press pops exactly one level — e.g. Settings ▸
  // General → Back → Settings list → Back → dashboard → Back → exit.
  //
  //   0 = Home   +1 = any other page (Sponsor, Insights, Style, ...)
  //   +1 = More sheet OR Settings list   +2 = Settings ▸ section
  // so Back from a page returns to Home, and only Back on Home leaves the app.
  const overlayDepth = (section !== "home" ? 1 : 0) + (moreOpen
    ? 1
    : settingsOpen
    ? (settingsSection ? 2 : 1)
    : 0);
  const depthRef = useRef(0);
  const ignorePopRef = useRef(false);
  // Unsaved edits inside Settings (Providers) register here, so Back can ask
  // before throwing them away.
  const settingsGuardRef = useRef(null);
  const [leaveRequest, setLeaveRequest] = useState(0);

  // Keep browser history depth == logical overlay depth. Opening a level pushes
  // an entry; closing one via an in-app control pops it (guarded so its
  // popstate doesn't double-close).
  useEffect(() => {
    if (!IS_ANDROID) return;
    const prev = depthRef.current;
    if (overlayDepth > prev) {
      for (let i = prev; i < overlayDepth; i++) window.history.pushState({ d: i + 1 }, "");
    } else if (overlayDepth < prev) {
      ignorePopRef.current = true;
      window.history.go(-(prev - overlayDepth));
    }
    depthRef.current = overlayDepth;
  }, [overlayDepth]);

  // Hardware Back → close just the top level.
  useEffect(() => {
    if (!IS_ANDROID) return;
    const onPop = () => {
      if (ignorePopRef.current) {
        ignorePopRef.current = false;
        return;
      }
      if (settingsOpen && settingsSection && settingsGuardRef.current?.dirty) {
        // Put back the history entry this Back press used up and ask first.
        window.history.pushState({ d: depthRef.current }, "");
        setLeaveRequest((n) => n + 1);
        return;
      }
      // The browser already consumed one history entry; pre-decrement so the
      // depth-sync effect above sees a balanced stack and doesn't re-push.
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (settingsOpen && settingsSection) setSettingsSection(null);
      else if (settingsOpen) setSettingsOpen(false);
      else if (moreOpen) setMoreOpen(false);
      else if (section !== "home") setSection("home");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [settingsOpen, settingsSection, moreOpen, section]);

  useEffect(() => {
    invoke("get_config").then((cfg) => {
      setConfig(cfg);
      // First-run Mac onboarding already owns this permission check. For a
      // returning user, query the live TCC trust state at launch: macOS can
      // leave Accessibility visibly enabled for a prior ad-hoc signature
      // while this build is not actually trusted.
      if (IS_MAC && cfg.onboarding_completed) {
        invoke("check_accessibility_status_mac")
          .then((trusted) => setMacAccessibilityTrusted(!!trusted))
          // Never strand the app behind a UI-only failure. The native command
          // is a pure bool query and normally cannot fail; this fallback keeps
          // an older/mismatched backend usable during development.
          .catch(() => setMacAccessibilityTrusted(true));
      } else {
        setMacAccessibilityTrusted(true);
      }
      if (!cfg.privacy_acknowledged) setShowPrivacy(true);
      // Only nudge to Settings for a returning user missing a key — during
      // first-run the onboarding wizard collects the key, so don't also pop
      // Settings open the moment onboarding finishes.
      if (cfg.onboarding_completed && !canTranscribe(cfg))
        setSettingsOpen(true);
    });
    invoke("get_autostart").then(setAutostart).catch(() => {});
    // Dragging the overlay pill (or the Settings picker, from another
    // window) updates overlay_position on the backend directly — patch
    // just that field into our own local snapshot rather than leaving it
    // stale, so this window's *next* unrelated save (spreading `...config`)
    // can't silently drag the pill back to wherever it was when we mounted.
    const unOverlayPos = listen("overlay-position-changed", (e) => {
      setConfig((prev) => (prev ? { ...prev, overlay_position: e.payload } : prev));
    });
    // Same staleness problem, different field: the overlay's own hide
    // button calls set_tray_visible directly, which this window never
    // otherwise hears about — without this, the sidebar/Settings toggle
    // would keep showing the old state until some unrelated save
    // overwrote it back from a stale snapshot.
    const unHideTray = listen("hide-tray-changed", (e) => {
      setConfig((prev) => (prev ? { ...prev, hide_tray: e.payload } : prev));
    });
    // Mode-B auto-update (desktop only): the Rust watcher emits this event
    // after it downloads a new installer. If the user reopens the app
    // between checks, the version is still in the slot — fetch it on
    // mount. Android has no equivalent — Play manages its own update
    // rollout and notifications, and there's no keyless way to ask "is
    // there a newer version on Play" the way desktop asks GitHub — so
    // Bulbul doesn't try to detect updates itself there (see Settings ▸
    // About, which just opens the Play listing on Android instead).
    if (!IS_ANDROID) invoke("get_staged_update_version").then(setStagedUpdate).catch(() => {});
    const unStaged = IS_ANDROID
      ? Promise.resolve(() => {})
      : listen("update-staged", (e) => setStagedUpdate(e.payload));
    const un = listen("bulbul-status", (e) => setStatus(e.payload));
    const onKey = (e) => {
      // Escape-to-hide is desktop-only — Android handles app dismissal
      // via the system back button and home gesture, and there's no
      // physical Escape key on a phone keyboard worth wiring.
      if (e.key === "Escape" && !IS_ANDROID) getCurrentWindow().hide().catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => {
      un.then((f) => f());
      unStaged.then((f) => f());
      unOverlayPos.then((f) => f());
      unHideTray.then((f) => f());
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // Detect macOS native fullscreen so CSS can reposition the sidebar toggle.
  // Uses Tauri's native isFullscreen() signal (same source of truth as the
  // Rust side's win.is_fullscreen() checks) rather than guessing from DOM
  // window/screen size, which can misfire by a rounding pixel or on a
  // maximize when the menu bar/Dock auto-hides. Entering fullscreen is
  // detected instantly; exiting is debounced so the toggle stays put during
  // the ~500ms macOS exit animation (traffic lights are hidden during it),
  // then snaps to position once the animation lands.
  useEffect(() => {
    if (!IS_MAC) return;
    const win = getCurrentWindow();
    let exitTimer = null;
    let mounted = true;
    const check = () => {
      win.isFullscreen().then((fs) => {
        if (!mounted) return;
        if (fs) {
          if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
          setIsFullscreen(true);
        } else if (!exitTimer) {
          exitTimer = setTimeout(() => { setIsFullscreen(false); exitTimer = null; }, 500);
        }
      }).catch(() => {});
    };
    check();
    const un = win.onResized(check);
    return () => {
      mounted = false;
      un.then((f) => f()).catch(() => {});
      if (exitTimer) clearTimeout(exitTimer);
    };
  }, []);

  // Desktop only — stagedUpdate is never set on Android (see the mount
  // effect above), so this never runs there. Returns only on failure; on
  // success the installer takes over and relaunches Bulbul.
  async function installUpdate() {
    setInstalling(true);
    try {
      await invoke("install_staged_update");
    } catch (e) {
      console.error("install_staged_update failed:", e);
      setInstalling(false);
    }
  }

  async function updateConfig(next) {
    // Optimistic, same idiom as toggleAutostart below: reflect the change
    // immediately and revert on failure. Previously this awaited the disk
    // round-trip before touching state at all, which reads as laggy on
    // Android where every settings write is a full file-as-IPC round-trip
    // (e.g. every tap on the Style page).
    const prev = config;
    setConfig(next);
    try {
      await invoke("save_config", { newCfg: next });
    } catch (e) {
      setConfig(prev);
      console.error("save_config failed:", e);
      throw e;
    }
  }

  async function toggleAutostart(next) {
    // Optimistic: flip the switch now, revert if the OS write fails so the
    // toggle never lies about the real state — and say why.
    setAutostart(next);
    setAutostartError("");
    try {
      await invoke("set_autostart", { enabled: next });
    } catch (e) {
      setAutostart(!next);
      setAutostartError(`Couldn't ${next ? "enable" : "disable"} launch at login: ${e}`);
    }
  }

  // Show/hide the system-tray icon. The Rust side persists hide_tray
  // into the config file and flips the live tray visibility in one
  // call, so we mirror the value into local state on success.
  async function toggleHideTray(hide) {
    try {
      await invoke("set_tray_visible", { visible: !hide });
      setConfig((prev) => ({ ...prev, hide_tray: hide }));
    } catch (e) {
      console.error("hide-tray toggle failed", e);
    }
  }

  function setThemePref(pref) {
    applyTheme(pref); // instant, before the async save round-trips
    updateConfig({ ...config, theme: pref });
  }

  async function ackPrivacy() {
    await updateConfig({ ...config, privacy_acknowledged: true });
    setShowPrivacy(false);
  }

  if (!config || (IS_MAC && config.onboarding_completed && macAccessibilityTrusted === null)) {
    return <div className="loading">Loading…</div>;
  }

  const themePref = config.theme || "light";
  const resolvedTheme =
    themePref === "system" ? (systemDark ? "dark" : "light") : themePref === "dark" ? "dark" : "light";

  if (androidFrame) {
    return (
      <div style={{ position: "fixed", inset: 0, zIndex: 3000, background: "#2b2f36", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
        <iframe
          title="Android preview"
          src={`${window.location.pathname}?androidPreview=1`}
          style={{ width: 412, height: 880, border: 0, borderRadius: 26, background: "#fff", transform: "scale(0.7)", transformOrigin: "center", flexShrink: 0 }}
        />
      </div>
    );
  }

  if (onbPreview) {
    return (
      <>
        <OnboardingWizard
          preview
          config={onbPreview}
          updateConfig={async (next) => setOnbPreview(next)}
          onComplete={() => {
            applyTheme(config.theme || "light");
            setOnbPreview(null);
          }}
        />
        <TooltipProvider />
      </>
    );
  }

  if (!config.onboarding_completed) {
    return (
      <>
        <OnboardingWizard
          config={config}
          updateConfig={updateConfig}
          onComplete={() =>
            updateConfig({ ...config, onboarding_completed: true, onboarding_ever_completed: true })
          }
        />
        <DownloadPill />
        <TooltipProvider />
      </>
    );
  }

  // Do not reset onboarding_completed here: API key, language, hotkey, and
  // every other established preference remain intact. This is only the
  // permission-recovery screen for a Mac build that TCC no longer trusts.
  if (IS_MAC && !macAccessibilityTrusted) {
    return (
      <>
        <OnboardingWizard
          config={config}
          updateConfig={updateConfig}
          recovery
          onRecovered={() => setMacAccessibilityTrusted(true)}
        />
        <TooltipProvider />
      </>
    );
  }

  const quickItems = buildQuickItems(config, updateConfig, toggleHideTray);

  const mainView = (
    <>
      {section === "home" && (
        <HomeView
          displayName={config.display_name}
          config={config}
          updateConfig={updateConfig}
        />
      )}
      {section === "dictionary" && <DictionaryView />}
      {section === "insights" && <InsightsView />}
      {section === "snippets" && <SnippetsView />}
      {section === "transforms" && <TransformsView />}
      {section === "style" && <StyleView config={config} updateConfig={updateConfig} />}
      {section === "scratchpad" && <ScratchpadView />}
      {section === "sponsor" && <SponsorView />}
      {!["home", "dictionary", "insights", "snippets", "transforms", "style", "scratchpad", "sponsor"].includes(section) && <ComingSoon id={section} />}
    </>
  );

  // ── Mobile shell ──────────────────────────────────────────────
  // Phones get their own idiom instead of a squeezed desktop: a slim
  // app bar, content, a 4-slot bottom tab bar (the rest of the nav
  // lives in a "More" bottom sheet so tabs stay thumb-sized).
  if (IS_ANDROID) {
    // Bottom tab bar, in this explicit order (Scratchpad sits where Dictionary
    // used to be); everything else lives in the "More" hamburger sheet.
    const PRIMARY_IDS = ["home", "insights", "scratchpad", "transforms"];
    const primary = PRIMARY_IDS.map((id) => SECTIONS.find((s) => s.id === id)).filter(Boolean);
    const secondary = SECTIONS.filter((s) => !PRIMARY_IDS.includes(s.id));
    return (
      <>
      <div className="app-shell m-shell">
        {showPrivacy && <PrivacyModal onAck={ackPrivacy} />}
        <header className="m-appbar">
          <button
            className="m-icon-btn"
            aria-label="Menu"
            onClick={() => setMoreOpen(true)}
          >
            <svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </svg>
          </button>
          <div className="m-appbar-brand">
            <img src={bulbulMark} alt="" className="m-brand-mark" aria-hidden />
            <span className="m-brand-text">bulbul</span>
          </div>
          <MobileBird scope="page" />
        </header>
        <main className="content m-content">{mainView}</main>

        <nav className="m-tabbar">
          {primary.map((s) => (
            <button
              key={s.id}
              className={`m-tab ${section === s.id && !moreOpen ? "active" : ""}`}
              onClick={() => { setSection(s.id); setMoreOpen(false); }}
            >
              <span className="m-tab-icon">{ICONS[s.id]}</span>
              <span className="m-tab-label">{s.label}</span>
            </button>
          ))}
        </nav>

        {moreOpen && (
          <div className="m-sheet-overlay" onClick={() => setMoreOpen(false)}>
            <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
              <MobileBird pose="sponsor" className="m-sheet-bird" />
              <div className="m-sheet-grab" />
              {secondary.map((s) => {
                const isSettings = s.id === "settings";
                return (
                  <button
                    key={s.id}
                    className={`m-sheet-item ${(!isSettings && section === s.id) ? "active" : ""}`}
                    onClick={() => {
                      if (isSettings) { setSettingsSection(null); setSettingsOpen(true); }
                      else setSection(s.id);
                      setMoreOpen(false);
                    }}
                  >
                    <span className="m-sheet-icon">{ICONS[s.id]}</span>
                    <span>{s.label}</span>
                  </button>
                );
              })}
              <div className="m-sheet-foot">
                <span className="m-sheet-brand">
                  <img src={bulbulMark} alt="" className="m-sheet-brand-mark" aria-hidden />
                  <span className="m-sheet-brand-text">bulbul</span>
                </span>
                <button
                  type="button"
                  className="sponsor-pill m-foot-icon"
                  onClick={() => { setMoreOpen(false); goSponsor(); }}
                  aria-label="Sponsor Bulbul"
                  title="Sponsor Bulbul"
                >
                  <Ico name="heart-filled" size={28} fallback={<HeartIcon size={16} />} />
                </button>
                <button
                  type="button"
                  className="sponsor-pill note-pill m-foot-icon"
                  onClick={() => setFeedbackOpen(true)}
                  aria-label="Write to me"
                  title="Write to me"
                >
                  <Ico name="bubble" size={28} fallback={<NoteIcon size={16} />} />
                </button>
                <button
                  type="button"
                  className="sponsor-pill note-pill m-foot-icon"
                  onClick={() => setThemePref(resolvedTheme === "dark" ? "light" : "dark")}
                  aria-label={resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                  title={resolvedTheme === "dark" ? "Light mode" : "Dark mode"}
                >
                  <Ico
                    name={resolvedTheme === "dark" ? "sun" : "moon"}
                    size={28}
                    fallback={resolvedTheme === "dark" ? <span aria-hidden>☀</span> : <span aria-hidden>☾</span>}
                  />
                </button>
                <button
                  type="button"
                  className="sponsor-pill note-pill m-foot-icon"
                  onClick={() => updateConfig({ ...config, plain_icons: !config.plain_icons })}
                  aria-label={config.plain_icons ? "Switch to themed icons" : "Switch to plain icons"}
                  title={config.plain_icons ? "Themed icons" : "Plain icons"}
                >
                  {/* Same icon the desktop switch uses; previews the look you would switch to. */}
                  <Ico
                    name="toggle-themed"
                    invert
                    size={28}
                    fallback={<span className="m-foot-plain">{PLAIN_ICONS.icons}</span>}
                  />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      <SettingsView
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={config}
        updateConfig={updateConfig}
        autostart={autostart}
        onAutostartChange={toggleAutostart}
        autostartError={autostartError}
        onHideTrayChange={toggleHideTray}
        section={settingsSection}
        onSectionChange={setSettingsSection}
        onOpenFeedback={() => setFeedbackOpen(true)}
        onOpenSponsor={goSponsor}
        guardRef={settingsGuardRef}
        leaveRequest={leaveRequest}
      />
      <DownloadPill />
      {feedbackOpen && (
        <FeedbackDialog defaultName={config.display_name || ""} onClose={() => setFeedbackOpen(false)} />
      )}
      <TooltipProvider />
      </>
    );
  }

  return (
    <>
    <div className={`app-shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${isFullscreen ? "is-fullscreen" : ""}`}>
      {!IS_ANDROID && (
        <>
        <TitleBar
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          resolvedTheme={resolvedTheme}
          onToggleTheme={() => setThemePref(resolvedTheme === "dark" ? "light" : "dark")}
          onOpenFeedback={() => setFeedbackOpen(true)}
          onOpenSponsor={goSponsor}
          // quick={qsVariant === "titlebar" ? <QuickTitlebar items={quickItems} /> : qsVariant === "tiles" ? <QuickTiles items={quickItems} /> : null}
          quick={null}
        />
        {IS_MAC && (
          <>
          {/* The native title bar is transparent and the webview covers it,
              so nothing there drags the window on its own. This invisible
              strip is the grab area; the buttons above it sit on top. */}
          <div className="mac-drag-strip" data-tauri-drag-region />
          <button
            className="mac-floating-sidebar-toggle"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <line x1="9" y1="4" x2="9" y2="20" />
            </svg>
          </button>
          {/* Theme toggle lives at the far top-right on mac, mirroring the
              Win/Linux titlebar placement — independent of sidebar state
              so it's always reachable, collapsed or not. */}
          <button
            className="sponsor-pill note-pill mac-floating-note"
            onClick={() => setFeedbackOpen(true)}
            title="Write to the developer"
            aria-label="Write to the developer"
          >
            <NoteIcon size={13} />
          </button>
          <button
            className="sponsor-pill mac-floating-sponsor"
            onClick={goSponsor}
            title="Sponsor Bulbul"
          >
            <HeartIcon size={13} />
            <span>Sponsor</span>
          </button>
          <button
            className="mac-floating-theme-toggle"
            onClick={() => setThemePref(resolvedTheme === "dark" ? "light" : "dark")}
            aria-label={resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={resolvedTheme === "dark" ? "Light theme" : "Dark theme"}
          >
            {resolvedTheme === "dark" ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          </>
        )}
        </>
      )}
      {showPrivacy && <PrivacyModal onAck={ackPrivacy} />}

      <aside className="sidebar">
        <div className="brand">
          <img src={bulbulMark} alt="" className="brand-mark" aria-hidden />
          <div className="brand-text">bulbul</div>
        </div>
        <nav className="nav">
          {SECTIONS.map((s) => {
            // Settings is a modal popup, not a routed page — clicking it
            // opens the overlay instead of swapping the main content.
            const isSettings = s.id === "settings";
            const isActive = isSettings ? settingsOpen : section === s.id;
            return (
            <button
              key={s.id}
              className={`nav-item ${isActive ? "active" : ""} ${s.working ? "" : "pending"}`}
              onClick={() => (isSettings ? setSettingsOpen(true) : setSection(s.id))}
            >
              <span className="nav-icon">{ICONS[s.id]}</span>
              <span className="nav-label">{s.label}</span>
              {!s.working && <span className="nav-tag">soon</span>}
            </button>
            );
          })}
        </nav>
        <Mascot scope="page" hidden={settingsOpen} collapsed={!sidebarOpen} />
        <div className="sidebar-footer">
          <div className={`status status-${status.state}`}>
            <span className="dot" />
            <span>{statusLabel(status.state)}</span>
          </div>
          <div className="version muted small">v1.3.0</div>
        </div>
      </aside>

      {/* <div className={`main-col ${qsVariant === "shelf" ? "has-shelf" : ""} ${qsVariant === "dock" ? "has-dock" : ""} ${qsVariant === "float" ? "has-float" : ""} ${qsVariant === "tab" ? "has-tab" : ""} ${qsVariant === "index" ? "has-index" : ""} ${qsVariant === "magnify" ? "has-magnify" : ""} ${qsVariant === "corner" ? "has-corner" : ""} ${qsVariant === "dial" ? "has-dial" : ""}`}> */}
      <div className={`main-col ${qsVariant === "tab" ? "has-tab" : ""}`}>
      <main className="content">
        {IS_LINUX && <LinuxSupportBanner />}
        <HotkeyHealthBanner config={config} updateConfig={updateConfig} />
        {/* Desktop only — stagedUpdate is never set on Android (see the
            mount effect above); Android's equivalent lives in Settings ▸
            About, which opens the Play listing instead. */}
        {stagedUpdate && (
          <div className="update-banner" role="status">
            <span className="update-banner-dot" aria-hidden />
            <span className="update-banner-text">
              <strong>Bulbul v{stagedUpdate}</strong> is ready — it will install automatically next time Bulbul starts.
            </span>
            <button
              className="update-banner-btn"
              onClick={installUpdate}
              disabled={installing}
            >
              {installing ? "Installing…" : "Install & restart now"}
            </button>
          </div>
        )}
        {mainView}
      </main>
      {/* {qsVariant === "shelf" && <QuickShelf items={quickItems} />}
      {qsVariant === "float" && <QuickFloat items={quickItems} />} */}
      {qsVariant === "tab" && <QuickTab items={quickItems} />}
      {/* {qsVariant === "index" && <QuickIndex items={quickItems} />}
      {qsVariant === "magnify" && <QuickMagnify items={quickItems} />}
      {qsVariant === "corner" && <QuickCorner items={quickItems} />}
      {qsVariant === "dial" && <QuickDial items={quickItems} />} */}
      </div>
      {/* {!IS_ANDROID && qsVariant === "current" && (
        <ModeStrip config={config} updateConfig={updateConfig} toggleHideTray={toggleHideTray} />
      )}
      {!IS_ANDROID && qsVariant === "dock" && <QuickDock items={quickItems} />} */}
    </div>
    {/* {showQsPicker && <VariantPicker value={qsPick} onChange={pickQsVariant} />} */}
    <SettingsView
      open={settingsOpen}
      onClose={() => {
        setSettingsOpen(false);
        setSettingsCategory(null);
      }}
      config={config}
      updateConfig={updateConfig}
      autostart={autostart}
      onAutostartChange={toggleAutostart}
      autostartError={autostartError}
      onHideTrayChange={toggleHideTray}
      onOpenFeedback={() => setFeedbackOpen(true)}
      stagedUpdate={stagedUpdate}
      installUpdate={installUpdate}
      installing={installing}
      openCategory={settingsCategory}
    />
    <DownloadPill />
    {!IS_ANDROID && (
      <InterruptedDownloadModal
        config={config}
        updateConfig={updateConfig}
        onChooseAnother={() => {
          setSettingsCategory("providers");
          setSettingsOpen(true);
        }}
      />
    )}
    {feedbackOpen && (
      <FeedbackDialog defaultName={config.display_name || ""} onClose={() => setFeedbackOpen(false)} />
    )}
    <TooltipProvider />
    </>
  );
}

// A slim strip down the right edge with the switches that used to sit at the
// bottom of the sidebar. It shows icons only and opens on hover or keyboard
// focus, never by itself.
// The six quick switches, shared by every layout in QuickSwitches.jsx and by
// the strip below. `group` is what the switch is about: "dictate" ones change
// how dictating behaves and are the ones people reach for; "app" ones are set
// once. `short` is the label for tight spots.
function buildQuickItems(config, updateConfig, toggleHideTray) {
  return [
    {
      id: "tap",
      group: "dictate",
      label: "Tap to talk",
      short: "Tap to talk",
      on: !!config.tap_to_talk,
      tip: "Tap your hotkey once to start dictating, tap again to stop, instead of holding it down.",
      set: (v) => updateConfig({ ...config, tap_to_talk: v }),
    },
    {
      id: "mouse",
      group: "dictate",
      label: "Mouse mode",
      short: "Mouse mode",
      on: !!config.mouse_mode,
      tip: "Click your chosen mouse button to start dictating, click again to stop. Change the button in Settings, Hotkeys.",
      set: (v) => updateConfig({ ...config, mouse_mode: v }),
    },
    {
      id: "lower",
      group: "dictate",
      label: "All lowercase",
      short: "Lowercase",
      on: !!config.lowercase_mode,
      tip: "Everything Bulbul types comes out in small letters, with no capitals.",
      set: (v) => updateConfig({ ...config, lowercase_mode: v }),
    },
    {
      id: "window",
      group: "app",
      label: "Open at startup",
      short: "At startup",
      on: !!config.open_dashboard_on_launch,
      tip: "On: this window opens when Bulbul starts. Off: Bulbul starts quietly in the tray.",
      set: (v) => updateConfig({ ...config, open_dashboard_on_launch: v }),
    },
    {
      id: "tray",
      group: "app",
      label: "Hide tray icon",
      short: "Hide tray",
      on: !!config.hide_tray,
      tip: `On: the tray icon disappears. Bulbul keeps running and the pill still shows while you dictate. ${RELAUNCH_HINT}`,
      set: (v) => toggleHideTray(v),
    },
    {
      id: "icons",
      group: "app",
      label: "Themed icons",
      short: "Clay icons",
      on: !!config.themed_icons,
      tip: "On: the app uses the colourful clay icon set instead of the plain line icons.",
      set: (v) => updateConfig({ ...config, themed_icons: v }),
    },
  ].map((it) => ({ ...it, icon: ICONS[it.id] }));
}

function ModeStrip({ config, updateConfig, toggleHideTray }) {
  // Open/close is state with a short delay each way, not :hover. A graze of
  // the edge no longer toggles the panel, and moving between buttons never
  // closes it in between.
  const [open, setOpen] = useState(false);
  const timer = useRef(null);
  const openSoon = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), 70); };
  const closeSoon = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), 300); };
  useEffect(() => () => clearTimeout(timer.current), []);

  const items = buildQuickItems(config, updateConfig, toggleHideTray);

  return (
    <aside className={`mode-strip ${open ? "open" : ""}`} aria-label="Quick switches">
      <div
        className="mode-panel"
        onMouseEnter={openSoon}
        onMouseLeave={closeSoon}
        onFocus={(e) => { if (e.target.matches(":focus-visible")) { clearTimeout(timer.current); setOpen(true); } }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) closeSoon(); }}
      >
        {items.map((it) => (
          <button
            key={it.id}
            type="button"
            role="switch"
            aria-checked={it.on}
            className={`mode-btn ${it.on ? "on" : ""}`}
            data-tip-side="left"
            title={`${it.on ? "On" : "Off"}. ${it.tip}`}
            onClick={() => it.set(!it.on)}
          >
            <span className="mode-icon">{ICONS[it.id]}</span>
            <span className="mode-label">{it.label}</span>
            <span className={`toggle ${it.on ? "on" : ""}`} aria-hidden><span className="toggle-thumb" /></span>
          </button>
        ))}
      </div>
      <img className="mode-bird" src={modeStripBird} alt="" aria-hidden draggable={false} />
    </aside>
  );
}

function TitleBar({ sidebarOpen, onToggleSidebar, resolvedTheme, onToggleTheme, onOpenFeedback, onOpenSponsor, quick }) {
  const [isMaximized, setIsMaximized] = useState(false);
  const win = getCurrentWindow();

  useEffect(() => {
    let mounted = true;
    win.isMaximized().then((m) => mounted && setIsMaximized(m)).catch(() => {});
    const un = win.onResized(() => {
      win.isMaximized().then((m) => mounted && setIsMaximized(m)).catch(() => {});
    });
    return () => {
      mounted = false;
      un.then((f) => f()).catch(() => {});
    };
  }, []);

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left">
        {/* On macOS the sidebar toggle lives inside the sidebar (below the
            brand mark) — pairing it with the traffic lights looked
            cramped. Win/Linux keep it here so it sits next to the custom
            titlebar controls the OS doesn't provide. */}
        {!IS_MAC && (
          <button
            className="tb-btn tb-sidebar"
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            onClick={onToggleSidebar}
          >
            <Ico name="toggle" size={22} fallback={
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                <rect x="1.5" y="2.5" width="13" height="11" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
                <line x1="6" y1="3" x2="6" y2="13" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            } />
          </button>
        )}
      </div>
      <div className="titlebar-spacer" data-tauri-drag-region />
      <div className="titlebar-controls">
        {quick}
        {!IS_MAC && (
          <button
            className="sponsor-pill tb-sponsor"
            onClick={onOpenSponsor}
            title="Sponsor Bulbul"
          >
            <HeartIcon size={13} />
            <span>Sponsor</span>
          </button>
        )}
        {!IS_MAC && (
          <button
            className="sponsor-pill note-pill tb-note"
            onClick={onOpenFeedback}
            title="Write to the developer"
            aria-label="Write to the developer"
          >
            <NoteIcon size={13} />
          </button>
        )}
        <button
          className="tb-btn"
          aria-label={resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={resolvedTheme === "dark" ? "Light theme" : "Dark theme"}
          onClick={onToggleTheme}
        >
          {resolvedTheme === "dark" ? (
            <Ico name="sun" size={22} fallback={
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            } />
          ) : (
            <Ico name="moon" size={22} fallback={
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            } />
          )}
        </button>
        {/* On macOS the OS owns minimize / maximize / close — the red,
            yellow, green traffic lights on the left. Rendering our own
            buttons next to them would be visually doubled. The theme
            toggle stays because it isn't a window-control. */}
        {!IS_MAC && (
          <>
            <button
              className="tb-btn"
              aria-label="Minimize"
              title="Minimize"
              onClick={() => win.minimize().catch(() => {})}
            >
              <Ico name="minimize" size={20} fallback={
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                  <line x1="1.5" y1="5" x2="8.5" y2="5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
                </svg>
              } />
            </button>
            <button
              className="tb-btn"
              aria-label={isMaximized ? "Restore" : "Maximize"}
              title={isMaximized ? "Restore" : "Maximize"}
              onClick={() => win.toggleMaximize().catch(() => {})}
            >
              {isMaximized ? (
                <Ico name="restore" size={20} fallback={
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                    <rect x="2" y="3.2" width="5.5" height="5.5" fill="none" stroke="currentColor" strokeWidth="1" />
                    <path d="M3.2 3.2 V1.5 H8.5 V6.8 H6.8" fill="none" stroke="currentColor" strokeWidth="1" />
                  </svg>
                } />
              ) : (
                <Ico name="maximize" size={20} fallback={
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                    <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
                  </svg>
                } />
              )}
            </button>
            <button
              className="tb-btn tb-close"
              aria-label="Close"
              title="Close"
              onClick={() => win.close().catch(() => {})}
            >
              <Ico name="close" size={20} fallback={
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                  <line x1="1.5" y1="1.5" x2="8.5" y2="8.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
                  <line x1="8.5" y1="1.5" x2="1.5" y2="8.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
                </svg>
              } />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function PrivacyModal({ onAck }) {
  return (
    <div className="modal-overlay">
      <div className="modal">
        <h2>Before you start</h2>
        <p>
          Bulbul sends your spoken audio to <strong>Groq's servers</strong> for
          transcription and cleanup, using <em>your</em> API key. Your transcripts,
          audio, dictionary, and notes never leave your machine for any other purpose.
        </p>
        <p className="muted small">
          Anonymous usage stats (counts, durations, error categories) are on by default
          so I can see what works and what breaks. They never include your transcripts,
          audio, or which app you're typing into. Flip them off in Settings → Privacy
          if you'd rather not share.
        </p>
        <p className="muted">
          Make sure you trust Groq's privacy policy before dictating sensitive content.
        </p>
        <button className="primary" onClick={onAck}>Got it</button>
      </div>
    </div>
  );
}

function ComingSoon({ id }) {
  const titles = {
    insights: "Insights",
    dictionary: "Dictionary",
    snippets: "Snippets",
    transforms: "Transforms",
    style: "Style",
    scratchpad: "Scratchpad",
  };
  const blurbs = {
    insights: "Usage stats, your voice profile, top corrections — coming as part of the V2 build.",
    dictionary: "Manage word substitutions Bulbul applies before injection.",
    snippets: "Saved phrases that expand on trigger (e.g. \"my email\" → real email).",
    transforms: "Multiple polish prompts — Polish, Make Formal, Bulletize, and your own.",
    style: "Your voice profile: most-used words, peak hours, catchphrases.",
    scratchpad: "Standalone notes window with Transforms applied to selections.",
  };
  return (
    <div className="page coming-soon">
      <header className="page-header">
        <h1>{titles[id] || id}</h1>
        <p className="muted small">{blurbs[id]}</p>
      </header>
      <div className="empty-state">
        <p className="muted">Coming soon.</p>
      </div>
    </div>
  );
}

function statusLabel(state) {
  switch (state) {
    case "listening": return "Listening";
    case "processing": return "Processing";
    case "injecting": return "Injecting";
    case "done": return "Done";
    case "error": return "Error";
    default: return "Idle";
  }
}

export default App;
