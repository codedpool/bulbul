// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// The Google Play mark: a triangle cut into four coloured facets.
export default function PlayStoreIcon({ size = 18, className = "" }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 512 512"
      aria-hidden="true"
      focusable="false"
    >
      <polygon fill="#00A0FF" points="60,28 300,256 60,484" />
      <polygon fill="#00E175" points="60,28 374,210 300,256" />
      <polygon fill="#FF3A44" points="60,484 374,302 300,256" />
      <polygon fill="#FFD500" points="374,210 452,256 374,302 300,256" />
    </svg>
  );
}
