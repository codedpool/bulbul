// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// The foreground service that owns Bulbul's floating bubble + (later)
// the mic stream.
//
// Why a foreground service?
//   - Android kills background processes that hold the mic; a fg
//     service with FOREGROUND_SERVICE_MICROPHONE is the only way to
//     keep capturing while the user is in another app.
//   - The same lifecycle is the natural owner of the WindowManager
//     overlay that hosts the bubble — when the service dies, the
//     bubble goes with it (no leaked windows).
//
// Phase 5 scope (this file): the service starts up, surfaces a
// persistent notification ("Bulbul is listening"), and adds a
// draggable circular bubble to the system overlay layer. Tap,
// long-press, and drag are detected and logged — they don't yet
// trigger dictation. Audio capture + JNI bridge to Rust + transcript
// injection all land in Phase 6.
//
// Lifecycle:
//   - BulbulAccessibilityService starts us with startForegroundService
//     the first time the user focuses an editable field after the
//     service is enabled.
//   - We stop ourselves once the focused field goes away for more
//     than a short grace period, so the notification doesn't linger
//     when the user is just reading. (Grace logic lands with the
//     focus-tracking improvements.)
//   - The bubble is drawn in TYPE_APPLICATION_OVERLAY which sits
//     above the IME — that's the layer system overlays live in. The
//     keyboard underneath stays interactive because the bubble's
//     LayoutParams flags don't include FLAG_NOT_FOCUSABLE clears.

package com.bulbul.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.util.Log
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.core.app.NotificationCompat
import java.io.File
import java.io.FileOutputStream
import kotlin.concurrent.thread

class BulbulForegroundService : Service() {

    private var windowManager: WindowManager? = null
    private var bubbleView: BubbleView? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var recorder: AudioRecorder? = null

    /// True while the fg notification is showing the permission-recovery
    /// CTA (a mic/overlay permission was revoked mid-use). Lets us repaint
    /// back to the normal notification exactly once when it recovers.
    private var inRecovery = false

    /// The foreground app captured when the current recording started, so
    /// the transcript is tagged with the app it was dictated into even if
    /// focus shifts by the time transcription returns.
    private var pendingAppPackage: String? = null

