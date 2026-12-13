// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Several ways to present the same six quick switches, so they can be compared
// side by side in the running app. Every layout reads the same `items` (built
// in App.jsx) and keeps the same state language: off is a plain icon, on is a
// teal tile plus a switch knob wherever there is room to draw one.

// import { useEffect, useRef, useState } from "react";
// import modeStripBird from "../assets/mode-strip-bird.webp";
import "./QuickSwitches.css";
// Only the Edge tab layout is live. The other layouts (Dock, Shelf, Titlebar, Float,
// Index tabs, Magnify, Corner perch, Speed dial, Quick settings) and the layout picker
// are commented out below; PopRow, Knob and the helpers stay because Edge tab uses them.

// export const QS_VARIANTS = [
//   { id: "current", label: "Current" },
//   { id: "dock", label: "Dock" },
//   { id: "shelf", label: "Shelf" },
//   { id: "titlebar", label: "Titlebar" },
//   { id: "float", label: "Float" },
//   { id: "tab", label: "Edge tab" },
//   { id: "index", label: "Index tabs" },
//   { id: "magnify", label: "Magnify" },
//   { id: "corner", label: "Corner perch" },
//   { id: "dial", label: "Speed dial" },
//   { id: "tiles", label: "Quick settings" },
// ];

// const STORE_KEY = "bulbul.qs.variant";

// export function readVariant() {
//   try {
//     const v = localStorage.getItem(STORE_KEY);
//     if (QS_VARIANTS.some((x) => x.id === v)) return v;
//   } catch { /* storage can be unavailable; the default is fine */ }
//   return "current";
// }

// export function saveVariant(v) {
//   try { localStorage.setItem(STORE_KEY, v); } catch { /* ignore */ }
// }

const dictation = (items) => items.filter((i) => i.group === "dictate");
const appWide = (items) => items.filter((i) => i.group === "app");

/** The small on/off switch drawn inside chips, rows and tiles. */
function Knob({ on }) {
  return (
    <span className={`qs-knob ${on ? "on" : ""}`} aria-hidden>
      <span className="qs-knob-dot" />
    </span>
  );
}

// function stateWord(on) {
//   return on ? "On" : "Off";
// }

// /* ───────────────────────── Picker (preview only) ───────────────────────── */

// export function VariantPicker({ value, onChange }) {
//   const [open, setOpen] = useState(false);
//   const root = useRef(null);
//   useEffect(() => {
//     if (!open) return undefined;
//     const away = (e) => { if (root.current && !root.current.contains(e.target)) setOpen(false); };
//     const esc = (e) => { if (e.key === "Escape") setOpen(false); };
//     document.addEventListener("mousedown", away);
//     document.addEventListener("keydown", esc);
//     return () => {
//       document.removeEventListener("mousedown", away);
//       document.removeEventListener("keydown", esc);
//     };
//   }, [open]);
//   const current = QS_VARIANTS.find((v) => v.id === value) || QS_VARIANTS[0];
//   return (
//     <div className="qs-picker" ref={root}>
//       <button
//         type="button"
//         className="qs-picker-head"
//         aria-haspopup="listbox"
//         aria-expanded={open}
//         onClick={() => setOpen((v) => !v)}
//       >
//         <span className="qs-picker-cap">Layout</span>
//         <strong>{current.label}</strong>
//         <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
//           <path d="M6 9l6 6 6-6" />
//         </svg>
//       </button>
//       {open && (
//         <div className="qs-picker-list" role="listbox" aria-label="Quick switches layout (preview)">
//           {QS_VARIANTS.map((v) => (
//             <button
//               key={v.id}
//               type="button"
//               role="option"
//               aria-selected={value === v.id}
//               className={`qs-picker-btn ${value === v.id ? "on" : ""}`}
//               onClick={() => { onChange(v.id); setOpen(false); }}
//             >
//               {v.label}
//             </button>
//           ))}
//         </div>
//       )}
//     </div>
//   );
// }

