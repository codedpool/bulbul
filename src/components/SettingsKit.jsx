// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { Fragment, useEffect, useRef, useState } from "react";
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
export function Method({ icon, title, hint, on, locked, onToggle, children }) {
  return (
    <div className={`sk-method ${on || locked ? "on" : ""}`}>
      <span className="sk-method-icon" aria-hidden>{METHOD_ICONS[icon]}</span>
      <div className="sk-method-text">
        <div className="sk-method-title">{title}</div>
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
