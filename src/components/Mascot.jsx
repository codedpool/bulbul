// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { IS_ANDROID } from "../platform.js";
import { useMascotKey } from "../mascot.js";
import "./Mascot.css";

// One pose per screen, filed by key. Vite turns each file into a URL and only
// the one on screen is ever fetched.
const POSES = Object.fromEntries(
  Object.entries(import.meta.glob("../assets/mascot/*.webp", { eager: true, import: "default" })).map(
    ([path, url]) => [path.split("/").pop().replace(".webp", ""), url],
  ),
);

// Fills the free space at the bottom of a sidebar, so it shrinks and
// disappears on its own when the window is short.
export default function Mascot({ scope, hidden = false, collapsed = false }) {
  const key = useMascotKey(scope);
  if (IS_ANDROID) return null;
  // The collapsed rail can have its own pose for a page (filed as "<key>-rail");
  // it falls back to the normal one.
  const railKey = collapsed && key ? `${key}-rail` : null;
  const useRail = !!(railKey && POSES[railKey]);
  const src = key ? (useRail ? POSES[railKey] : POSES[key]) : null;
  return (
    <div className={`mascot-slot mascot-${scope}${hidden || !src ? " is-hidden" : ""}`} aria-hidden>
      {src && <img key={useRail ? railKey : key} className={`mascot-img${useRail ? " rail-pose" : ""}`} src={src} alt="" draggable={false} />}
    </div>
  );
}