    /// The snooze drop-target shown at the bottom of the screen while the
    /// bubble is being dragged; dropping the bubble onto it snoozes Bulbul.
    /// Its center (screen px) is cached so the drag-end hit-test is cheap.
    private var snoozeTargetView: SnoozeTargetView? = null
    private var snoozeCenterX = 0
    private var snoozeCenterY = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Log.i(TAG, "service onCreate")
        createNotificationChannel()
        startInForeground()
        recorder = AudioRecorder(this)
        purgeSavedRecordings()
        showBubble()
        spawnModelConfigRefresh()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Sticky so the system restarts us if we're killed for memory
        // pressure while the user has Bulbul enabled. The
        // AccessibilityService will re-trigger us anyway, but sticky
        // smooths over edge cases.
        return START_STICKY
    }

    override fun onDestroy() {
        Log.i(TAG, "service onDestroy")
        // Drop any in-flight recording on the floor so the mic
        // releases — we don't want a half-finished clip lingering
        // after the service dies.
        try { recorder?.stop() } catch (_: Throwable) {}
        recorder = null
        hideBubble()
        super.onDestroy()
    }

    /// Tap-to-toggle: first tap starts the recorder, second tap stops
    /// it, transcribes via Groq, and injects the result into the
    /// focused field. If Groq fails for any reason (no API key, no
    /// network, server error) the bubble turns red and the audio is held in
    /// memory so a tap can retry it.
    private fun onBubbleTap() {
        val r = recorder ?: return
        // Tapping a failed bubble sends the same audio again, so nobody has
        // to say it twice. The audio lives only in memory (see retryWav).
        val saved = retryWav
        if (!r.isRecording() && saved != null) {
            retryWav = null
            processCapturedAudio(saved)
            return
        }
        if (r.isRecording()) {
            val wav = r.stop()
            val wasCommand = commandRecording
            commandRecording = false
            bubbleView?.setRecording(false)
            if (wav != null) {
                if (wasCommand) processCommandAudio(wav) else processCapturedAudio(wav)
            }
        } else {
            val ok = r.start()
            if (ok) {
                retryWav = null
                pendingAppPackage = BulbulAccessibilityService.targetPackage
                bubbleView?.setRecording(true)
                restoreNormalNotification()
            } else {
                // Mic revoked mid-use: the recorder can't start. Surface it
                // via the tappable recovery notification instead of failing
                // silently (the bubble would otherwise just do nothing).
                Log.w(TAG, "recorder failed to start — RECORD_AUDIO probably not granted")
                showPermissionRecovery("Microphone is off")
            }
        }
    }

    /// Long-press: hold-to-talk. Press starts; release stops + sends.
    /// BubbleView fires the release once it sees ACTION_UP after a
    /// long-press has fired.
    private fun onBubbleLongPress() {
        val r = recorder ?: return
        if (!r.isRecording()) {
            if (r.start()) {
                retryWav = null
                pendingAppPackage = BulbulAccessibilityService.targetPackage
                bubbleView?.setRecording(true)
                restoreNormalNotification()
            } else {
                Log.w(TAG, "recorder failed to start on long-press — RECORD_AUDIO probably not granted")
                showPermissionRecovery("Microphone is off")
            }
        }
    }

    private fun onBubbleHoldReleased() {
        val r = recorder ?: return
        if (r.isRecording()) {
            val wav = r.stop()
            val wasCommand = commandRecording
            commandRecording = false
            bubbleView?.setRecording(false)
            if (wav != null) {
                if (wasCommand) processCommandAudio(wav) else processCapturedAudio(wav)
            }
        }
    }

    /// True while the current recording is a command (started by a
    /// double-tap), so whichever gesture stops it runs it as one.
    @Volatile private var commandRecording = false

    /// Double-tap: start listening for a command. Tap once to finish. A
    /// double-tap did nothing before, so this takes no existing gesture.
    private fun onBubbleDoubleTap() {
        val r = recorder ?: return
        if (r.isRecording() || !BulbulConfig.commandModeEnabled(this)) return
        if (getApiKey().isBlank()) {
            // The model that runs a command is Groq on Android for now.
            toast("Bulbul: command mode needs a Groq key (Settings, Account)")
            return
        }
        if (r.start()) {
            pendingAppPackage = BulbulAccessibilityService.targetPackage
            commandRecording = true
            bubbleView?.setRecording(true, command = true)
            restoreNormalNotification()
        } else {
            Log.w(TAG, "recorder failed to start for a command — RECORD_AUDIO probably not granted")
            showPermissionRecovery("Microphone is off")
        }
    }

    /// Off-main-thread: read the field, transcribe the instruction, run it on
    /// the selection (or at the cursor), and put the result in. The field's
    /// text is only replaced once a result has arrived; any failure leaves it
    /// alone.
    private fun processCommandAudio(wav: ByteArray) {
        val appPkg = pendingAppPackage
        bubbleView?.showProcessing()
        thread(name = "BulbulCommand", isDaemon = true) {
            val started = System.currentTimeMillis()
            val apiKey = getApiKey()
            // Read the field first: it is exactly as the user left it when they
            // tapped to finish.
            val field = TextInjector.readField()
            if (field == null) {
                toast("Bulbul: tap into a text field first")
                bubbleView?.showFailed(canRetry = false)
                return@thread
            }
            val instruction = transcribe(wav, apiKey)?.trim().orEmpty()
            if (instruction.isEmpty()) {
                toast("Bulbul: couldn't hear a command")
                bubbleView?.showFailed(canRetry = false)
                return@thread
            }
            val selected = field.selectedText
            if (selected != null && selected.length > Command.MAX_SELECTION_CHARS) {
                toast("Bulbul: that selection is too long for a command")
                bubbleView?.showFailed(canRetry = false)
                return@thread
            }
            toast("Bulbul: working on it…")
            val result = Command.run(this, apiKey, instruction, selected)
            if (result == null) {
                toast("Bulbul: the command didn't work, and your text wasn't changed")
                bubbleView?.showFailed(canRetry = false)
                return@thread
            }
            val injected = TextInjector.replaceSelection(field, result)
            if (!injected) clipboardFallback(result)
            bubbleView?.showDone()
            val durationMs = wavDurationMs(wav)
            recordHistory(instruction, result, "command", durationMs, 0, friendlyAppName(appPkg))
            Log.i(TAG, "command done in ${System.currentTimeMillis() - started} ms (selection=${selected?.length ?: 0} chars, injected=$injected)")
            Telemetry.track(this, "command_completed", org.json.JSONObject().apply {
                put("had_selection", selected != null)
                put("duration_bucket", Telemetry.durationBucket(durationMs))
            })
        }
    }

    /// Off-main-thread: ship the WAV to Groq Whisper, then inject the
    /// transcript into the focused field via the AccessibilityService.
    /// On any failure, write the WAV to disk so the user's words
    /// survive — they'll lose the convenience of auto-paste but not
    /// the audio itself.
    private fun processCapturedAudio(wav: ByteArray) {
        val appPkg = pendingAppPackage
        bubbleView?.showProcessing()
        thread(name = "BulbulTranscribe", isDaemon = true) {
            val apiKey = getApiKey()
            val transcript = transcribe(wav, apiKey)

            if (transcript != null) {
                val friendly = friendlyAppName(appPkg)
                val mode = BulbulConfig.mode(this)

                // AI cleanup — the Android port of desktop's groq::cleanup.
                // Mode-aware (raw skips the LLM); on any failure or a tripped
                // guard it falls back to the raw transcript so words are never
                // lost. Runs BEFORE the deterministic dictionary/snippet passes,
                // same order as desktop. The cleanup prompt carries the per-app
                // style + venue hints, so the old deterministic AppStyle pass is
                // gone — the LLM handles tone now, exactly like desktop.
                // Without a Groq key (an on-device-only setup) there is no
                // cleanup service, so the words are typed as spoken.
                val cleaned = if (apiKey.isBlank()) transcript.trim()
                else {
                    val result = Cleanup.clean(this, apiKey, transcript, mode, appPkg, friendly)
                    // The audio left the phone for Groq even though the user
                    // chose something else for cleanup — always say so.
                    if (result.fellBackToGroq) {
                        toast("Bulbul used Groq to clean up this dictation: your cleanup server didn't work")
                    }
                    result.text
                }

                // Apply the user's dictionary (whole-word substitutions) then
                // expand snippets — same order as desktop — before injecting.
                val (corrected, dictionaryFixes) = BulbulConfig.applyDictionary(this, cleaned)
                val expanded = BulbulConfig.applySnippets(this, corrected)
                val finalText = if (BulbulConfig.lowercaseMode(this)) expanded.lowercase() else expanded

                val injected = TextInjector.inject(finalText)
                // Total fixes = raw-vs-final word diff, same meaning as
                // desktop's count_fixes (db.rs) — folds in the Cleanup LLM's
                // edits together with dictionary substitutions. Previously
                // this stored only dictionaryFixes, so Insights' "Fixes made
                // by Bulbul" always showed 0 AI fixes even though Cleanup
                // genuinely runs on Android now (mobile.rs::get_insights_usage
                // derives ai_fixes back out as total - dictionary_fixes).
                val totalFixes = countFixes(transcript, finalText)
                Log.i(TAG, "transcript len=${finalText.length} mode=$mode fixes=$totalFixes (dictionary=$dictionaryFixes) app=$friendly injected=$injected")
                val durationMs = wavDurationMs(wav)
                // Store the pre-cleanup transcript + actual mode so Insights and
                // style-memory personalization have real raw→cleaned pairs.
                recordHistory(transcript, finalText, mode, durationMs, totalFixes, friendly)

                // Opt-in telemetry: coarse buckets only — no text, no app name.
                val words = finalText.trim().split(Regex("\\s+")).count { it.isNotEmpty() }
                Telemetry.track(this, "dictation_completed", org.json.JSONObject().apply {
                    put("mode", mode)
                    put("language", BulbulConfig.language(this@BulbulForegroundService))
                    put("duration_bucket", Telemetry.durationBucket(durationMs))
                    put("word_count_bucket", Telemetry.wordCountBucket(words))
                    put("had_fixes", totalFixes > 0)
                })
                // Couldn't type it in (focus gone, A11y unbound) — put
                // the words on the clipboard so they're one long-press
                // away instead of silently lost.
                if (!injected) clipboardFallback(finalText)
                else if (BulbulConfig.copyResultToClipboard(this)) copyQuietly(finalText)
                if (finalText.isBlank()) {
                    holdForRetry(wav)
                    bubbleView?.showFailed()
                } else {
                    bubbleView?.showDone()
                }
            } else {
                Log.w(TAG, "transcription failed; keeping the audio in memory for a retry")
                holdForRetry(wav)
                bubbleView?.showFailed()
            }
        }
    }

    /// Speech to text with the provider the user chose. On-device or your own
    /// server first when selected; if it can't produce text and a Groq key
    /// exists, that one recording goes to Groq instead (and the user is
    /// told, since the audio then leaves the phone/goes to a different
    /// place than they configured). The setting can turn that off.
    private fun transcribe(wav: ByteArray, apiKey: String): String? {
        val provider = BulbulConfig.sttProvider(this)
        if (provider == "local") {
            val local = LocalStt.transcribe(
                this,
                wav,
                BulbulConfig.localSttModel(this),
                BulbulConfig.language(this),
                BulbulConfig.localIdleUnloadMinutes(this),
            )
            if (local != null) return local
            if (apiKey.isBlank() || !BulbulConfig.cloudFallback(this)) {
                toast("Bulbul: the on-device model couldn't transcribe this")
                return null
            }
            toast("Bulbul: on-device transcription failed, so this recording went to Groq")
            return if (apiKey.isNotBlank()) GroqClient.transcribe(apiKey, wav, BulbulConfig.language(this)) else null
        }
        if (provider == "openai_compatible") {
            val (text, error) = EndpointStt.transcribe(
                BulbulConfig.sttEndpointUrl(this),
                BulbulConfig.sttEndpointModel(this),
                BulbulConfig.sttEndpointKey(this),
                wav,
                BulbulConfig.language(this),
            )
            if (text != null) return text
            Log.w(TAG, "transcription server failed: $error")
            if (apiKey.isBlank() || !BulbulConfig.cloudFallback(this)) {
                toast("Bulbul: your transcription server didn't work" + (error?.let { " ($it)" } ?: ""))
                return null
            }
            toast("Bulbul: your transcription server didn't work, so this recording went to Groq")
            return GroqClient.transcribe(apiKey, wav, BulbulConfig.language(this))
        }
        return if (apiKey.isNotBlank()) GroqClient.transcribe(apiKey, wav, BulbulConfig.language(this)) else null
    }

    private fun toast(message: String) {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show()
        }
    }

    /// Resolves a package name to its user-visible app label ("com.whatsapp"
    /// → "WhatsApp") via PackageManager. Falls back to the raw package if the
    /// label can't be read, or null if we never captured a package.
    private fun friendlyAppName(pkg: String?): String? {
        if (pkg.isNullOrBlank()) return null
        return try {
            val pm = packageManager
            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
        } catch (t: Throwable) {
            pkg
        }
    }

    /// Appends one dictation to filesDir/history.jsonl. The Rust side
    /// (mobile.rs get_recent_dictations / get_home_stats) reads the same
    /// file — file-as-IPC, same trick as config.json.
    /// Word-level symmetric-difference fix count — mirrors db.rs::count_fixes
    /// on desktop, so Insights' "total fixes" means the same thing on both
    /// platforms: everything that changed between the raw transcript and the
    /// final injected text (Cleanup LLM edits, dictionary substitutions, and
    /// snippet expansions together), not just dictionary hits.
    private fun countFixes(raw: String, cleaned: String): Int {
        fun normalize(s: String): Set<String> =
            s.split(Regex("\\s+"))
                .map { it.trim { c -> !c.isLetterOrDigit() }.lowercase() }
                .filter { it.isNotEmpty() }
                .toSet()
        val rawSet = normalize(raw)
        val cleanSet = normalize(cleaned)
        return (rawSet - cleanSet).size + (cleanSet - rawSet).size
    }

    private fun recordHistory(
        rawText: String,
        cleanedText: String,
        mode: String,
        durationMs: Long,
        fixCount: Int,
        app: String?,
    ) {
        try {
            val words = cleanedText.trim().split(Regex("\\s+")).count { it.isNotEmpty() }
            val now = java.util.Calendar.getInstance()
            val line = org.json.JSONObject().apply {
                put("ts", System.currentTimeMillis() / 1000)
                // Pre-cleanup transcript, kept so style-memory personalization
                // has real raw→cleaned pairs (mirrors desktop's dictations table).
                put("raw_text", rawText)
                put("cleaned_text", cleanedText)
                put("word_count", words)
                put("mode", mode)
                put("duration_ms", durationMs)
                put("fix_count", fixCount)
                // Which app the dictation landed in — powers the dashboard's
                // per-row app badge (Rust get_recent_dictations reads this key).
                if (!app.isNullOrBlank()) put("foreground_app", app)
                // Local day-of-week (0=Sunday..6=Saturday, matching SQLite's
                // %w on desktop) and hour-of-day (0-23) at record time, in the
                // device's own timezone — used by Rust's voice_stats_value for
                // "your peak dictation time". Computed here because the JVM's
                // tz database is reliable; Rust has no timezone crate on
                // mobile, so it falls back to a UTC-derived bucket only for
                // rows written before this field existed.
                put("dow", now.get(java.util.Calendar.DAY_OF_WEEK) - 1)
                put("hour", now.get(java.util.Calendar.HOUR_OF_DAY))
            }
            // Same dir the Rust side reads (app_data_dir) — resolved, not
            // assumed, for the same reason as getApiKey.
            File(tauriDataDir(), HISTORY_FILE).appendText(line.toString() + "\n")
        } catch (t: Throwable) {
            Log.w(TAG, "history write failed", t)
        }
    }

    /// Clip length from the WAV header's byte-rate field (offset 28,
    /// little-endian) — avoids hardcoding the recorder's format here.
    private fun wavDurationMs(wav: ByteArray): Long {
        if (wav.size < 44) return 0
        val byteRate = java.nio.ByteBuffer.wrap(wav, 28, 4)
            .order(java.nio.ByteOrder.LITTLE_ENDIAN).int
        return if (byteRate > 0) (wav.size - 44) * 1000L / byteRate else 0
    }

    /// The "also on the clipboard" copy: the text already landed in the field,
    /// so this is a quiet safety net — one short toast, no instructions. Marked
    /// sensitive so Android 13+ doesn't flash the text in its clipboard preview.
    private fun copyQuietly(text: String) {
        try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE)
                as android.content.ClipboardManager
            val clip = android.content.ClipData.newPlainText("Bulbul", text)
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                clip.description.extras = android.os.PersistableBundle().apply {
                    putBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE, true)
                }
            }
            cm.setPrimaryClip(clip)
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                android.widget.Toast.makeText(this, "Copied", android.widget.Toast.LENGTH_SHORT).show()
            }
        } catch (t: Throwable) {
            Log.w(TAG, "copy to clipboard failed", t)
        }
    }

    private fun clipboardFallback(text: String) {
        try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE)
                as android.content.ClipboardManager
            cm.setPrimaryClip(android.content.ClipData.newPlainText("Bulbul", text))
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                android.widget.Toast.makeText(
                    this,
                    "Bulbul: transcript copied — long-press the field to paste",
                    android.widget.Toast.LENGTH_LONG,
                ).show()
            }
        } catch (t: Throwable) {
            Log.w(TAG, "clipboard fallback failed", t)
        }
    }

    /// Persists the bubble's last on-screen position so it doesn't
    /// jump back to the right edge after a system kill or reboot.
    /// SharedPreferences (not config.json) because this is a UI
    /// concern of the foreground service — the user never sees it,
    /// it doesn't belong in the shared Config schema.
    private fun saveBubblePosition(x: Int, y: Int) {
        getSharedPreferences(BUBBLE_PREFS, Context.MODE_PRIVATE).edit().apply {
            putInt(BUBBLE_X, x)
            putInt(BUBBLE_Y, y)
            apply()
        }
    }

    private fun loadBubblePosition(): Pair<Int, Int>? {
        val prefs = getSharedPreferences(BUBBLE_PREFS, Context.MODE_PRIVATE)
        if (!prefs.contains(BUBBLE_X)) return null
        val x = prefs.getInt(BUBBLE_X, 0)
        val y = prefs.getInt(BUBBLE_Y, 0)
        // MUST match the size showBubble() actually renders with
        // (BulbulConfig.overlaySize, user-adjustable 40-120dp), not the
        // unrelated BUBBLE_SIZE_DP=56 constant. That mismatch used to
        // treat a perfectly valid edge-flush position — the default
        // 52dp bubble is smaller than the 56dp assumed here — as
        // off-screen, silently discarding it on every service restart
        // (routine under Android's battery-management kills, given
        // START_STICKY) and snapping back to the default corner. This
        // is what made a user-dragged position look like it kept
        // "changing on its own".
        val sizePx = BulbulConfig.overlaySize(this).dp(this)
        val screenW = resources.displayMetrics.widthPixels
        val screenH = resources.displayMetrics.heightPixels
        // If the saved position would put the bubble entirely or
        // mostly off-screen (rotation change, switch to a smaller
        // display, stale data from a different default), drop it and
        // fall back to the default — better to surprise the user with
        // a relocated bubble than a missing one.
        if (x < 0 || y < 0 || x + sizePx > screenW || y + sizePx > screenH) {
            Log.w(
                TAG,
                "saved bubble position ($x, $y) is off-screen on " +
                    "${screenW}x${screenH} — discarding"
            )
            prefs.edit().remove(BUBBLE_X).remove(BUBBLE_Y).apply()
            return null
        }
        return x to y
    }

    /// Reads the Groq API key from the same config.json the Rust
    /// save_config command writes to. Both sides agree the file lives
    /// under filesDir / app_data_dir — they're the same Android path —
    /// so the React Settings UI writing through Tauri immediately
    /// becomes visible to this service without a JNI bridge.
    private fun getApiKey(): String {
        return try {
            val file = File(tauriDataDir(), CONFIG_FILE)
            if (!file.exists()) {
                Log.w(TAG, "config.json not found at ${file.absolutePath}")
                return ""
            }
            val json = org.json.JSONObject(file.readText())
            json.optString("groq_api_key", "")
        } catch (t: Throwable) {
            Log.w(TAG, "reading config.json failed", t)
            ""
        }
    }

    /// Tauri's app_data_dir on Android is NOT guaranteed to be filesDir —
    /// on this device the Rust side writes config.json somewhere else
    /// under dataDir. Rather than hardcode an assumption that already
    /// bit us once, find where config.json actually lives and use that
    /// directory for everything we share with the Rust side.
    private fun tauriDataDir(): File {
        cachedDataDir?.let { return it }
        val candidates = listOf(filesDir, dataDir, File(dataDir, "files"))
        for (c in candidates) {
            if (File(c, CONFIG_FILE).exists()) {
                Log.i(TAG, "tauri data dir resolved: ${c.absolutePath}")
                cachedDataDir = c
                return c
            }
        }
        // Shallow walk as a last resort (covers future Tauri layouts).
        dataDir.walkTopDown().maxDepth(3)
            .firstOrNull { it.name == CONFIG_FILE }
            ?.parentFile?.let {
                Log.i(TAG, "tauri data dir found by walk: ${it.absolutePath}")
                cachedDataDir = it
                return it
            }
        Log.w(TAG, "config.json not found anywhere under ${dataDir.absolutePath}")
        return filesDir
    }

    private var cachedDataDir: File? = null

    /// The last recording that failed to transcribe, held in memory only so a
    /// tap on the red bubble can send it again. Never written to disk: it is
    /// dropped when the bubble returns to idle, when a new recording starts,
    /// after a retry, or when the service dies.
    @Volatile private var retryWav: ByteArray? = null

    private fun holdForRetry(wav: ByteArray) {
        retryWav = wav
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            if (retryWav === wav) retryWav = null
        }, RETRY_WINDOW_MS)
    }

    /// Earlier versions saved failed recordings to filesDir/recordings/ and
    /// never removed them. Bulbul keeps no audio on the phone, so clear any
    /// left over.
    private fun purgeSavedRecordings() {
        try {
            File(filesDir, "recordings").deleteRecursively()
        } catch (t: Throwable) {
            Log.w(TAG, "clearing old recordings failed", t)
        }
    }

    private fun startInForeground() {
        val notification = buildNotification(NORMAL_TEXT, recovery = false)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // FOREGROUND_SERVICE_TYPE_MICROPHONE is required from
            // Android 14 onward for any fg service that uses the mic;
            // we declare it now so the audio path works the moment
            // RECORD_AUDIO is granted in Phase 6.
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    /// Builds the fg-service notification in one of two states:
    ///  - normal: "Tap the bubble to dictate"; tapping opens the app.
    ///  - recovery: shown when a permission Bulbul needs was revoked
    ///    mid-use (mic can't record, or the overlay can't be drawn).
    ///    Tapping jumps straight to SetupActivity to re-grant. Without
    ///    this the failures are logcat-only and the app looks dead.
    private fun buildNotification(text: String, recovery: Boolean): Notification {
        val target = if (recovery) SetupActivity::class.java else MainActivity::class.java
        val intent = Intent(this, target).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val contentIntent = PendingIntent.getActivity(this, if (recovery) 1 else 0, intent, piFlags)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(if (recovery) "Bulbul is paused" else "Bulbul")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setContentIntent(contentIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    /// Flip the notification to the tappable permission-recovery CTA. Called
    /// from the silent-failure sites (recorder can't start, overlay addView
    /// throws) so a revoked permission has a one-tap path back to setup
    /// instead of the bubble just quietly not working.
    private fun showPermissionRecovery(reason: String) {
        inRecovery = true
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification("$reason — tap to fix.", recovery = true))
    }

    /// Restore the normal notification once the previously failing action
    /// succeeds again (permission re-granted). No-op unless we were in
    /// recovery, so the happy path doesn't repaint on every bubble tap.
    private fun restoreNormalNotification() {
        if (!inRecovery) return
        inRecovery = false
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification(NORMAL_TEXT, recovery = false))
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Bulbul bubble",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Persistent notification for the floating bubble"
            setShowBadge(false)
        }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(channel)
    }

    /// Background refresh of the remote cleanup-model chain (see
    /// BulbulConfig.fetchAndCacheModelChain) — lets a future Groq model
    /// rotation be fixed by editing bulbultypes.xyz/models.json and
    /// redeploying the site, not shipping an app release. Runs once
    /// shortly after the service starts, then repeats on a slow cadence
    /// for any long-lived session; most of the time a fresh fetch happens
    /// anyway on the next service restart, which Android does routinely
    /// for a foreground service like this one (see the START_STICKY note
    /// on onStartCommand).
    private fun spawnModelConfigRefresh() {
        thread {
            Thread.sleep(10_000)
            while (true) {
                BulbulConfig.fetchAndCacheModelChain(this)
                Thread.sleep(6 * 60 * 60 * 1000L)
            }
        }
    }

    private fun showBubble() {
        if (bubbleView != null) {
            Log.d(TAG, "showBubble called but bubbleView already exists — skipping")
            return
        }
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm

        val view = BubbleView(this, BubbleCallbacks(
            onTap = ::onBubbleTap,
            onLongPressDown = ::onBubbleLongPress,
            onLongPressUp = ::onBubbleHoldReleased,
            onDoubleTap = ::onBubbleDoubleTap,
            onDragStart = ::showSnoozeTarget,
            onDragMove = ::onBubbleDragMove,
            onDragEnd = ::onBubbleDragEnd,
        ))
        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        // Size + opacity come from Settings → Overlay (config.json), read
        // each time the bubble is drawn so a change applies the next time it
        // appears. View alpha makes the whole bubble see-through.
        val sizePx = BulbulConfig.overlaySize(this).dp(this)
        view.alpha = BulbulConfig.overlayOpacity(this)
        val params = WindowManager.LayoutParams(
            sizePx,
            sizePx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            // Anchored near the top-left of the screen for first-run
            // discoverability — the previous "right edge, mid-height"
            // default was sometimes landing under the IME or off-
            // screen on certain devices and people couldn't find the
            // bubble at all. Saved drag positions still win after the
            // first move.
            val saved = loadBubblePosition()
            val screenW = resources.displayMetrics.widthPixels
            val screenH = resources.displayMetrics.heightPixels
            // Even after loadBubblePosition's validation, clamp once
            // more here so a future rotation or screen-size change
            // can't put us off-screen between load and addView.
            // Leaves a one-bubble-width margin so the user always sees
            // the full circle.
            x = (saved?.first ?: dp(40)).coerceIn(0, screenW - sizePx)
            y = (saved?.second ?: dp(120)).coerceIn(0, screenH - sizePx)
        }

        Log.i(
            TAG,
            "showBubble: addView size=${sizePx}px pos=(${params.x}, ${params.y}) " +
                "screen=${resources.displayMetrics.widthPixels}x${resources.displayMetrics.heightPixels} " +
                "overlayType=$overlayType"
        )
        try {
            view.bind(params, wm)
            wm.addView(view, params)
            bubbleView = view
            bubbleParams = params
            Log.i(TAG, "showBubble: addView succeeded")
            restoreNormalNotification()
        } catch (t: Throwable) {
            // BadTokenException — overlay permission was revoked mid-session.
            // Surface it to the USER via the tappable recovery notification
            // (not just logcat) so the missing bubble has an explanation and
            // a one-tap path back to setup.
            Log.e(TAG, "showBubble: addView FAILED", t)
            showPermissionRecovery("Screen overlay is off")
        }
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    private fun hideBubble() {
        hideSnoozeTarget()
        val v = bubbleView ?: return
        try {
            windowManager?.removeView(v)
        } catch (t: Throwable) {
            // View may already be gone if the system reaped the
            // window — swallow to avoid crashing during shutdown.
            Log.w(TAG, "removeView failed", t)
        }
        bubbleView = null
        bubbleParams = null
        windowManager = null
    }

    // ---- Snooze: drag the bubble onto the bottom target to mute it ----

    /// Reveals the snooze drop-target at the bottom-center of the screen
    /// when a drag begins. It's a display-only overlay (not touchable) —
    /// the hit-test lives in the bubble's drag-end, so the keyboard beneath
    /// stays fully usable and the target can safely render above it.
    private fun showSnoozeTarget() {
        if (snoozeTargetView != null) return
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val size = dp(SNOOZE_TARGET_DP)
        val screenW = resources.displayMetrics.widthPixels
        val screenH = resources.displayMetrics.heightPixels
        snoozeCenterX = screenW / 2
        snoozeCenterY = screenH - dp(96) - size / 2
        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val params = WindowManager.LayoutParams(
            size, size, overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = snoozeCenterX - size / 2
            y = snoozeCenterY - size / 2
        }
        try {
            val view = SnoozeTargetView(this)
            wm.addView(view, params)
            snoozeTargetView = view
        } catch (t: Throwable) {
            Log.w(TAG, "snooze target addView failed", t)
        }
    }

    private fun onBubbleDragMove(x: Int, y: Int) {
        snoozeTargetView?.setActive(isOverSnooze(x, y))
    }

    private fun onBubbleDragEnd(x: Int, y: Int) {
        val over = isOverSnooze(x, y)
        hideSnoozeTarget()
        if (over) snoozeNow() else saveBubblePosition(x, y)
    }

    /// True when the dragged bubble's center is within the snooze target.
    private fun isOverSnooze(bubbleX: Int, bubbleY: Int): Boolean {
        if (snoozeTargetView == null) return false
        val bs = bubbleParams?.width ?: dp(BUBBLE_SIZE_DP)
        val bcx = bubbleX + bs / 2
        val bcy = bubbleY + bs / 2
        val dx = (bcx - snoozeCenterX).toDouble()
        val dy = (bcy - snoozeCenterY).toDouble()
        val dist = kotlin.math.sqrt(dx * dx + dy * dy)
        return dist < dp(SNOOZE_TARGET_DP) / 2.0 + bs / 2.0 + dp(12)
    }

    private fun hideSnoozeTarget() {
        val v = snoozeTargetView ?: return
        try {
            (getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeView(v)
        } catch (t: Throwable) {
            Log.w(TAG, "snooze target removeView failed", t)
        }
        snoozeTargetView = null
    }

    /// Snooze for the configured duration: persist the deadline, tell the
    /// a11y service to forget it was showing the bubble, and stop — the
    /// bubble stays gone until the deadline passes (shouldShowBubble checks
    /// isSnoozed on the next IME event).
    private fun snoozeNow() {
        val minutes = BulbulConfig.snoozeMinutes(this)
        val untilSecs = System.currentTimeMillis() / 1000 + minutes * 60L
        BulbulConfig.setSnoozedUntil(this, untilSecs)
        android.widget.Toast.makeText(
            this, "Bulbul snoozed for ${snoozeLabel(minutes)}", android.widget.Toast.LENGTH_SHORT,
        ).show()
        BulbulAccessibilityService.notifySnoozed()
        stopSelf()
    }

    private fun snoozeLabel(min: Int): String = when {
        min < 60 -> "${min}m"
        min % 60 == 0 -> "${min / 60}h"
        else -> "${min / 60}h ${min % 60}m"
    }

    companion object {
        private const val TAG = "BulbulFG"
        private const val CHANNEL_ID = "bulbul.bubble"
        private const val NOTIFICATION_ID = 1001
        private const val NORMAL_TEXT = "Tap the bubble to dictate"
        // How long a failed recording stays retryable. Matches how long the
        // bubble shows its red failed border.
        private const val RETRY_WINDOW_MS = 10_000L
        private const val BUBBLE_SIZE_DP = 56
        private const val SNOOZE_TARGET_DP = 68
        // Mirrors MOBILE_CONFIG_FILE on the Rust side — same file,
        // both processes read/write JSON shaped like `Config`.
        private const val CONFIG_FILE = "config.json"
        // Dictation history, one JSON object per line. Read by
        // mobile.rs for the dashboard's Recent activity + stats.
        private const val HISTORY_FILE = "history.jsonl"
        // Bubble position cache — separate from config.json because
        // it's a transient UI concern, not a setting the user
        // configures through the React Settings page.
        private const val BUBBLE_PREFS = "bulbul_bubble"
        private const val BUBBLE_X = "x"
        private const val BUBBLE_Y = "y"

        /// Start the foreground service if it isn't already running.
        /// Safe to call repeatedly.
        fun start(context: Context) {
            val intent = Intent(context, BulbulForegroundService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, BulbulForegroundService::class.java))
        }
    }
}

