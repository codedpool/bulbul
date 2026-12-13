// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IS_ANDROID } from "../platform.js";
import "./SettingsKit.css";
import { useMascot } from "../mascot.js";

// The building blocks every desktop Settings page is made from, so they all
// share one look: a page title with a line saying what the page is for, then
// groups of related rows. On Android the same panes render inside the phone's
// own drill-down, which has its own headings, so there these draw nothing.

export function PaneHeader({ title, lede }) {
  if (IS_ANDROID) return null;
  return (
    <header className="sk-head">
      <h2>{title}</h2>
      {lede && <p>{lede}</p>}
    </header>
  );
}

export function Group({ title, lede, children }) {
  if (IS_ANDROID) return <>{children}</>;
  return (
    <section className="sk-group" aria-label={title}>
      {(title || lede) && (
        <header className={`sk-group-head ${lede ? "" : "bare"}`}>
          {title && <h3>{title}</h3>}
          {lede && <p>{lede}</p>}
        </header>
      )}
      <div className="sk-group-body">{children}</div>
    </section>
  );
}

// A small "i" beside a title. The row says what it does in one line; whoever
// wants the detail hovers (or tabs to, or clicks) the icon and reads it in a
// popover. Click pins it open, which is how you reach a link inside it. Esc
// closes it, and only one is ever open. The phone has no hover, so there the
// same words simply run on inline.
let closeCurrentTip = null;

// Settings' own Escape handler asks this first: if a tip is open, Esc closes
// just the tip and leaves the window alone.
export function closeOpenTip() {
  if (!closeCurrentTip) return false;
  const close = closeCurrentTip;
  closeCurrentTip = null;
  close();
  return true;
}

export function InfoTip({ children, label = "More about this" }) {
  if (IS_ANDROID) return <> {children}</>;
  return <InfoTipPopover label={label}>{children}</InfoTipPopover>;
}

function InfoTipPopover({ children, label }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const popRef = useRef(null);
  const timer = useRef(null);
  const id = useId();

  const close = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
    setPinned(false);
    setPos(null);
  }, []);
  const show = (delay) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(true), delay);
  };
  const hideSoon = () => {
    if (pinned) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(close, 180);
  };
  const keep = () => clearTimeout(timer.current);

  useEffect(() => () => clearTimeout(timer.current), []);

  // One open at a time, and Settings' Escape can find it.
  useEffect(() => {
    if (!open) return undefined;
    if (closeCurrentTip && closeCurrentTip !== close) closeCurrentTip();
    closeCurrentTip = close;
    return () => {
      if (closeCurrentTip === close) closeCurrentTip = null;
    };
  }, [open, close]);

  // Close on a click elsewhere, and when anything scrolls out from under it.
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => {
      if (btnRef.current?.contains(e.target) || popRef.current?.contains(e.target)) return;
      close();
    };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  // Below the icon, or above it when there's no room; kept inside the window.
  useLayoutEffect(() => {
    if (!open || !btnRef.current || !popRef.current) return;
    const a = btnRef.current.getBoundingClientRect();
    const w = popRef.current.offsetWidth;
    const h = popRef.current.offsetHeight;
    const gap = 8;
    const below = a.bottom + gap + h <= window.innerHeight - 8;
    const top = below ? a.bottom + gap : Math.max(8, a.top - gap - h);
    const left = Math.min(Math.max(8, a.left + a.width / 2 - w / 2), window.innerWidth - w - 8);
    setPos({ top, left });
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`sk-info ${open ? "open" : ""}`}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onMouseEnter={() => show(120)}
        onMouseLeave={hideSoon}
        onFocus={() => show(0)}
        onBlur={hideSoon}
        onClick={() => {
          if (open && pinned) close();
          else {
            clearTimeout(timer.current);
            setOpen(true);
            setPinned(true);
          }
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
          <circle cx="8" cy="8" r="6.3" />
          <path d="M8 7.2v3.6" />
          <circle cx="8" cy="4.9" r="0.45" fill="currentColor" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            id={id}
            role="tooltip"
            className="sk-info-pop"
            style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: "hidden" }}
            onMouseEnter={keep}
            onMouseLeave={hideSoon}
            onFocus={keep}
            onBlur={hideSoon}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

const METHOD_ICONS = {
  hold: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
    </svg>
  ),
  tap: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11" />
      <path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2m0-.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.2a6 6 0 0 1-4.8-2.4L4 15.5a1.6 1.6 0 0 1 2.6-1.8L9 16" />
    </svg>
  ),
  mouse: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="6" y="2.5" width="12" height="19" rx="6" />
      <path d="M12 2.5v6.5M6 9h12" />
    </svg>
  ),
};

// One way of starting a dictation: what it is, whether it's on, and (when it
// has any) its own controls underneath. Ones you can switch on or off get a
// toggle; the hold hotkey is always on.
export function Method({ icon, title, hint, info, on, locked, onToggle, children }) {
  return (
    <div className={`sk-method ${on || locked ? "on" : ""}`}>
      <span className="sk-method-icon" aria-hidden>{METHOD_ICONS[icon]}</span>
      <div className="sk-method-text">
        <div className="sk-method-title">{title}{info && <InfoTip label={`More about ${title}`}>{info}</InfoTip>}</div>
        {hint && <div className="sk-method-hint">{hint}</div>}
      </div>
      {locked ? (
        <span className="sk-method-always">Always on</span>
      ) : (
        <label className={`toggle ${on ? "on" : ""}`}>
          <input type="checkbox" checked={!!on} onChange={(e) => onToggle(e.target.checked)} aria-label={title} />
          <span className="toggle-thumb" />
        </label>
      )}
      {children && <div className="sk-method-extra">{children}</div>}
    </div>
  );
}

// One page, several sections, one showing at a time: the same segmented tabs
// the Providers page uses, so a page doesn't turn into a long scroll. The
// panel slides in from the side the new tab is on. On Android the sections
// simply follow one another, as they always did.
export function Tabs({ items, label, mascot }) {
  const [active, setActive] = useState(items[0].id);
  useMascot("settings", mascot ? `${mascot}-${active}` : null);
  const index = Math.max(0, items.findIndex((i) => i.id === active));
  const prev = useRef(index);
  const dir = index >= prev.current ? 1 : -1;
  useEffect(() => {
    prev.current = index;
  }, [index]);

  if (IS_ANDROID) return <>{items.map((i) => <Fragment key={i.id}>{i.node}</Fragment>)}</>;

  function onKeyDown(e) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = items[(index + step + items.length) % items.length];
    setActive(next.id);
    e.currentTarget.querySelector(`[data-tab="${next.id}"]`)?.focus();
  }

  return (
    <>
      <div className="sk-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {items.map((i) => (
          <button
            key={i.id}
            type="button"
            role="tab"
            data-tab={i.id}
            aria-selected={active === i.id}
            tabIndex={active === i.id ? 0 : -1}
            className={`sk-tab ${active === i.id ? "selected" : ""}`}
            onClick={() => setActive(i.id)}
          >
            {i.label}
          </button>
        ))}
      </div>
      <div className="sk-panel" role="tabpanel" key={active} style={{ "--dir": dir }}>
        {items[index].node}
      </div>
    </>
  );
}
