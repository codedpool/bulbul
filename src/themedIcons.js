// Themed icon pack on/off. The saved value lives in config (`themed_icons`);
// App mirrors it into this tiny store so any component can read it without
// prop drilling.
import { useSyncExternalStore } from "react";

let on = false;
const listeners = new Set();

export function setThemedIcons(next) {
  next = !!next;
  if (next === on) return;
  on = next;
  listeners.forEach((l) => l());
}

function subscribe(l) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useThemedIcons() {
  return useSyncExternalStore(subscribe, () => on);
}
