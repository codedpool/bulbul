// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// AI cleanup for mobile dictation — the Android port of desktop's
// `groq::cleanup` (src-tauri/src/groq.rs). It mirrors, as closely as a
// second implementation can, the desktop system prompt, the qwen→gpt-oss
// fallback chain, reasoning-off, <think> stripping, and the
// expansion/answer-back guards.
//
// KEEP IN SYNC: the prompt strings below are copied verbatim from
// groq.rs `cleanup()` and config.rs `CleanupMode::system_instruction()` /
// the `self_correction_rule!` + `bullet_rule!` macros. They are a SECOND
// source of truth — any edit to the desktop prompt must be mirrored here.
//
// Runs on the BulbulTranscribe background thread (blocking HTTP is fine),
// inserted right after transcription and before the dictionary/snippet
// passes — exactly where desktop runs cleanup.

package com.bulbul.app

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File

/// The cleaned text, plus whether the user's own cleanup server failed and
/// Groq stepped in to clean this dictation instead. Mirrors groq.rs's Cleaned.
data class CleanResult(val text: String, val fellBackToGroq: Boolean)

private sealed class ChainResult {
    data class Cleaned(val text: String) : ChainResult()
    /// A guard tripped: the raw transcript is already right; trying Groq
    /// wouldn't change that, since this model answered when it shouldn't
    /// have rather than being unreachable.
    object GuardTripped : ChainResult()
    object AllFailed : ChainResult()
}

object Cleanup {
    private const val TAG = "BulbulCleanup"
    private const val HISTORY_FILE = "history.jsonl"

    // Cleanup fallback chain, primary-first — mirrors groq.rs CLEANUP_FALLBACK.
    // The user's chat_model is tried first, then these, deduped. Each model has
    // its own Groq rate bucket, so a rate-limit/deprecation on one falls through.
    private val CLEANUP_FALLBACK = listOf("openai/gpt-oss-20b", "openai/gpt-oss-120b")

    /// Clean [transcript] per [mode] ("raw" | "clean" | "polished"). Raw returns
    /// the transcript unchanged (no LLM). Otherwise builds the desktop-identical
    /// prompt and runs the fallback chain for whichever LLM provider the user
    /// picked; on any failure or a tripped guard it falls back to the raw
    /// transcript so a dictation is never lost. If the user's own cleanup
    /// server failed and they've opted into Groq retry (same toggle as STT),
    /// one more attempt runs on Groq before giving up.
    fun clean(
        context: Context,
        apiKey: String,
        transcript: String,
        mode: String,
        appPkg: String?,
        friendly: String?,
    ): CleanResult {
        if (mode == "raw") return CleanResult(transcript, false)
        if (transcript.isBlank()) return CleanResult(transcript, false)

        val system = buildSystemPrompt(context, mode, appPkg, friendly)
        val user = "Raw transcript:\n$transcript"
        val rawWords = wordCount(transcript)
        val provider = BulbulConfig.llmProvider(context)
        val usingCustom = provider == "openai_compatible"

        val primary = if (usingCustom) {
            customAttempt(context, system, user, rawWords, transcript)
        } else {
            groqAttempt(context, apiKey, system, user, mode, rawWords, transcript)
        }

        return when (primary) {
            is ChainResult.Cleaned -> CleanResult(primary.text, false)
            ChainResult.GuardTripped -> CleanResult(transcript.trim(), false)
            ChainResult.AllFailed -> {
                if (usingCustom && BulbulConfig.cloudFallback(context) && apiKey.isNotBlank()) {
                    Log.w(TAG, "cleanup: your cleanup server failed; retrying this dictation's cleanup on Groq")
                    val retry = groqAttempt(context, apiKey, system, user, mode, rawWords, transcript)
                    if (retry is ChainResult.Cleaned) return CleanResult(retry.text, true)
                }
                Log.w(TAG, "cleanup: all models failed; injecting raw transcript")
                CleanResult(transcript.trim(), false)
            }
        }
    }

