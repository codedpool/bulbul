import { useThemedIcons } from "../themedIcons.js";

// The themed pack: one small webp per icon, keyed by file name.
const PACK = import.meta.glob("../assets/icons/*.webp", { eager: true, import: "default" });
const BY_NAME = {};
for (const [path, url] of Object.entries(PACK)) {
  BY_NAME[path.split("/").pop().replace(".webp", "")] = url;
}

/** Whether the pack has art for this name (used by the missing-icon check). */
export const hasThemedIcon = (name) => !!BY_NAME[name];

/**
 * Draws the themed icon `name` when "Themed icons" is on, otherwise the
 * normal `fallback` icon. `size` is the full frame in CSS px (the art sits
 * inside about 76% of it, so pass a little more than the plain icon's size).
 */
export default function Ico({ name, size = 20, className = "", invert = false, fallback = null }) {
  const on = useThemedIcons();
  // `invert` is for the switch that turns the pack on: it previews the look you
  // would switch to, so it is themed while everything else is plain and plain
  // while everything else is themed.
  const src = (invert ? !on : on) ? BY_NAME[name] : null;
  if (!src) return fallback;
  return (
    <img
      className={className ? `ico-img ${className}` : "ico-img"}
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden
      draggable={false}
    />
  );
}
