// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// The Android port of desktop's OpenAI-compatible /chat/completions target
// (groq.rs llm_target's OpenaiCompatible branch). Used by Cleanup.kt when
// the user picked "Use your own server" for cleanup — before this file
// existed, Android's Cleanup always called Groq directly regardless of
// that setting, the same silent-ignore gap EndpointStt.kt fixed for STT.

package com.bulbul.app

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

object EndpointLlm {
    private const val TAG = "BulbulEndpointLlm"
    private const val ERROR_BODY_CAP = 300

    /// Runs one chat completion against the user's own OpenAI-compatible
    /// server. Returns (reply, null) on success, or (null, a message fit to
    /// show the user) on any failure.
    fun chat(urlInput: String, model: String, key: String, systemPrompt: String, userText: String): Pair<String?, String?> {
        val url = chatUrl(urlInput) ?: return null to urlError(urlInput)
        val trimmedModel = model.trim()
        if (trimmedModel.isEmpty()) {
            return null to "No model name set for your cleanup server."
        }
        val trimmedKey = key.trim()
        EndpointCommon.keyTransportError(url, trimmedKey.isNotEmpty())?.let { return null to it }

        val host = url.host ?: "the server"
        return try {
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 15_000
                readTimeout = 60_000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                if (trimmedKey.isNotEmpty()) setRequestProperty("Authorization", "Bearer $trimmedKey")
            }
            val payload = JSONObject().apply {
                put("model", trimmedModel)
                put("temperature", 0.2)
                put("max_tokens", 400)
                put("messages", JSONArray().apply {
                    put(JSONObject().put("role", "system").put("content", systemPrompt))
                    put(JSONObject().put("role", "user").put("content", userText))
                })
            }.toString()
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }

            val code = conn.responseCode
            val body = if (code in 200..299) {
                conn.inputStream.bufferedReader().use(BufferedReader::readText)
            } else {
                val err = conn.errorStream?.let { InputStreamReader(it).buffered().readText() } ?: ""
                return null to statusError(host, code, err)
            }
            val content = JSONObject(body)
                .optJSONArray("choices")
                ?.optJSONObject(0)
                ?.optJSONObject("message")
                ?.optString("content")
            if (content.isNullOrEmpty()) null to "The server's reply had no content: ${snippet(body)}" else content to null
        } catch (t: Throwable) {
            Log.w(TAG, "endpoint chat failed", t)
            null to "Couldn't reach $host: ${t.message ?: t.javaClass.simpleName}"
        }
    }

    private fun statusError(host: String, code: Int, body: String): String = when (code) {
        401, 403 -> "$host rejected the key ($code). Check it in Settings."
        404 -> "$host has no /chat/completions endpoint, or doesn't know that model ($code): ${snippet(body)}"
        else -> "$host returned $code: ${snippet(body)}"
    }

    private fun snippet(s: String): String {
        val t = s.trim()
        return if (t.length <= ERROR_BODY_CAP) t else t.take(ERROR_BODY_CAP) + "…"
    }

    private fun chatUrl(input: String): URL? {
        val trimmed = input.trim().trimEnd('/')
        if (trimmed.isEmpty() || !trimmed.contains("://")) return null
        val suffix = "/chat/completions"
        val full = if (trimmed.endsWith(suffix)) trimmed else "$trimmed$suffix"
        return try {
            val url = URL(full)
            if (url.protocol == "http" || url.protocol == "https") url else null
        } catch (_: Exception) {
            null
        }
    }

    private fun urlError(input: String): String {
        val trimmed = input.trim()
        if (trimmed.isEmpty()) return "No server address set. Enter your server's URL in Settings."
        if (!trimmed.contains("://")) {
            return "The server address needs to start with http:// or https:// (got \"$trimmed\")."
        }
        return "The server address isn't a valid http:// or https:// URL."
    }
}