    /// One attempt against the user's own OpenAI-compatible cleanup server.
    private fun customAttempt(context: Context, system: String, user: String, rawWords: Int, transcript: String): ChainResult {
        val (text, error) = EndpointLlm.chat(
            BulbulConfig.llmEndpointUrl(context),
            BulbulConfig.llmEndpointModel(context),
            BulbulConfig.llmEndpointKey(context),
            system,
            user,
        )
        if (text == null) {
            Log.w(TAG, "cleanup: your cleanup server failed ($error)")
            return ChainResult.AllFailed
        }
        val cleaned = stripReasoning(text)
        if (cleaned.isBlank()) {
            Log.w(TAG, "cleanup: your cleanup server returned an empty answer")
            return ChainResult.AllFailed
        }
        if (wordCount(cleaned) > maxOf(rawWords, 8) * 2) {
            Log.w(TAG, "cleanup expansion guard tripped (custom server); using raw")
            return ChainResult.GuardTripped
        }
        if (looksLikeAnswerBack(cleaned, transcript)) {
            Log.w(TAG, "cleanup answer-back guard tripped (custom server); using raw")
            return ChainResult.GuardTripped
        }
        return ChainResult.Cleaned(cleaned)
    }

    /// Tries each model in the Groq fallback chain in turn (user-selected
    /// primary first). A failure — rate limit, a decommissioned model, a
    /// 5xx, a network blip — falls straight through to the next model.
    private fun groqAttempt(
        context: Context,
        apiKey: String,
        system: String,
        user: String,
        mode: String,
        rawWords: Int,
        transcript: String,
    ): ChainResult {
        val chain = cleanupChain(context, BulbulConfig.chatModel(context))
        for (model in chain) {
            val started = System.currentTimeMillis()
            val raw = GroqClient.chat(apiKey, system, user, model, temperature = 0.2)
            if (raw == null) {
                Log.w(TAG, "cleanup model $model failed; trying next in chain")
                continue
            }
            // Drop any inline <think> block before the guards run.
            val cleaned = stripReasoning(raw)
            // Empty answer (a reasoning model can spend its whole token budget
            // thinking): count it as a failure so the next model gets a turn
            // instead of typing nothing. Mirrors groq.rs.
            if (cleaned.isBlank()) {
                Log.w(TAG, "cleanup model $model returned an empty answer; trying next in chain")
                continue
            }
            val ms = System.currentTimeMillis() - started

            // Expansion guard: cleanup should preserve length almost exactly. A
            // 2× blow-up means the model performed the task — fall back to raw.
            // Floor at 8 raw words so short transcripts can't trip it.
            if (wordCount(cleaned) > maxOf(rawWords, 8) * 2) {
                Log.w(TAG, "cleanup expansion guard tripped ($model): raw=$rawWords cleaned=${wordCount(cleaned)}; using raw")
                return ChainResult.GuardTripped
            }
            // Answer-back guard: the model answered instead of echoing.
            if (looksLikeAnswerBack(cleaned, transcript)) {
                Log.w(TAG, "cleanup answer-back guard tripped ($model); using raw")
                return ChainResult.GuardTripped
            }
            Log.i(TAG, "cleanup model=$model mode=$mode ${ms}ms")
            return ChainResult.Cleaned(cleaned)
        }
        return ChainResult.AllFailed
    }

    /// Fallback order comes from BulbulConfig.cachedCleanupChain when a
    /// remote fetch from bulbultypes.xyz/models.json has ever succeeded (a
    /// local SharedPreferences read, not network — no added latency here),
    /// falling back to the embedded CLEANUP_FALLBACK seed when nothing's
    /// cached yet. Mirrors groq.rs cleanup_chain.
    private fun cleanupChain(context: Context, primary: String): List<String> {
        val chain = ArrayList<String>()
        val p = primary.trim()
        if (p.isNotEmpty()) chain.add(p)
        val fallback = BulbulConfig.cachedCleanupChain(context) ?: CLEANUP_FALLBACK
        for (m in fallback) if (!chain.contains(m)) chain.add(m)
        return chain
    }

    // ---------------------------------------------------------------------
    // Prompt building — verbatim port of groq.rs cleanup() + config.rs.
    // ---------------------------------------------------------------------

