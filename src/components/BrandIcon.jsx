// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { brandSvg } from "../brandIcons.js";
import "./BrandIcon.css";

// A provider or model-family logo at 1em, so size it with font-size.
// Renders nothing when the brand has no logo.
export default function BrandIcon({ id, size = 18 }) {
  const svg = brandSvg(id);
  if (!svg) return null;
  return (
    <span
      className="brand-icon"
      aria-hidden
      style={{ fontSize: size }}
      // The markup is a bundled, reviewed file, not user or network input.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