// /* ───────────────────────────────── Dock ───────────────────────────────── */

// export function QuickDock({ items }) {
//   const groups = [dictation(items), appWide(items)];
//   return (
//     <aside className="qs-dock" aria-label="Quick switches">
//       <div className="qs-dock-body">
//         <img className="qs-dock-bird" src={modeStripBird} alt="" aria-hidden draggable={false} />
//         <div className="qs-dock-capsule">
//           {groups.map((g, gi) => (
//             <div className="qs-dock-group" key={gi}>
//               {g.map((it) => (
//                 <button
//                   key={it.id}
//                   type="button"
//                   role="switch"
//                   aria-checked={it.on}
//                   aria-label={it.label}
//                   className={`qs-dock-btn ${it.on ? "on" : ""}`}
//                   onClick={() => it.set(!it.on)}
//                 >
//                   <span className="qs-dock-icon">{it.icon}</span>
//                   <span className="qs-dock-tip" role="tooltip">
//                     <span className="qs-dock-tip-head">
//                       <strong>{it.label}</strong>
//                       <em className={it.on ? "on" : ""}>{stateWord(it.on)}</em>
//                     </span>
//                     <span className="qs-dock-tip-body">{it.tip}</span>
//                   </span>
//                 </button>
//               ))}
//               {gi === 0 && <span className="qs-dock-rule" aria-hidden />}
//             </div>
//           ))}
//         </div>
//       </div>
//     </aside>
//   );
// }

// /* ───────────────────────────────── Shelf ───────────────────────────────── */

// function Chip({ it, quiet }) {
//   return (
//     <button
//       type="button"
//       role="switch"
//       aria-checked={it.on}
//       className={`qs-chip ${it.on ? "on" : ""} ${quiet ? "quiet" : ""}`}
//       title={`${stateWord(it.on)}. ${it.tip}`}
//       data-tip-side="top"
//       onClick={() => it.set(!it.on)}
//     >
//       <span className="qs-chip-icon">{it.icon}</span>
//       <span className="qs-chip-label">{it.label}</span>
//       <Knob on={it.on} />
//     </button>
//   );
// }

// export function QuickShelf({ items }) {
//   return (
//     <div className="qs-shelf" role="group" aria-label="Quick switches">
//       <div className="qs-shelf-left">
//         {dictation(items).map((it) => <Chip key={it.id} it={it} />)}
//       </div>
//       <div className="qs-shelf-right">
//         {appWide(items).map((it) => <Chip key={it.id} it={it} quiet />)}
//       </div>
//     </div>
//   );
// }

// /* ─────────────────────────────── Titlebar ─────────────────────────────── */

// export function QuickTitlebar({ items }) {
//   const [open, setOpen] = useState(false);
//   const root = useRef(null);

//   useEffect(() => {
//     if (!open) return undefined;
//     const away = (e) => { if (root.current && !root.current.contains(e.target)) setOpen(false); };
//     const esc = (e) => { if (e.key === "Escape") setOpen(false); };
//     document.addEventListener("mousedown", away);
//     document.addEventListener("keydown", esc);
//     return () => {
//       document.removeEventListener("mousedown", away);
//       document.removeEventListener("keydown", esc);
//     };
//   }, [open]);

//   const hidden = appWide(items).some((i) => i.on);