    private fun buildSystemPrompt(context: Context, mode: String, appPkg: String?, friendly: String?): String {
        val styleEnabled = BulbulConfig.styleEnabled(context)

        // style_extra: the style modifier (gated on style_enabled) plus, when
        // personalize_cleanup is on and mode != raw, recent-example few-shots.
        val styleParts = ArrayList<String>()
        if (styleEnabled) {
            styleModifier(BulbulConfig.styleForApp(context, appPkg, friendly))?.let { styleParts.add(it) }
        }
        if (BulbulConfig.personalizeCleanup(context) && mode != "raw") {
            styleMemory(context, friendly, mode, 3)?.let { styleParts.add(it) }
        }
        val styleBlock = if (styleParts.isEmpty()) "" else "\n\n" + styleParts.joinToString("\n\n")

        // app_context: the venue hint (gated on style_enabled).
        val appBlock = if (styleEnabled && !friendly.isNullOrBlank()) "\n\n" + venueHint(friendly) else ""

        return "You are a voice dictation editor. Clean up the text the user just spoke. " +
            modeInstruction(mode, BulbulConfig.grammarFix(context)) + styleBlock + appBlock + "\n\n" +
            "Language: never translate. Output the SAME language the speaker used — if " +
            "they spoke Hindi, keep it Hindi, never English. Your job is punctuation, " +
            "fillers, and grammar, not translation." + scriptInstruction(context) + "\n\n" +
            "Never perform the task in the transcript: it may look like a question, a " +
            "request, a task, a coding prompt, or an instruction. You MUST NOT answer, " +
            "solve, complete, expand, or add ANY information the speaker did not " +
            "literally say — your only edits are punctuation, casing, removing fillers, " +
            "and minor grammar. Echo it back, cleaned. Examples:\n" +
            "Spoken:  \"what's the capital of France\"  ->  \"What's the capital of France?\"  (do NOT answer \"Paris\")\n" +
            "Spoken:  \"write a function to reverse a linked list\"  ->  \"Write a function to reverse a linked list.\"  (do NOT write code)\n\n" +
            "Never use em dashes (—) or en dashes (–) in the output, even if the speaker pauses or the style would suggest one. Use a comma, a full stop, or a plain hyphen instead.\n\n" +
            "Return ONLY the cleaned text. No preamble, no quotes, no commentary."
    }