/// Callbacks the bubble fires into the foreground service. Kept as a
/// data class with named lambdas so the wiring at the call site reads
/// declaratively (`onTap = ...`) and so the service can pass method
/// references in directly.
private data class BubbleCallbacks(
    val onTap: () -> Unit,
    val onLongPressDown: () -> Unit,
    val onLongPressUp: () -> Unit,
    val onDoubleTap: () -> Unit,
    val onDragStart: () -> Unit,
    val onDragMove: (x: Int, y: Int) -> Unit,
    val onDragEnd: (x: Int, y: Int) -> Unit,
)

/// The floating bubble itself. Draws a filled circle in onDraw and
/// owns the touch logic: tap → toggle, long-press → start hold-mode
/// (fires onLongPressDown, then onLongPressUp on release), drag →
/// reposition. The "recording" visual state swaps the fill to red so
/// the user has unambiguous feedback while audio is being captured.
private class BubbleView(context: Context, private val cb: BubbleCallbacks) : View(context) {
    /// The bubble IS the app icon: a black rounded-square tile with the
    /// gold Bulbul bird centered on it — identical to the launcher icon.
    /// The whole view's alpha (set from the user's overlay-opacity
    /// setting in showBubble) is what makes it see-through; nothing here
    /// dims the icon itself.
    private val tilePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.BLACK
        style = Paint.Style.FILL
        // Soft drop shadow so the tile reads as floating above any
        // background. Needs a software layer to render on all APIs.
        setShadowLayer(10f, 0f, 4f, Color.argb(90, 0, 0, 0))
    }
    /// The Bulbul bird, keyed to a transparent PNG (drawable-nodpi/
    /// bulbul_bird.png) — same art the launcher foreground uses.
    private val birdBitmap: Bitmap? = try {
        BitmapFactory.decodeResource(context.resources, R.drawable.bulbul_bird)
    } catch (t: Throwable) {
        Log.w(TAG, "bird bitmap decode failed", t)
        null
    }
    private val birdPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val birdDst = android.graphics.RectF()
    private val tileRect = android.graphics.RectF()
    /// Animated border drawn while recording — alpha/inset driven by a
    /// repeating animator so "live mic" is unmissable at a glance.
    private val pulsePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = COLOR_RECORDING
        style = Paint.Style.STROKE
        strokeWidth = 6f
    }
    private var recording = false
    private var pulse = 0f
    private var pulser: android.animation.ValueAnimator? = null

    /// What the border shows once recording has stopped: an amber segment
    /// running round the edge while the words are being worked out, a green
    /// blink when they land, a solid red border when it failed. The icon
    /// itself never changes, so the bubble stays glanceable.
    private enum class After { NONE, PROCESSING, DONE, FAILED }
    private var after = After.NONE
    private var failedCanRetry = true
    private var sweep = 0f
    private var flash = 0f
    private var afterAnimator: android.animation.ValueAnimator? = null
    private val statePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 6f
        strokeCap = Paint.Cap.ROUND
    }
    private val arcPath = android.graphics.Path()
    private val arcMeasure = android.graphics.PathMeasure()
    private val arcSegment = android.graphics.Path()
    private val arrowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        strokeCap = Paint.Cap.ROUND
    }
    private val arrowRect = android.graphics.RectF()
    private val arrowPath = android.graphics.Path()
    private val clearAfter = Runnable { setAfterNow(After.NONE) }

    init {
        setLayerType(LAYER_TYPE_SOFTWARE, null)
        // Reachable by TalkBack, Switch Access and Voice Access. They press the
        // bubble through performClick, never through onTouchEvent.
        isClickable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        updateLabel()
    }

    /// The spoken label. Deliberately not a live announcement: speech from the
    /// phone while the mic is open would end up in the dictation.
    private fun updateLabel() {
        contentDescription = context.getString(
            when {
                recording -> R.string.bubble_stop
                after == After.PROCESSING -> R.string.bubble_working
                after == After.FAILED && failedCanRetry -> R.string.bubble_retry
                else -> R.string.bubble_start
            }
        )
    }

    override fun performClick(): Boolean {
        super.performClick()
        cb.onTap()
        return true
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.className = "android.widget.Button"
        // Double-tap already means "press" in TalkBack, so Command mode is
        // offered as a named action instead.
        if (!recording) {
            info.addAction(
                AccessibilityNodeInfo.AccessibilityAction(
                    R.id.action_bubble_command,
                    context.getString(R.string.bubble_command),
                )
            )
        }
    }

    override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
        if (action == R.id.action_bubble_command) {
            if (!recording) cb.onDoubleTap()
            return true
        }
        return super.performAccessibilityAction(action, arguments)
    }

    private var params: WindowManager.LayoutParams? = null
    private var wm: WindowManager? = null

    private var dragInitialX = 0
    private var dragInitialY = 0
    private var dragInitialTouchX = 0f
    private var dragInitialTouchY = 0f
    private var dragging = false

    /// True between the long-press detector firing and ACTION_UP.
    /// Used to suppress the singleTapConfirmed callback for the same
    /// gesture and to know to fire onLongPressUp on release.
    private var inLongPress = false

    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
            // GestureDetector calls this even if a long-press already
            // fired; gate it so hold gestures don't also toggle.
            if (!inLongPress) cb.onTap()
            return true
        }

        override fun onLongPress(e: MotionEvent) {
            inLongPress = true
            cb.onLongPressDown()
        }

        override fun onDoubleTap(e: MotionEvent): Boolean {
            if (!inLongPress && !dragging) cb.onDoubleTap()
            return true
        }
    })

    fun bind(p: WindowManager.LayoutParams, w: WindowManager) {
        params = p
        wm = w
    }

    /// Flip the fill colour so the user can see when capture is active.
    /// Posted to the view's handler so it's safe to call from any
    /// thread (the recorder lives off the main thread).
    fun setRecording(active: Boolean, command: Boolean = false) {
        post {
            if (active) setAfterNow(After.NONE)
            recording = active
            updateLabel()
            // A different colour while listening for a command, so it's clear
            // that this isn't a dictation.
            pulsePaint.color = if (command) COLOR_COMMAND else COLOR_RECORDING
            pulser?.cancel(); pulser = null
            if (active) {
                pulser = android.animation.ValueAnimator.ofFloat(0f, 1f).apply {
                    duration = 1100
                    repeatCount = android.animation.ValueAnimator.INFINITE
                    addUpdateListener { pulse = it.animatedValue as Float; invalidate() }
                    start()
                }
            }
            invalidate()
        }
    }

    /// Border states after recording. Safe from any thread.
    fun showProcessing() { post { setAfterNow(After.PROCESSING) } }
    fun showDone() { post { setAfterNow(After.DONE) } }
    /// canRetry = false (command mode) keeps the red border but leaves the icon
    /// and no arrow, because there is nothing a tap could re-send.
    fun showFailed(canRetry: Boolean = true) { post { failedCanRetry = canRetry; setAfterNow(After.FAILED) } }

    /// Must run on the main thread.
    private fun setAfterNow(state: After) {
        removeCallbacks(clearAfter)
        afterAnimator?.cancel(); afterAnimator = null
        after = state
        updateLabel()
        when (state) {
            After.PROCESSING -> {
                afterAnimator = android.animation.ValueAnimator.ofFloat(0f, 1f).apply {
                    duration = 1300
                    repeatCount = android.animation.ValueAnimator.INFINITE
                    interpolator = android.view.animation.LinearInterpolator()
                    addUpdateListener { sweep = it.animatedValue as Float; invalidate() }
                    start()
                }
                // Never leave an amber ring running forever if a result
                // never arrives.
                postDelayed(clearAfter, 60_000)
            }
            After.DONE -> {
                afterAnimator = android.animation.ValueAnimator.ofFloat(1f, 0f).apply {
                    duration = 700
                    addUpdateListener { flash = it.animatedValue as Float; invalidate() }
                    start()
                }
                postDelayed(clearAfter, 700)
            }
            After.FAILED -> postDelayed(clearAfter, 10_000)
            After.NONE -> {}
        }
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val pad = 8f // room for the drop shadow + recording border
        tileRect.set(pad, pad, width - pad, height - pad)
        val radius = tileRect.width() * TILE_CORNER_FRACTION

        // Black rounded-square tile — the app-icon ground.
        canvas.drawRoundRect(tileRect, radius, radius, tilePaint)

        // The gold bird, centered and scaled to the same proportion the
        // launcher foreground uses, so the bubble is literally the app
        // icon.
        val bmp = birdBitmap
        if (bmp != null && bmp.width > 0 && bmp.height > 0 && !(after == After.FAILED && failedCanRetry)) {
            val maxSide = tileRect.width() * BIRD_TILE_FRACTION
            val scale = maxSide / maxOf(bmp.width, bmp.height)
            val hw = bmp.width * scale / 2f
            val hh = bmp.height * scale / 2f
            val cx = tileRect.centerX()
            val cy = tileRect.centerY()
            birdDst.set(cx - hw, cy - hh, cx + hw, cy + hh)
            canvas.drawBitmap(bmp, null, birdDst, birdPaint)
        }

        // Recording: a pulsing red border hugging the tile — keeps the
        // icon itself black while making "live mic" unmissable.
        if (recording) {
            pulsePaint.alpha = (120 + (1f - pulse) * 135).toInt().coerceIn(0, 255)
            val grow = pulse * 3f
            val rr = android.graphics.RectF(
                tileRect.left - grow, tileRect.top - grow,
                tileRect.right + grow, tileRect.bottom + grow,
            )
            canvas.drawRoundRect(rr, radius + grow, radius + grow, pulsePaint)
        }

        when (after) {
            After.PROCESSING -> {
                // An amber segment (about a quarter of the edge) runs round
                // the tile, over a faint full ring so the path reads.
                arcPath.rewind()
                arcPath.addRoundRect(tileRect, radius, radius, android.graphics.Path.Direction.CW)
                arcMeasure.setPath(arcPath, true)
                val len = arcMeasure.length
                statePaint.color = COLOR_PROCESSING
                statePaint.alpha = 50
                canvas.drawPath(arcPath, statePaint)
                statePaint.alpha = 255
                val start = sweep * len
                val seg = len * 0.25f
                arcSegment.rewind()
                if (start + seg <= len) {
                    arcMeasure.getSegment(start, start + seg, arcSegment, true)
                } else {
                    arcMeasure.getSegment(start, len, arcSegment, true)
                    arcMeasure.getSegment(0f, start + seg - len, arcSegment, true)
                }
                canvas.drawPath(arcSegment, statePaint)
            }
            After.DONE -> {
                statePaint.color = COLOR_DONE
                statePaint.alpha = (flash * 255).toInt().coerceIn(0, 255)
                canvas.drawRoundRect(tileRect, radius, radius, statePaint)
            }
            After.FAILED -> {
                statePaint.color = COLOR_RECORDING
                statePaint.alpha = 255
                canvas.drawRoundRect(tileRect, radius, radius, statePaint)
                if (failedCanRetry) drawRetryArrow(canvas)
            }
            After.NONE -> {}
        }
    }

    /// A circular retry arrow in place of the bird: a 280-degree arc with an
    /// arrowhead at its open end. Tapping the bubble in this state re-sends
    /// the recording.
    private fun drawRetryArrow(canvas: Canvas) {
        val cx = tileRect.centerX()
        val cy = tileRect.centerY()
        val r = tileRect.width() * 0.22f
        arrowPaint.strokeWidth = tileRect.width() * 0.075f
        arrowPaint.style = Paint.Style.STROKE
        arrowRect.set(cx - r, cy - r, cx + r, cy + r)
        // Arc starts at the top right and sweeps clockwise, leaving a gap.
        val startAngle = -60f
        val sweepAngle = 280f
        canvas.drawArc(arrowRect, startAngle, sweepAngle, false, arrowPaint)
        // Arrowhead at the end of the sweep, pointing along the direction of travel.
        val endRad = Math.toRadians((startAngle + sweepAngle).toDouble())
        val ex = cx + r * Math.cos(endRad).toFloat()
        val ey = cy + r * Math.sin(endRad).toFloat()
        // Tangent direction for a clockwise sweep at this angle.
        val tx = -Math.sin(endRad).toFloat()
        val ty = Math.cos(endRad).toFloat()
        val nx = -ty
        val ny = tx
        val head = r * 0.7f
        arrowPath.rewind()
        arrowPath.moveTo(ex + tx * head, ey + ty * head)
        arrowPath.lineTo(ex + nx * head * 0.75f, ey + ny * head * 0.75f)
        arrowPath.lineTo(ex - nx * head * 0.75f, ey - ny * head * 0.75f)
        arrowPath.close()
        arrowPaint.style = Paint.Style.FILL
        canvas.drawPath(arrowPath, arrowPaint)
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(clearAfter)
        afterAnimator?.cancel()
        super.onDetachedFromWindow()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        // Drag handling is manual because GestureDetector's onScroll
        // doesn't move WindowManager params. Tap + long-press still
        // route through GestureDetector.
        val p = params ?: return super.onTouchEvent(event)
        val w = wm ?: return super.onTouchEvent(event)

        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragInitialX = p.x
                dragInitialY = p.y
                dragInitialTouchX = event.rawX
                dragInitialTouchY = event.rawY
                dragging = false
                inLongPress = false
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = event.rawX - dragInitialTouchX
                val dy = event.rawY - dragInitialTouchY
                if (!dragging && (kotlin.math.abs(dx) > TOUCH_SLOP_PX || kotlin.math.abs(dy) > TOUCH_SLOP_PX)) {
                    dragging = true
                    cb.onDragStart() // reveal the snooze drop-target
                }
                if (dragging) {
                    p.x = dragInitialX + dx.toInt()
                    p.y = dragInitialY + dy.toInt()
                    try {
                        w.updateViewLayout(this, p)
                    } catch (t: Throwable) {
                        Log.w(TAG, "updateViewLayout failed", t)
                    }
                    cb.onDragMove(p.x, p.y)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (inLongPress) {
                    cb.onLongPressUp()
                    inLongPress = false
                }
                if (dragging) {
                    Log.d(TAG, "drag end at (${p.x}, ${p.y})")
                    cb.onDragEnd(p.x, p.y)
                    dragging = false
                }
            }
        }
        // Always feed the event into GestureDetector — it figures out
        // whether the gesture qualifies as a tap or long-press based
        // on the actual movement / timing.
        gestures.onTouchEvent(event)
        return true
    }

    companion object {
        private const val TAG = "BulbulBubble"
        private const val TOUCH_SLOP_PX = 12
        // Corner radius of the black tile as a fraction of its width —
        // tuned to read like the launcher icon's rounded square.
        private const val TILE_CORNER_FRACTION = 0.26f
        // Bird size as a fraction of the tile — matches the launcher
        // foreground's padding so the bubble is the same icon.
        private const val BIRD_TILE_FRACTION = 0.56f
        // Cherry red for the recording border, so a glance tells you
        // whether audio is live.
        private val COLOR_RECORDING = Color.parseColor("#EF4444")
        // Teal (the app's accent) while a command is being spoken.
        private val COLOR_COMMAND = Color.parseColor("#2DD4BF")
        // Amber while the words are being worked out, green when they land.
        private val COLOR_PROCESSING = Color.parseColor("#F5A524")
        private val COLOR_DONE = Color.parseColor("#22C55E")
    }
}