//   return (
//     <div className="qs-tb" ref={root}>
//       <div className="qs-tb-group" role="group" aria-label="Dictation switches">
//         {dictation(items).map((it) => (
//           <button
//             key={it.id}
//             type="button"
//             role="switch"
//             aria-checked={it.on}
//             aria-label={it.label}
//             className={`qs-tb-btn ${it.on ? "on" : ""}`}
//             title={`${it.label}: ${stateWord(it.on).toLowerCase()}. ${it.tip}`}
//             onClick={() => it.set(!it.on)}
//           >
//             <span className="qs-tb-icon">{it.icon}</span>
//           </button>
//         ))}
//         <button
//           type="button"
//           className={`qs-tb-more ${open ? "open" : ""} ${hidden ? "has-on" : ""}`}
//           aria-haspopup="true"
//           aria-expanded={open}
//           aria-label="All quick switches"
//           title="All quick switches"
//           onClick={() => setOpen((v) => !v)}
//         >
//           <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
//             <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
//           </svg>
//         </button>
//       </div>
//       {open && (
//         <div className="qs-tb-pop" role="group" aria-label="All quick switches">
//           <div className="qs-tb-pop-title">While dictating</div>
//           {dictation(items).map((it) => <PopRow key={it.id} it={it} />)}
//           <div className="qs-tb-pop-title">The app</div>
//           {appWide(items).map((it) => <PopRow key={it.id} it={it} />)}
//         </div>
//       )}
//     </div>
//   );
// }

function PopRow({ it }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={it.on}
      className={`qs-row ${it.on ? "on" : ""}`}
      onClick={() => it.set(!it.on)}
    >
      <span className="qs-row-icon">{it.icon}</span>
      <span className="qs-row-text">
        <span className="qs-row-label">{it.label}</span>
        <span className="qs-row-tip">{it.tip}</span>
      </span>
      <Knob on={it.on} />
    </button>
  );
}

// /* ───────────────────────────────── Float ───────────────────────────────── */

// export function QuickFloat({ items }) {
//   return (
//     <div className="qs-float" role="group" aria-label="Quick switches">
//       <div className="qs-fl-pill">
//         {dictation(items).map((it) => (
//           <button
//             key={it.id}
//             type="button"
//             role="switch"
//             aria-checked={it.on}
//             className={`qs-fl-btn ${it.on ? "on" : ""}`}
//             title={`${stateWord(it.on)}. ${it.tip}`}
//             data-tip-side="top"
//             onClick={() => it.set(!it.on)}
//           >
//             <span className="qs-fl-icon">{it.icon}</span>
//             <span className="qs-fl-label">{it.label}</span>
//           </button>
//         ))}
//         <span className="qs-fl-rule" aria-hidden />
//         {appWide(items).map((it) => (
//           <button
//             key={it.id}
//             type="button"
//             role="switch"
//             aria-checked={it.on}
//             aria-label={it.label}
//             className={`qs-fl-app ${it.on ? "on" : ""}`}
//             title={`${it.label}: ${stateWord(it.on).toLowerCase()}. ${it.tip}`}
//             data-tip-side="top"
//             onClick={() => it.set(!it.on)}
//           >
//             <span className="qs-fl-icon">{it.icon}</span>
//           </button>
//         ))}
//       </div>
//     </div>
//   );
// }

/* ───────────────────────────────── Edge tab ───────────────────────────────── */

export function QuickTab({ items }) {
  return (
    <div className="qs-tab" role="group" aria-label="Quick switches">
      <button type="button" className="qs-tab-handle" aria-label="Quick switches" aria-haspopup="true">
        {dictation(items).map((it) => (
          <span key={it.id} className={`qs-tab-dot ${it.on ? "on" : ""}`} aria-hidden />
        ))}
        <svg className="qs-tab-chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M15 6l-6 6 6 6" />
        </svg>
      </button>
      <div className="qs-tab-pop">
        <div className="qs-tab-card">
          <div className="qs-tb-pop-title">While dictating</div>
          {dictation(items).map((it) => <PopRow key={it.id} it={it} />)}
          <div className="qs-tb-pop-title">The app</div>
          {appWide(items).map((it) => <PopRow key={it.id} it={it} />)}
        </div>
      </div>
    </div>
  );
}

// /* ─────────────────────────────── Index tabs ─────────────────────────────── */

