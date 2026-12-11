// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Which Bulbul pose to show. Pages report a key (e.g. "insights-voice") and the
// sidebar renders the matching pose. Two scopes: "page" for the main sidebar,
// "settings" for the Settings popup's own sidebar.
import { useEffect, useSyncExternalStore } from "react";
import { IS_ANDROID } from "./platform.js";

const keys = { page: null, settings: null };
const listeners = new Set();

function set(scope, key) {
  if (keys[scope] === key) return;
  keys[scope] = key;
  listeners.forEach((l) => l());
}

function subscribe(l) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useMascotKey(scope) {
  return useSyncExternalStore(subscribe, () => keys[scope]);
}

// Call from a page or tab: shows `key` while it is mounted, clears it after.
// A null key does nothing, so it is safe to call with a conditional value.
export function useMascot(scope, key) {
  useEffect(() => {
    if (IS_ANDROID || !key) return undefined;
    set(scope, key);
    return () => {
      if (keys[scope] === key) set(scope, null);
    };
  }, [scope, key]);
}