/// The snooze drop-target: a soft circle with a crescent-moon glyph that
/// sits at the bottom of the screen while the bubble is dragged. Idle it's
/// a muted dark disc with a teal moon; when the bubble hovers over it, it
/// grows and flips to a teal disc with a dark moon, so the drop is obvious.
private class SnoozeTargetView(context: Context) : View(context) {
    private var active = false
    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
        setShadowLayer(12f, 0f, 4f, Color.argb(120, 0, 0, 0))
    }
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
    }
    private val moonPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }

    init {
        setLayerType(LAYER_TYPE_SOFTWARE, null)
    }

    fun setActive(a: Boolean) {
        if (a == active) return
        active = a
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = (width / 2f - 10f) * (if (active) 1f else 0.86f)

        bgPaint.color = if (active) COLOR_ACTIVE else COLOR_IDLE
        canvas.drawCircle(cx, cy, r, bgPaint)
        ringPaint.color = if (active) Color.WHITE else COLOR_ACTIVE
        ringPaint.strokeWidth = if (active) 4f else 3f
        canvas.drawCircle(cx, cy, r, ringPaint)

        // Crescent moon = "snooze". Carve a circle out of a circle.
        moonPaint.color = if (active) COLOR_ON_ACTIVE else COLOR_ACTIVE
        val mr = r * 0.42f
        val moon = android.graphics.Path().apply {
            addCircle(cx, cy, mr, android.graphics.Path.Direction.CW)
        }
        val cut = android.graphics.Path().apply {
            addCircle(cx + mr * 0.55f, cy - mr * 0.35f, mr * 0.95f, android.graphics.Path.Direction.CW)
        }
        moon.op(cut, android.graphics.Path.Op.DIFFERENCE)
        canvas.drawPath(moon, moonPaint)
    }

    companion object {
        private val COLOR_IDLE = Color.parseColor("#22262B")
        private val COLOR_ACTIVE = Color.parseColor("#5EC8C0")
        private val COLOR_ON_ACTIVE = Color.parseColor("#0A1716")
    }
}

private fun Int.dp(context: Context): Int =
    (this * context.resources.displayMetrics.density).toInt()
