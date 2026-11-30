// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// Shared host-safety check for both custom-endpoint clients (EndpointStt for
// transcription, EndpointLlm for cleanup/transforms) — kept in one place so
// the two don't drift apart on what counts as "this machine or my own
// network". Mirrors desktop's stt.rs is_private_host/check_key_transport.

package com.bulbul.app

import java.net.InetAddress
import java.net.URL

internal object EndpointCommon {
    /// Hosts where sending a key over plain http is acceptable: this device
    /// or its own network.
    fun isPrivateHost(host: String): Boolean {
        val h = host.trim('[', ']').lowercase()
        if (h == "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true
        try {
            val addr = InetAddress.getByName(h)
            if (addr.isLoopbackAddress || addr.isLinkLocalAddress || addr.isSiteLocalAddress) return true
            // IPv6 unique local (fc00::/7), not covered by isSiteLocalAddress.
            val b = addr.address
            if (b.size == 16 && (b[0].toInt() and 0xfe) == 0xfc) return true
        } catch (_: Exception) {
            // A bare LAN hostname like "ollama-box" resolves fine above; if
            // resolution itself fails, fall through to the dots heuristic.
        }
        return !h.contains('.')
    }

    /// Refuses to send a bearer key unencrypted across the internet.
    fun keyTransportError(url: URL, hasKey: Boolean): String? {
        if (hasKey && url.protocol == "http" && !isPrivateHost(url.host ?: "")) {
            return "Your server key would be sent unencrypted. Use https:// for servers outside your own network."
        }
        return null
    }
}