// export function QuickIndex({ items }) {
//   return (
//     <div className="qs-ix" role="group" aria-label="Quick switches">
//       <div className="qs-ix-main">
//         {dictation(items).map((it) => (
//           <button
//             key={it.id}
//             type="button"
//             role="switch"
//             aria-checked={it.on}
//             className={`qs-ix-tab ${it.on ? "on" : ""}`}
//             title={`${stateWord(it.on)}. ${it.tip}`}
//             data-tip-side="left"
//             onClick={() => it.set(!it.on)}
//           >
//             <span className="qs-ix-icon">{it.icon}</span>
//             <span className="qs-ix-label">{it.short}</span>
//           </button>
//         ))}
//       </div>
//       <div className="qs-ix-app">
//         {appWide(items).map((it) => (
//           <button
//             key={it.id}
//             type="button"
//             role="switch"
//             aria-checked={it.on}
//             aria-label={it.label}
//             className={`qs-ix-mini ${it.on ? "on" : ""}`}
//             title={`${it.label}: ${stateWord(it.on).toLowerCase()}. ${it.tip}`}
//             data-tip-side="left"
//             onClick={() => it.set(!it.on)}
//           >
//             {it.icon}
//           </button>
//         ))}
//       </div>
//     </div>
//   );
// }

// /* ───────────────────────────────── Magnify ───────────────────────────────── */

// export function QuickMagnify({ items }) {
//   const all = [...dictation(items), null, ...appWide(items)];
//   return (
//     <div className="qs-mg" role="group" aria-label="Quick switches">
//       <div className="qs-mg-bar">
//         {all.map((it) =>
//           it === null ? (
//             <span className="qs-mg-rule" key="rule" aria-hidden />
//           ) : (
//             <button
//               key={it.id}
//               type="button"
//               role="switch"
//               aria-checked={it.on}
//               aria-label={it.label}
//               className={`qs-mg-btn ${it.on ? "on" : ""}`}
//               onClick={() => it.set(!it.on)}
//             >
//               <span className="qs-mg-icon">{it.icon}</span>
//               <span className="qs-mg-dot" aria-hidden />
//               <span className="qs-mg-tip" role="tooltip">
//                 {it.label}
//                 <em className={it.on ? "on" : ""}>{stateWord(it.on)}</em>
//               </span>
//             </button>
//           )
//         )}
//       </div>
//     </div>
//   );
// }

// /* ──────────────────────────────── Corner perch ──────────────────────────────── */

// export function QuickCorner({ items }) {
//   const groups = [dictation(items), appWide(items)];
//   return (
//     <aside className="qs-corner" aria-label="Quick switches">
//       <img className="qs-corner-bird" src={modeStripBird} alt="" aria-hidden draggable={false} />
//       <div className="qs-corner-capsule">
//         {groups.map((g, gi) => (
//           <div className="qs-corner-group" key={gi}>
//             {gi === 1 && <span className="qs-corner-rule" aria-hidden />}
//             {g.map((it) => (
//               <button
//                 key={it.id}
//                 type="button"
//                 role="switch"
//                 aria-checked={it.on}
//                 aria-label={it.label}
//                 className={`qs-dock-btn ${it.on ? "on" : ""}`}
//                 onClick={() => it.set(!it.on)}
//               >
//                 <span className="qs-dock-icon">{it.icon}</span>
//                 <span className="qs-dock-tip" role="tooltip">
//                   <span className="qs-dock-tip-head">
//                     <strong>{it.label}</strong>
//                     <em className={it.on ? "on" : ""}>{stateWord(it.on)}</em>
//                   </span>
//                   <span className="qs-dock-tip-body">{it.tip}</span>
//                 </span>
//               </button>
//             ))}
//           </div>
//         ))}
//       </div>
//     </aside>
//   );
// }

// /* ─────────────────────────────── Speed dial ─────────────────────────────── */

// export function QuickDial({ items }) {
//   const [open, setOpen] = useState(false);
//   const root = useRef(null);

