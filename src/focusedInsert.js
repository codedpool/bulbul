// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";

// When Bulbul's own window is in front, dictated text is not pasted by the OS.
// The backend sends it here as `bulbul-focused-insert` instead (see the
// routing in desktop.rs). This puts it into whatever text field currently has
// focus: a snippet's text, a dictionary word, a search box, a setting.
//
// The Scratchpad editor handles the same event itself (it keeps its own caret
// and autosave state), so fields marked `data-own-insert` are skipped here to
// avoid typing the text twice. With no text field focused the text is simply
// not placed anywhere; it is still saved in Recent activity.

const NON_TEXT_INPUTS = new Set([
  "button", "checkbox", "color", "date", "datetime-local", "file", "hidden",
  "image", "month", "number", "password", "radio", "range", "reset", "submit", "time", "week",
]);

function focusedTextField() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  if (el.hasAttribute("data-own-insert") || el.disabled || el.readOnly) return null;
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && !NON_TEXT_INPUTS.has((el.type || "text").toLowerCase())) return el;
  if (el.isContentEditable) return el;
  return null;
}

function insertInto(el, text) {
  // execCommand goes through the browser's own editing path: it fires the
  // input events React listens for and keeps undo working.
  if (document.execCommand && document.execCommand("insertText", false, text)) return;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setValue = Object.getOwnPropertyDescriptor(proto, "value").set;
    setValue.call(el, el.value.slice(0, start) + text + el.value.slice(end));
    el.setSelectionRange(start + text.length, start + text.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

export function useFocusedInsert() {
  useEffect(() => {
    const un = listen("bulbul-focused-insert", (event) => {
      const text = String(event.payload || "");
      if (!text) return;
      const el = focusedTextField();
      if (el) insertInto(el, text);
    });
    return () => { un.then((f) => f()); };
  }, []);
}