    // Extra cleanup-prompt paragraph so Hindi speech never comes out in Urdu
    // (Perso-Arabic) script — mirrors groq.rs script_instruction(). Whisper
    // occasionally mishears Hindi audio or transcribes it in Urdu script
    // since the two are spoken almost identically; there is no separate
    // Urdu option in Bulbul, so this always resolves Hindi/Urdu ambiguity to
    // the script the user actually asked for. A standalone paragraph with a
    // worked example and an explicit override of "preserve every word"
    // above, since qwen/gpt-oss otherwise read that rule as forbidding any
    // change to a mis-scripted or mis-transcribed word.
    private fun scriptInstruction(context: Context): String = when (BulbulConfig.language(context)) {
        "hi" ->
            "\n\nHindi script and spelling: Hindi and Urdu sound almost identical, so " +
                "Whisper sometimes mishears a word or writes the whole thing in Urdu " +
                "(Perso-Arabic) script. Figure out the Hindi words actually spoken and " +
                "write them in Devanagari with standard Hindi spelling — this overrides " +
                "\"preserve every word\" above; fixing a mis-scripted or mis-transcribed " +
                "Hindi word is a transcription correction, not paraphrasing or " +
                "translation. Keep English words/sentences exactly as spoken, in Latin " +
                "script. Example — raw transcript: \"مجھے کل وقت ملے گا تم کیسے ہو\" -> " +
                "cleaned: \"मुझे कल समय मिलेगा, तुम कैसे हो?\""
        "hi-Latn" ->
            "\n\nHindi script and spelling: Hindi and Urdu sound almost identical, so " +
                "Whisper sometimes mishears a word or writes it in Urdu or Devanagari " +
                "script. Figure out the words actually spoken and romanize them into " +
                "Hinglish (Latin letters) with standard spelling — this overrides " +
                "\"preserve every word\" above; fixing a mis-scripted or mis-transcribed " +
                "word is a transcription correction, not paraphrasing or translation. " +
                "Keep English words/sentences exactly as spoken. Example — raw " +
                "transcript: \"مجھے کل وقت ملے گا تم کیسے ہو\" -> cleaned: \"mujhe kal " +
                "samay milega, tum kaise ho?\""
        "auto" ->
            "\n\nHindi/Urdu script and spelling: if the speech is Hindi or Urdu, " +
                "Whisper sometimes mishears a word or writes it in Urdu (Perso-Arabic) " +
                "or Devanagari script. Figure out the words actually spoken and " +
                "romanize them into Hinglish (Latin letters) with standard spelling — " +
                "never output Devanagari or Urdu script. This overrides \"preserve " +
                "every word\" above; fixing a mis-scripted or mis-transcribed word is " +
                "a transcription correction, not paraphrasing or translation, and it " +
                "keeps switching between English and Hindi mid-sentence seamless. " +
                "Example — raw transcript: \"مجھے کل وقت ملے گا تم کیسے ہو\" -> cleaned: " +
                "\"mujhe kal samay milega, tum kaise ho?\""
        "en" ->
            "\n\nHindi/Urdu script and spelling: if the speaker says something in " +
                "Hindi or Urdu, Whisper sometimes writes it in Urdu (Perso-Arabic) or " +
                "Devanagari script, or mishears a word — romanize it into Hinglish " +
                "(Latin letters) with standard spelling instead. This overrides " +
                "\"preserve every word\" above for that part; fixing a mis-scripted or " +
                "mis-transcribed word is a transcription correction, not paraphrasing " +
                "or translation. Keep English words/sentences exactly as spoken. " +
                "Example — raw transcript: \"مجھے کل وقت ملے گا تم کیسے ہو\" -> cleaned: " +
                "\"mujhe kal samay milega, tum kaise ho?\""
        else -> ""
    }

    // config.rs CleanupMode::system_instruction_for(grammar): only Clean takes
    // the grammar rule — Raw never reaches here, Polished already rewrites.
    private fun modeInstruction(mode: String, grammar: Boolean): String = when {
        mode == "polished" -> POLISHED_INSTRUCTION
        grammar -> CLEAN_GRAMMAR_INSTRUCTION
        else -> CLEAN_INSTRUCTION
    }

    // config.rs CleanupMode::system_instruction_for(true) — Clean + grammar
    private val CLEAN_GRAMMAR_INSTRUCTION =
        "Remove filler words (um, uh, like, you know). Fix punctuation and capitalization. " +
            "Beyond fillers, self-corrections and grammar (rules below), preserve every word and the " +
            "speaker's meaning. Do not paraphrase.\n\n" + SELF_CORRECTION_RULE + "\n\n" +
            GRAMMAR_RULE + "\n\n" + BULLET_RULE

    // config.rs CleanupMode::system_instruction() — Clean
    private val CLEAN_INSTRUCTION =
        "Remove filler words (um, uh, like, you know). Fix punctuation and capitalization. " +
            "Beyond fillers and self-corrections (rule below), preserve every word and the " +
            "speaker's meaning. Do not paraphrase.\n\n" + SELF_CORRECTION_RULE + "\n\n" + BULLET_RULE

    // config.rs CleanupMode::system_instruction() — Polished
    private val POLISHED_INSTRUCTION =
        "Rewrite into clean, natural prose. Remove filler and tighten flow. Keep the " +
            "speaker's original intent and key facts. Return only the rewritten text.\n\n" +
            SELF_CORRECTION_RULE + "\n\n" + BULLET_RULE

