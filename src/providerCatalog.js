// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Well-known hosted providers, so the user picks one and pastes a key instead
// of typing a server address. Every entry is still stored as the same custom
// endpoint (url + model + key) in the config; this list only pre-fills the form.
//
// `mark` and `color` draw the tile's badge (a letter on the brand colour: no
// image files, so no weight added to the app).
//
// `model` is a starting suggestion the user can change. It is left empty where
// the right choice depends on the account; the form then asks for one.
// Hosts and paths were checked to exist; model ids can drift, which is why the
// form has a Test connection button.

export const OTHER_PROVIDER = "other";

// Speech-to-text: services that accept the OpenAI /audio/transcriptions request.
export const STT_PROVIDERS = [
  // 14 languages, no Hindi or Urdu. Bulbul sends it Cohere's own request shape
  // (see is_cohere_host in stt.rs).
  { id: "cohere", mark: "Co", color: "#39594D", name: "Cohere Transcribe 2 (latest)", url: "https://api.cohere.com/v2", model: "cohere-transcribe-2.0" },
  { id: "openai", mark: "O", color: "#10A37F", name: "OpenAI", url: "https://api.openai.com/v1", model: "whisper-1" },
  { id: "together", mark: "T", color: "#0F6FFF", name: "Together AI", url: "https://api.together.xyz/v1", model: "openai/whisper-large-v3" },
  { id: "fireworks", mark: "Fw", color: "#5019C5", name: "Fireworks AI", url: "https://audio-turbo.api.fireworks.ai/v1", model: "whisper-v3-turbo" },
  { id: "mistral", mark: "M", color: "#FA520F", name: "Mistral (Voxtral)", url: "https://api.mistral.ai/v1", model: "voxtral-mini-latest" },
];

// Cleanup: services that accept the OpenAI /chat/completions request.
export const LLM_PROVIDERS = [
  { id: "openai", mark: "O", color: "#10A37F", name: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "openrouter", mark: "Or", color: "#6467F2", name: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { id: "cerebras", mark: "Ce", color: "#F15A29", name: "Cerebras", url: "https://api.cerebras.ai/v1", model: "gpt-oss-120b" },
  { id: "fireworks", mark: "Fw", color: "#5019C5", name: "Fireworks AI", url: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct" },
  { id: "together", mark: "T", color: "#0F6FFF", name: "Together AI", url: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
  { id: "gemini", mark: "G", color: "#4285F4", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash-lite" },
  { id: "mistral", mark: "M", color: "#FA520F", name: "Mistral", url: "https://api.mistral.ai/v1", model: "mistral-small-latest" },
  { id: "deepseek", mark: "Ds", color: "#4D6BFE", name: "DeepSeek", url: "https://api.deepseek.com", model: "deepseek-chat" },
  { id: "xai", mark: "x", color: "#2B2B2B", name: "xAI (Grok)", url: "https://api.x.ai/v1", model: "" },
  { id: "sambanova", mark: "S", color: "#EE7624", name: "SambaNova", url: "https://api.sambanova.ai/v1", model: "Meta-Llama-3.3-70B-Instruct" },
  { id: "cohere", mark: "Co", color: "#39594D", name: "Cohere", url: "https://api.cohere.ai/compatibility/v1", model: "command-a-03-2025" },
];

// Which entry a saved address belongs to; "other" when it is none of them.
export function providerForUrl(list, url) {
  const u = String(url || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!u) return OTHER_PROVIDER;
  const hit = list.find((p) => p.url.toLowerCase() === u);
  return hit ? hit.id : OTHER_PROVIDER;
}
