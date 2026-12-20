// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Lightweight runtime platform detection for the frontend. Tauri's
// webview UA reliably contains "Mac" / "Linux" / "Windows" / "Android"
// tokens, so we read straight off navigator.userAgent — no plugin
// round-trip needed, and these helpers can be imported at module
// top-level (constants are resolved at module-evaluation time).
//
// If a future Tauri version ships a webview where UA detection is
// unreliable, swap these for `@tauri-apps/plugin-os` calls.

// Dev only: the desktop dev build can show the Android UI inside a phone-sized
// frame (Ctrl+Shift+P in App.jsx loads this page with ?androidPreview), so
// Android screens can be styled without a phone.
const FORCE_ANDROID_PREVIEW = import.meta.env.DEV && new URLSearchParams(window.location.search).has("androidPreview");
export const IS_ANDROID = /Android/i.test(navigator.userAgent) || FORCE_ANDROID_PREVIEW;
export const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
export const IS_MOBILE = IS_ANDROID || IS_IOS;

// Desktop checks are gated on !IS_MOBILE because Android's webview UA
// also contains "Linux" (Android is Linux-based) — without the guard,
// every phone would light up as Linux desktop.
export const IS_MAC = !IS_MOBILE && /Mac/i.test(navigator.userAgent);
export const IS_LINUX = !IS_MOBILE && /Linux/i.test(navigator.userAgent) && !IS_MAC;
export const IS_WINDOWS = !IS_MOBILE && !IS_MAC && !IS_LINUX;

/// Platform-aware label for the autostart toggle in Settings.
export const AUTOSTART_LABEL = IS_MAC
  ? "Open Bulbul at login"
  : IS_LINUX
    ? "Start Bulbul automatically"
    : IS_ANDROID
      ? "Start Bulbul on boot"
      : "Start Bulbul with Windows";

/// Platform-aware "where do I find Bulbul if I close the window"
/// hint. Tray icon hide path uses this; the wording matches what users
/// would actually look for on their OS.
export const RELAUNCH_HINT = IS_MAC
  ? "Re-launch Bulbul from Spotlight or Applications."
  : IS_LINUX
    ? "Re-launch Bulbul from your application launcher."
    : IS_ANDROID
      ? "Re-open Bulbul from your app drawer."
      : "Re-launch Bulbul from the Start menu.";

/// Generic OS noun for hero copy ("Hold your hotkey anywhere on X").
export const OS_NOUN = IS_MAC
  ? "macOS"
  : IS_LINUX
    ? "Linux"
    : IS_ANDROID
      ? "Android"
      : "Windows";

/// Device wording: the same sentence says "computer" on desktop and "phone" here.
export const THIS_DEVICE = IS_ANDROID ? "this phone" : "this computer";
export const YOUR_DEVICE = IS_ANDROID ? "your phone" : "your machine";

/// Theme/appearance hint — Mac and Linux both have system-level
/// dark mode preferences; the label can be more universal.
export const THEME_FOLLOW_HINT = IS_MAC
  ? "Light, dark, or follow macOS."
  : IS_LINUX
    ? "Light, dark, or follow your system."
    : IS_ANDROID
      ? "Light, dark, or follow Android."
      : "Light, dark, or follow Windows.";

/// Pretty name for the OS-level modifier key. Used in coaching text
/// ("Now also hold X") where the raw "Win" reads awkwardly. Mobile
/// has no hardware modifier so the constant exists but isn't surfaced
/// in Android UI copy.
///   Windows: Win key  → "Windows"
///   macOS:   ⌘ Cmd    → "Command"
///   Linux:   Super    → "Super"
export const META_KEY_NAME = IS_MAC
  ? "Command"
  : IS_LINUX
    ? "Super"
    : "Windows";

// Match the backend's modifier aliases while keeping saved shortcuts intact.
export function macShortcutKeyName(key) {
  if (!IS_MAC) return key;
  switch (key.toLowerCase()) {
    case "ctrl":
    case "control":
      return "Control";
    case "alt":
    case "option":
      return "Option";
    case "win":
    case "meta":
    case "super":
    case "cmd":
      return "Command";
    case "shift":
      return "Shift";
    default:
      return key;
  }
}

// rules. Mac and Linux want a transparent body + rounded shell corners
// (Mac: borderless window; Linux: GTK draws borderless windows as sharp
// rectangles, so the window is created transparent and the radius is
// CSS). Windows keeps the opaque shell — DWM rounds borderless-but-
// resizable windows natively on Win11. Android uses its own class since
// the layout (no titlebar, no sidebar footer toggles, safe-area insets)
// diverges from desktop.
if (typeof document !== "undefined") {
  const cls = IS_ANDROID
    ? "platform-android"
    : IS_MAC
      ? "platform-mac"
      : IS_LINUX
        ? "platform-linux"
        : "platform-windows";
  document.documentElement.classList.add(cls);
}

// Bulbul's listing on Google Play (the Android build lives here).
export const GITHUB_REPO_URL = "https://github.com/codedpool/bulbul";
export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=xyz.bulbultypes.app";