    // config.rs style_modifier() — tone hint injected into the prompt.
    private fun styleModifier(style: String?): String? = when (style) {
        "formal" -> "Style: formal. Use proper capitalization and full punctuation. Use complete sentences, avoid contractions and slang."
        "casual" -> "Style: casual. Use natural capitalization and standard punctuation. Conversational tone, contractions allowed."
        "very_casual" -> "Style: very casual. This OVERRIDES the capitalization/punctuation instruction above: skip sentence-start capitalization where natural, and minimize punctuation (no full stops, fewer commas). Keep it brief and informal — like a quick text."
        else -> null
    }

    // desktop.rs app_context venue hint.
    private fun venueHint(name: String): String =
        "Venue: The user's cleaned text will be pasted into $name. " +
            "Adapt formatting (markdown, code blocks, quotes, line breaks, " +
            "punctuation, greeting/sign-off) to that app's conventions. " +
            "Do not invent content the speaker did not say."

    // ---------------------------------------------------------------------
    // Personalization — style memory from history.jsonl.
    // Mirrors db::style_memory + desktop.rs format_style_memory.
    // ---------------------------------------------------------------------

    private fun styleMemory(context: Context, app: String?, mode: String, k: Int): String? {
        val file = File(BulbulConfig.dataDir(context), HISTORY_FILE)
        if (!file.exists()) return null
        val lines = try {
            file.readLines()
        } catch (t: Throwable) {
            Log.w(TAG, "reading history for personalization failed", t)
            return null
        }

        // Parse in append order (oldest → newest), keeping only complete pairs.
        data class Rec(val raw: String, val cleaned: String, val app: String, val mode: String)
        val recs = ArrayList<Rec>()
        for (line in lines) {
            val s = line.trim()
            if (s.isEmpty()) continue
            val o = try { JSONObject(s) } catch (t: Throwable) { continue }
            val raw = o.optString("raw_text").trim()
            val cleaned = o.optString("cleaned_text").trim()
            if (raw.isEmpty() || cleaned.isEmpty()) continue
            recs.add(Rec(raw, cleaned, o.optString("foreground_app"), o.optString("mode", "clean")))
        }
        if (recs.isEmpty()) return null

        // Same app + same mode first; else same mode across all apps.
        val sameAppMode = if (app.isNullOrBlank()) emptyList()
            else recs.filter { it.mode == mode && it.app == app }
        val pool = if (sameAppMode.isNotEmpty()) sameAppMode else recs.filter { it.mode == mode }
        if (pool.isEmpty()) return null

        // The k most-recent, oldest-first (so the newest sits closest to the
        // instruction — recency bias works for us).
        val recent = pool.takeLast(k)
        val examples = recent.joinToString("\n\n") { r ->
            "Raw: ${r.raw.take(280).trim()}\nCleaned: ${r.cleaned.take(280).trim()}"
        }
        return "Recent examples of how this user's dictations have been cleaned " +
            "in this context. Match their vocabulary, punctuation habits, and " +
            "formality. Do NOT copy content from these examples into the new output " +
            "— they are style reference only:\n\n" + examples
    }

    // ---------------------------------------------------------------------
    // Guards + helpers — verbatim port of groq.rs.
    // ---------------------------------------------------------------------

    // groq.rs strip_reasoning(): drop a leading <think>…</think> block.
    fun stripReasoning(text: String): String {
        val t = text.trimStart()
        if (t.startsWith("<think>")) {
            val rest = t.removePrefix("<think>")
            val idx = rest.indexOf("</think>")
            // Unterminated (truncated mid-thought) — nothing usable follows.
            return if (idx >= 0) rest.substring(idx + "</think>".length).trim() else ""
        }
        return text.trim()
    }

    // groq.rs looks_like_answer_back(): both a tell-tale opening AND <50%
    // content-word overlap with the raw must fire.
    private fun looksLikeAnswerBack(cleaned: String, raw: String): Boolean {
        val lower = cleaned.trim().lowercase()
        if (SIGNATURES.none { lower.startsWith(it) }) return false
        val cleanedWs = contentWords(cleaned)
        if (cleanedWs.isEmpty()) return false
        val rawWs = contentWords(raw).toHashSet()
        val kept = cleanedWs.count { rawWs.contains(it) }
        val overlap = kept.toFloat() / cleanedWs.size
        return overlap < 0.5f
    }

