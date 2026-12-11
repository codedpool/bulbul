// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Well-known hosted providers, so the user picks one and pastes a key instead
// of typing a server address. Every entry is still stored as the same custom
// endpoint (url + model + key) in the config; this list only pre-fills the form.
//
// `icon` names a logo in brandIcons.js. `keyUrl` is where to create a key.
// `model` is a starting suggestion the user can change. It is left empty where
// the right choice depends on the account; the form then asks for one.
// Hosts and paths were checked to exist; model ids can drift, which is why the
// form has a Test connection button.

export const OTHER_PROVIDER = "other";

// Speech-to-text: services that accept the OpenAI /audio/transcriptions request,
// plus Deepgram and Gemini, which the app talks to in their own formats (it
// recognizes them by address; see stt.rs). Claude and Grok are not here: they
// take audio through chat APIs we don't call for transcription.
export const STT_PROVIDERS = [
  { id: "openai", icon: "openai", name: "OpenAI", url: "https://api.openai.com/v1", model: "whisper-1", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "together", icon: "together", name: "Together AI", url: "https://api.together.xyz/v1", model: "openai/whisper-large-v3", keyUrl: "https://api.together.ai/settings/api-keys" },
  { id: "fireworks", icon: "fireworks", name: "Fireworks AI", url: "https://audio-turbo.api.fireworks.ai/v1", model: "whisper-v3-turbo", keyUrl: "https://fireworks.ai/account/api-keys" },
  { id: "mistral", icon: "mistral", name: "Mistral (Voxtral)", url: "https://api.mistral.ai/v1", model: "voxtral-mini-latest", keyUrl: "https://console.mistral.ai/api-keys" },
  { id: "deepgram", icon: "deepgram", name: "Deepgram", url: "https://api.deepgram.com/v1", model: "nova-3", keyUrl: "https://console.deepgram.com" },
  { id: "gemini", icon: "gemini", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-transcribe-1", keyUrl: "https://aistudio.google.com/apikey" },
];

// Cleanup: services that accept the OpenAI /chat/completions request. Same
// providers the Note Taker's Ask box offers, plus the fast inference hosts.
export const LLM_PROVIDERS = [
  { id: "openai", icon: "openai", name: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4o-mini", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "anthropic", icon: "anthropic", name: "Anthropic (Claude)", url: "https://api.anthropic.com/v1", model: "claude-haiku-5-5", keyUrl: "https://console.anthropic.com/settings/keys" },
  { id: "gemini", icon: "gemini", name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash-lite", keyUrl: "https://aistudio.google.com/apikey" },
  { id: "xai", icon: "xai", name: "xAI (Grok)", url: "https://api.x.ai/v1", model: "", keyUrl: "https://console.x.ai" },
  { id: "mistral", icon: "mistral", name: "Mistral", url: "https://api.mistral.ai/v1", model: "mistral-small-latest", keyUrl: "https://console.mistral.ai/api-keys" },
  { id: "deepseek", icon: "deepseek", name: "DeepSeek", url: "https://api.deepseek.com", model: "deepseek-chat", keyUrl: "https://platform.deepseek.com/api_keys" },
  { id: "openrouter", icon: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", keyUrl: "https://openrouter.ai/keys" },
  { id: "cerebras", icon: "cerebras", name: "Cerebras", url: "https://api.cerebras.ai/v1", model: "gpt-oss-120b", keyUrl: "https://cloud.cerebras.ai" },
  { id: "together", icon: "together", name: "Together AI", url: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", keyUrl: "https://api.together.ai/settings/api-keys" },
  { id: "fireworks", icon: "fireworks", name: "Fireworks AI", url: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/llama-v3p3-70b-instruct", keyUrl: "https://fireworks.ai/account/api-keys" },
  { id: "sambanova", icon: "sambanova", name: "SambaNova", url: "https://api.sambanova.ai/v1", model: "Meta-Llama-3.3-70B-Instruct", keyUrl: "https://cloud.sambanova.ai/apis" },
  { id: "cohere", icon: "cohere", name: "Cohere", url: "https://api.cohere.ai/compatibility/v1", model: "command-a-03-2025", keyUrl: "https://dashboard.cohere.com/api-keys" },
];

// Which entry a saved address belongs to; "other" when it is none of them.
export function providerForUrl(list, url) {
  const u = String(url || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!u) return OTHER_PROVIDER;
  const hit = list.find((p) => p.url.toLowerCase() === u);
  return hit ? hit.id : OTHER_PROVIDER;
}
