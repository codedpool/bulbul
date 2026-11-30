// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// The Android port of desktop's OpenAI-compatible transcription endpoint
// (stt.rs endpoint_transcribe/parse_transcription_body/is_private_host).
// Before this file existed, picking "Use your own server" for STT on
// Android silently did nothing — BulbulForegroundService always called
// GroqClient regardless of the chosen provider. This is what that option
// actually talks to now.
//
// Same HttpURLConnection-multipart approach as GroqClient.kt, kept as a
// separate small file rather than sharing GroqClient's private helpers,
// since the two talk to different hosts with different auth/error shapes.

package com.bulbul.app

import android.util.Log
import org.json.JSONObject
import java.io.BufferedReader
import java.io.DataOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

object EndpointStt {
    private const val TAG = "BulbulEndpointStt"
    private const val BOUNDARY = "----BulbulEndpointBoundary"
    private const val CRLF = "\r\n"
    private const val ERROR_BODY_CAP = 300

    /// Posts [wav] to the user's own OpenAI-compatible server. Returns
    /// (transcript, null) on success, or (null, a message fit to show the
    /// user) on any failure — a bad URL, an unreachable host, a key that
    /// would travel over plain http off this network, a non-2xx response,
    /// or a 2xx body that isn't a transcript.
    fun transcribe(urlInput: String, model: String, key: String, wav: ByteArray, language: String): Pair<String?, String?> {
        val url = endpointUrl(urlInput) ?: return null to urlError(urlInput)
        val trimmedModel = model.trim()
        if (trimmedModel.isEmpty()) {
            return null to "No model name set for your transcription server."
        }
        val trimmedKey = key.trim()
        EndpointCommon.keyTransportError(url, trimmedKey.isNotEmpty())?.let { return null to it }

        val host = url.host ?: "the server"
        return try {
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 15_000
                readTimeout = 120_000
                setRequestProperty("Content-Type", "multipart/form-data; boundary=$BOUNDARY")
                if (trimmedKey.isNotEmpty()) setRequestProperty("Authorization", "Bearer $trimmedKey")
            }
            DataOutputStream(conn.outputStream).use { out ->
                writeFormField(out, "model", trimmedModel)
                writeFormField(out, "response_format", "json")
                val lang = language.trim()
                if (lang.isNotEmpty() && lang != "auto") {
                    writeFormField(out, "language", if (lang == "hi-Latn") "hi" else lang)
                }
                writeFileField(out, "file", "recording.wav", "audio/wav", wav)
                out.writeBytes("--$BOUNDARY--$CRLF")
            }
            val code = conn.responseCode
            val body = if (code in 200..299) {
                conn.inputStream.bufferedReader().use(BufferedReader::readText)
            } else {
                val err = conn.errorStream?.let { InputStreamReader(it).buffered().readText() } ?: ""
                return null to statusError(host, code, err)
            }
            val text = parseTranscriptionBody(body)
            if (text != null) text to null else null to "The server's reply wasn't a transcript: ${snippet(body)}"
        } catch (t: Throwable) {
            Log.w(TAG, "endpoint transcribe failed", t)
            null to "Couldn't reach $host: ${t.message ?: t.javaClass.simpleName}"
        }
    }

    private fun statusError(host: String, code: Int, body: String): String = when (code) {
        401, 403 -> "$host rejected the key ($code). Check it in Settings."
        404 -> "$host has no /audio/transcriptions endpoint, or doesn't know that model ($code): ${snippet(body)}"
        else -> "$host returned $code: ${snippet(body)}"
    }

    private fun snippet(s: String): String {
        val t = s.trim()
        return if (t.length <= ERROR_BODY_CAP) t else t.take(ERROR_BODY_CAP) + "…"
    }

    /// Servers that ignore response_format=json may answer with bare text.
    private fun parseTranscriptionBody(body: String): String? {
        val t = body.trim()
        try {
            val obj = JSONObject(t)
            if (obj.has("text")) return obj.optString("text").trim()
        } catch (_: Exception) {
            // not JSON (or not the {text: ...} shape) — fall through
        }
        return if (t.isNotEmpty() && !t.startsWith("{") && !t.startsWith("<")) t else null
    }

    /// Accepts the base ("http://localhost:11434/v1") or the full path, with
    /// or without a trailing slash. Returns null on anything unusable.
    private fun endpointUrl(input: String): URL? {
        val trimmed = input.trim().trimEnd('/')
        if (trimmed.isEmpty() || !trimmed.contains("://")) return null
        val suffix = "/audio/transcriptions"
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

    private fun writeFormField(out: DataOutputStream, name: String, value: String) {
        out.writeBytes("--$BOUNDARY$CRLF")
        out.writeBytes("Content-Disposition: form-data; name=\"$name\"$CRLF$CRLF")
        out.write(value.toByteArray(Charsets.UTF_8))
        out.writeBytes(CRLF)
    }

    private fun writeFileField(
        out: DataOutputStream,
        name: String,
        filename: String,
        contentType: String,
        bytes: ByteArray,
    ) {
        out.writeBytes("--$BOUNDARY$CRLF")
        out.writeBytes("Content-Disposition: form-data; name=\"$name\"; filename=\"$filename\"$CRLF")
        out.writeBytes("Content-Type: $contentType$CRLF$CRLF")
        out.write(bytes)
        out.writeBytes(CRLF)
    }
}
