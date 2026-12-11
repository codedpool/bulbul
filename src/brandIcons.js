// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Provider and model-family logos for the Providers and Local models pages.
// The SVGs in assets/brands come from the MIT-licensed @lobehub/icons-static-svg
// package (v1.107.0); each logo remains the trademark of its owner and is shown
// only to identify that provider or model. They are bundled as text, about
// 15 KB in total, and drawn inline so the one-colour logos follow the theme.

const files = import.meta.glob("./assets/brands/*.svg", { query: "?raw", import: "default", eager: true });

const raw = (name) => files[`./assets/brands/${name}.svg`] || "";

const ICONS = {
  groq: raw("groq"),
  openai: raw("openai"),
  anthropic: raw("anthropic"),
  gemini: raw("gemini-color"),
  openrouter: raw("openrouter"),
  mistral: raw("mistral-color"),
  xai: raw("xai"),
  together: raw("together-color"),
  fireworks: raw("fireworks-color"),
  cerebras: raw("cerebras-color"),
  deepseek: raw("deepseek-color"),
  sambanova: raw("sambanova-color"),
  cohere: raw("cohere-color"),
  // Not a Deepgram logo: a plain square with a D, standing in for one.
  deepgram: raw("deepgram"),
  nvidia: raw("nvidia-color"),
  qwen: raw("qwen-color"),
  meta: raw("meta-color"),
};

// The inline SVG markup for a brand id, or "" when there is none.
export function brandSvg(id) {
  return ICONS[id] || "";
}

// The company behind a local speech model, from its catalog id; "" when there
// is no logo for it (Moonshine's maker has none bundled).
export function modelBrand(id) {
  const s = String(id || "").toLowerCase();
  if (s.startsWith("whisper")) return "openai";
  if (s.startsWith("parakeet") || s.startsWith("canary")) return "nvidia";
  if (s.startsWith("qwen")) return "qwen";
  if (s.startsWith("omnilingual")) return "meta";
  if (s.startsWith("cohere")) return "cohere";
  return "";
}