//   useEffect(() => {
//     if (!open) return undefined;
//     const away = (e) => { if (root.current && !root.current.contains(e.target)) setOpen(false); };
//     const esc = (e) => { if (e.key === "Escape") setOpen(false); };
//     document.addEventListener("mousedown", away);
//     document.addEventListener("keydown", esc);
//     return () => {
//       document.removeEventListener("mousedown", away);
//       document.removeEventListener("keydown", esc);
//     };
//   }, [open]);

//   const onCount = items.filter((i) => i.on).length;
//   // Nearest the button first: the three dictation switches, then the app ones.
//   const ordered = [...dictation(items), ...appWide(items)];

//   return (
//     <div className={`qs-dial ${open ? "open" : ""}`} ref={root}>
//       <ul className="qs-dial-list" role="group" aria-label="Quick switches">
//         {ordered.map((it, i) => (
//           <li key={it.id} className={`qs-dial-item ${i === 3 ? "gap" : ""}`} style={{ "--i": i }}>
//             <button
//               type="button"
//               role="switch"
//               aria-checked={it.on}
//               className={`qs-dial-row ${it.on ? "on" : ""}`}
//               tabIndex={open ? 0 : -1}
//               onClick={() => it.set(!it.on)}
//             >
//               <span className="qs-dial-label">{it.label}</span>
//               <span className="qs-dial-icon">{it.icon}</span>
//             </button>
//           </li>
//         ))}
//       </ul>
//       <button
//         type="button"
//         className="qs-dial-fab"
//         aria-expanded={open}
//         aria-label={`Quick switches, ${onCount} on`}
//         onClick={() => setOpen((v) => !v)}
//       >
//         <img src={modeStripBird} alt="" aria-hidden draggable={false} />
//         {onCount > 0 && <span className="qs-dial-badge" aria-hidden>{onCount}</span>}
//       </button>
//     </div>
//   );
// }

// /* ───────────────────────────── Quick settings flyout ───────────────────────────── */

// export function QuickTiles({ items }) {
//   const [open, setOpen] = useState(false);
//   const root = useRef(null);

//   useEffect(() => {
//     if (!open) return undefined;
//     const away = (e) => { if (root.current && !root.current.contains(e.target)) setOpen(false); };
//     const esc = (e) => { if (e.key === "Escape") setOpen(false); };
//     document.addEventListener("mousedown", away);
//     document.addEventListener("keydown", esc);
//     return () => {
//       document.removeEventListener("mousedown", away);
//       document.removeEventListener("keydown", esc);
//     };
//   }, [open]);

//   const tile = (it) => (
//     <button
//       key={it.id}
//       type="button"
//       role="switch"
//       aria-checked={it.on}
//       className={`qs-tl-tile ${it.on ? "on" : ""}`}
//       title={it.tip}
//       onClick={() => it.set(!it.on)}
//     >
//       <span className="qs-tl-icon">{it.icon}</span>
//       <span className="qs-tl-name">{it.label}</span>
//       <span className="qs-tl-state">{stateWord(it.on)}</span>
//     </button>
//   );

//   return (
//     <div className="qs-tl" ref={root}>
//       <button
//         type="button"
//         className={`qs-tl-btn ${open ? "open" : ""}`}
//         aria-haspopup="true"
//         aria-expanded={open}
//         aria-label="Quick switches"
//         onClick={() => setOpen((v) => !v)}
//       >
//         <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
//           <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
//           <circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" />
//         </svg>
//         <span className="qs-tl-leds" aria-hidden>
//           {dictation(items).map((it) => <i key={it.id} className={it.on ? "on" : ""} />)}
//         </span>
//       </button>
//       {open && (
//         <div className="qs-tl-pop" role="group" aria-label="Quick switches">
//           <div className="qs-tl-cap">While dictating</div>
//           <div className="qs-tl-grid">{dictation(items).map(tile)}</div>
//           <div className="qs-tl-cap">The app</div>
//           <div className="qs-tl-grid">{appWide(items).map(tile)}</div>
//         </div>
//       )}
//     </div>
//   );
// }
