// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// The GitHub star: a rounded five-point star in warm gold.
export default function StarIcon({ size = 18, className = "" }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 5.9L12 16.7l-5.3 2.9 1.1-5.9L3.4 9.5l6-.8L12 3.2z"
        fill="#f0b43c"
        stroke="#c98a14"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}