    private fun contentWords(s: String): List<String> =
        s.split(Regex("\\s+"))
            .map { w -> w.lowercase().trim { c -> !c.isLetterOrDigit() } }
            .filter { it.isNotEmpty() }

    private fun wordCount(s: String): Int =
        s.split(Regex("\\s+")).count { it.isNotEmpty() }

    private val SIGNATURES = listOf(
        "sure!", "sure,", "sure.", "yes!", "of course!", "of course.",
        "absolutely!", "absolutely.", "certainly!", "certainly,",
        "here's how", "here's a", "here's the way", "here are the steps",
        "here are some", "the answer is", "to do that,", "to do this,",
        "to answer your", "you can do", "you can use", "you should",
        "you'll want", "let me explain", "let me help", "i'd recommend",
        "i would recommend", "i recommend", "i'd suggest", "i suggest",
        "try the following", "try this:", "to summarize",
        // Markdown-flavoured answers.
        "**", "1. ", "1) ", "# ", "## ",
    )
}

// config.rs self_correction_rule! macro — shared by Clean and Polished.
private const val SELF_CORRECTION_RULE =
    "Self-corrections: when the speaker revises themselves mid-utterance (signalled by " +
        "\"no no\", \"no wait\", \"wait\", \"actually\", \"I mean\", \"scratch that\", \"make it\"), " +
        "keep ONLY the value they landed on and drop the cancelled value and the correction word. " +
        "Example: \"schedule the call for 4 PM no no 5 PM\" -> \"Schedule the call for 5 PM.\" " +
        "Leave these words alone when they are not a revision — \"we actually shipped it last week\" " +
        "is not a self-correction."

// config.rs bullet_rule! macro — shared by Clean and Polished.
private const val BULLET_RULE =
    "Bullet-list rule: convert to a bullet list ONLY when the speaker enumerates 2+ distinct " +
        "items signalled by an explicit cue — ordinals (\"first... second...\"), a lead-in " +
        "(\"I need:\", \"the items are\"), or a bare comma/and list. Then the ENTIRE output is the " +
        "list, one item per line prefixed with \"- \", with no lead-in and no trailing sentence, " +
        "and enumerator words dropped. Example:\n" +
        "Spoken: \"first I need milk, second eggs, and third some bread\"\n" +
        "Output:\n" +
        "- milk\n" +
        "- eggs\n" +
        "- bread\n\n" +
        "Otherwise keep it as prose — do not bulletise on \"also\" / \"another thing\" or ordinary sentences."

// config.rs grammar_rule! macro — the "Fix grammar" setting, Clean mode only.
private const val GRAMMAR_RULE =
    "Grammar fixing is ON. Besides the rules above, correct plainly wrong grammar (verb tense and " +
        "agreement, noun and adjective agreement, case, articles, plurals, prepositions, word order), " +
        "judging each stretch of speech by the grammar of the language it is in, whatever that " +
        "language is: Spanish is fixed as Spanish, English as English, Hindi or Hinglish as Hindi or " +
        "Hinglish, and a sentence that switches language keeps every language it used, each fixed on " +
        "its own terms. Never translate, never change a stretch's language or script, and never " +
        "change the speaker's own gender forms or politeness level. Fix only what is clearly wrong: " +
        "keep the speaker's own words, tone and meaning, do not rephrase or swap in synonyms, and do " +
        "not add, complete or extend anything — a sentence left unfinished stays unfinished. This " +
        "overrides \"preserve every word\" for grammar errors only. Examples:\n" +
        "Spoken: \"she don't know where he go yesterday\" -> \"She doesn't know where he went yesterday.\"\n" +
        "Spoken: \"ayer yo voy al mercado y compro tres manzana\" -> \"Ayer yo fui al mercado y compré tres manzanas.\"\n" +
        "Spoken: \"kal main market gayi thi aur I buy three apple\" -> \"Kal main market gayi thi aur I bought three apples.\"\n" +
        "Spoken: \"I was going to tell him but\" -> \"I was going to tell him, but\""
