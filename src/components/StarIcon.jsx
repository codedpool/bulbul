// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useId } from "react";
import Ico, { hasThemedIcon } from "./Ico.jsx";
import { useThemedIcons } from "../themedIcons.js";

// The star for "Star Bulbul". It follows the app's icon setting like the rest:
// with themed icons on it is a puffy clay star in the same teal as the pack
// (or the pack's own `star.webp`, if one is dropped into assets/icons), and
// with them off it is a plain line star that takes the surrounding text colour.
const STAR = "M24.0 10.0 L28.7 19.0 L38.7 20.7 L31.6 28.0 L33.1 38.0 L24.0 33.5 L14.9 38.0 L16.4 28.0 L9.3 20.7 L19.3 19.0Z";

export default function StarIcon({ size = 18, className = "" }) {
  const themed = useThemedIcons();
  const id = useId();
  if (!themed) {
    return (
      <svg className={className} width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
        <path d={STAR} stroke="currentColor" strokeWidth="2.6" strokeLinejoin="round" />
      </svg>
    );
  }
  if (hasThemedIcon("star")) return <Ico name="star" size={size} className={className} />;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={`${id}-body`} cx="36%" cy="30%" r="78%">
          <stop offset="0" stopColor="#7fdcd3" />
          <stop offset="0.55" stopColor="#4fc1b8" />
          <stop offset="1" stopColor="#35a79f" />
        </radialGradient>
        <filter id={`${id}-soft`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>
      <path d={STAR} transform="translate(0 2.2)" fill="#1f6f69" opacity="0.22" stroke="#1f6f69" strokeWidth="7" strokeLinejoin="round" filter={`url(#${id}-soft)`} />
      <path d={STAR} fill={`url(#${id}-body)`} stroke={`url(#${id}-body)`} strokeWidth="7" strokeLinejoin="round" />
      <ellipse cx="19.5" cy="17.5" rx="5" ry="3" fill="#fff" opacity="0.32" transform="rotate(-28 19.5 17.5)" filter={`url(#${id}-soft)`} />
    </svg>
  );
}
