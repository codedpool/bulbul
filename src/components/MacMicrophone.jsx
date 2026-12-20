// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { invoke } from "@tauri-apps/api/core";

// A stop from one screen must finish before another screen starts a test.
let micTransition = Promise.resolve();
export function setMicTest(enabled) {
  const next = micTransition.then(() => invoke("mac_audio_test", { enabled }));
  micTransition = next.catch(() => {});
  return next;
}

export function microphoneOptions(devices, config) {
  const builtin = "@builtin";
  const selected = config.input_device ?? builtin;
  const connectedInputs = devices ?? [];
  const selectedDevice = connectedInputs.find((device) => device.name === selected);
  const visibleSelection = selectedDevice?.built_in ? builtin : selected;
  const hasBuiltIn = connectedInputs.some((device) => device.built_in);
  const available = !devices || !selected || (selected === builtin ? hasBuiltIn : Boolean(selectedDevice));
  const physicalInputs = connectedInputs.filter((device) => !device.built_in && !device.virtual_device);
  const otherInputs = connectedInputs.filter((device) => device.virtual_device && device.name !== selected);
  const inputs = [
    ...(!devices || hasBuiltIn || visibleSelection === builtin
      ? [{ code: builtin, label: "Built-in Microphone", detail: available || hasBuiltIn ? "Recommended" : "Unavailable" }]
      : []),
    { code: "", label: "System Default", detail: "Follows macOS Sound settings" },
    ...(selectedDevice?.virtual_device ? [{ code: selected, label: selected, detail: "Virtual input" }] : []),
    ...(selected && selected !== builtin && !selectedDevice ? [{ code: selected, label: selected, detail: "Unavailable" }] : []),
    ...physicalInputs.map(({ name }) => ({ code: name, label: name })),
  ];

  return { visibleSelection, available, inputs, otherInputs };
}

export function MicrophoneMeter({ level }) {
  // A logarithmic scale keeps quiet speech visible without making silence light up.
  const meterLevel = level > 0 ? Math.max(0, Math.min(1, (20 * Math.log10(level) + 60) / 60)) : 0;
  const meterSegments = 14;
  const litSegments = Math.ceil(meterLevel * meterSegments);
  return (
    <div
      className="mic-chooser-meter"
      role="meter"
      aria-label="Microphone input level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(meterLevel * 100)}
    >
      {Array.from({ length: meterSegments }, (_, index) => (
        <span key={index} className={index < litSegments ? "lit" : undefined} aria-hidden="true" />
      ))}
    </div>
  );
}
