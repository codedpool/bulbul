// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./Combobox.css";

/**
 * Themed single-select dropdown. Reusable replacement for the native
 * `<select>` element, whose popup list always renders with the OS-native
 * widget regardless of styling on the closed control. This component
 * builds the whole thing in DOM so it matches the rest of the app — and
 * actually scrolls when the option list is long.
 *
 * Self-contained styles (Combobox.css) so it works in any window bundle.
 *
 * Props:
 *   value      — the selected option's `code`
 *   options    — Array<{ code: string, label: string, icon?: ReactNode }>
 *   onChange   — (code: string) => void
 *   disabled   — optional, disables interaction and dims the control
 *   width      — optional, CSS width (string or number); default 240px
 *   ariaLabel  — optional, accessible name when there's no visible label
 */
// Matches max-height of .combobox-list in Combobox.css. If you change
// one, change the other — the JS uses this to decide whether to flip
// the popup above the trigger when there isn't enough room below.
const LIST_MAX_HEIGHT = 240;

export default function Combobox({
  value,
  options,
  onChange,
  disabled = false,
  width = 240,
  ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  // "down" puts the popup below the trigger (default); "up" anchors it
  // above. Decided at open time based on viewport space.
  const [direction, setDirection] = useState("down");
  // Where the popup sits. It is drawn in a portal on <body> with fixed
  // coordinates, so no parent's overflow or rounded corners can ever clip it.
  const [pos, setPos] = useState(null);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e) => {
      const t = e.target;
      if (rootRef.current?.contains(t) || listRef.current?.contains(t)) return;
      setOpen(false);
    };
    // The popup is pinned to the screen, so anything that moves the trigger
    // closes it rather than leaving it floating.
    const onMove = (e) => {
      if (listRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    // Capture phase: some parents (the Settings modal) stop mousedown from
    // bubbling, which would leave this popup stranded over whatever opens next.
    document.addEventListener("mousedown", onDocDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDocDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open]);

  // Measure after the popup mounts so its real height decides up or down.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom - 10;
    const above = rect.top - 10;
    const want = Math.min(LIST_MAX_HEIGHT, listRef.current?.scrollHeight ?? LIST_MAX_HEIGHT);
    const up = below < want && above > below;
    setDirection(up ? "up" : "down");
    setPos({
      left: rect.left,
      width: rect.width,
      maxHeight: Math.max(120, Math.min(LIST_MAX_HEIGHT, up ? above : below)),
      ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
  }, [open]);

  // Close on disable transition (e.g. parent toggles off while open).
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  function toggle(e) {
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    setOpen((wasOpen) => !wasOpen);
  }

  const selected = options.find((o) => o.code === value) || options[0];
  const widthStyle = typeof width === "number" ? `${width}px` : width;

  return (
    <div
      className={`combobox ${disabled ? "disabled" : ""}`}
      ref={rootRef}
      style={{ width: widthStyle }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`combobox-trigger ${open ? "open" : ""}`}
        disabled={disabled}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        <span className={`combobox-value ${selected?.icon ? "has-icon" : ""}`}>
          {selected?.icon}
          <span className="combobox-text">{selected?.label ?? ""}</span>
        </span>
        <ComboChevron />
      </button>
      {open &&
        createPortal(
          <div
            ref={listRef}
            className={`combobox-list ${direction === "up" ? "up" : ""}`}
            role="listbox"
            style={
              pos
                ? { position: "fixed", right: "auto", top: "auto", bottom: "auto", ...pos }
                : { position: "fixed", left: 0, top: 0, right: "auto", visibility: "hidden" }
            }
          >
            {options.map((o) => (
              <button
                key={o.code}
                type="button"
                role="option"
                aria-selected={o.code === value}
                className={`combobox-item ${o.icon ? "has-icon" : ""} ${o.code === value ? "selected" : ""}`}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onChange(o.code);
                  setOpen(false);
                }}
              >
                {o.icon}
                <span className="combobox-text">{o.label}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}

function ComboChevron() {
  return (
    <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden>
      <path
        d="M1 1l4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
