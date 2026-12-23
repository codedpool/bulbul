// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

// One-screen-at-a-time setup walker.
//
// Shows a one-time hero screen ("Bulbul is faster than typing") before
// asking for anything, then walks three Android grants one per screen,
// easiest first:
//   1. RECORD_AUDIO    — runtime permission, standard system dialog
//   2. SYSTEM_ALERT_WINDOW (overlay) — special permission, must be
//      granted from a Settings screen we open via Intent
//   3. Accessibility   — the user toggles Bulbul on inside
//      Settings → Accessibility; there's no programmatic grant
//
// MainActivity launches this activity if the hero hasn't been seen yet
// OR any of the three permissions are missing. Each permission screen
// auto-advances (with a brief success beat) the moment it detects a
// FRESH grant. It polls in onResume (since two of the three require
// leaving the app) and auto-finishes the instant all three are granted,
// so the user can't end up wedged on a setup screen after they're
// actually done.
//
// Every screen (hero + the three permission screens) shares one
// template: illustration + headline scroll in the middle; a FIXED
// footer (Back + one big primary action) sits below them, outside the
// scrolling area, so it's never pushed off-screen by a tall image —
// see buildScaffold. If the current permission is already granted (the
// user pressed Back to revisit an earlier, completed screen), the
// footer's primary button reads "Continue" instead of the grant action,
// since auto-advance only fires on a FRESH not-granted → granted
// transition and would otherwise never fire again for a revisit,
// leaving no way forward.
//
// This is the native half of a 10-screen onboarding journey that
// continues into the React wizard (name, Groq key, language, overlay
// tuning, dictate test, done) once this activity finishes — see
// onboarding-motion-plan.md for the full sequence.
//
// UI is intentionally built in code — no XML layout — to keep this
// flow self-contained and to avoid one more file in the gen tree that
// has to be force-added.

package com.bulbul.app

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Build
import android.widget.ImageView
import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.RectF
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.ViewGroup
import android.app.AlertDialog
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.StyleSpan
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class SetupActivity : Activity() {

    /// Which of [steps] is on screen, once past the hero. Advances only
    /// when that step's permission is freshly granted (see
    /// [checkForAutoAdvance]) or the footer's "Continue" is tapped on an
    /// already-granted revisit (see [advanceManually]).
    private var step = 0

    /// True until the one-time hero screen has been dismissed via its
    /// own "Get started" button. Gates whether onCreate shows the hero
    /// or jumps straight to the first missing permission.
    private var showingHero = false

    /// Snapshot of whether the current step was ALREADY granted at the
    /// moment it was rendered — the auto-advance trigger is the
    /// not-granted-to-granted transition, not "is granted", so that
    /// paging Back to an already-done step doesn't immediately bounce
    /// forward again (it shows a "Continue" button instead — see
    /// [updateFooterForStep]).
    private var stepEnteredGranted = false

    /// True while a scheduled advance (success beat -> step++ -> render) is
    /// in flight. Granting mic fires BOTH onResume (the system dialog
    /// closing brings the activity back) and onRequestPermissionsResult
    /// (the actual result) in quick succession, and the real step++ doesn't
    /// happen until playSuccessBeat's delayed callback completes — so
    /// without this guard, both calls see "not yet advanced" and each
    /// schedules its own advance, net-advancing by two and skipping a
    /// screen. Reset once the in-flight advance's step++ actually runs.
    private var advancing = false

    /// True while the person is away on a settings page opened from a keep-awake
    /// screen, and how many times they have come back from it on this screen.
    private var awayOnSettings = false
    private var settingsVisits = 0
    private var keepAwakeNote: TextView? = null
    private var resumed = false
    private var resumedAt = 0L

    private lateinit var progressContainer: LinearLayout
    private lateinit var scrollContent: FrameLayout
    private lateinit var footerBack: TextView
    private lateinit var footerPrimary: Button

    private data class PermStep(
        val title: String,
        val blurb: String,
        val actionLabel: String,
        val onAction: () -> Unit,
        val isGranted: () -> Boolean,
        val imageRes: Int,
        val extra: (() -> View)? = null,
        /// Show the looping how-to animation instead of the still picture.
        val howTo: Boolean = false,
        /// Which asset folder holds that animation (assets/<howToPage>/index.html).
        val howToPage: String = "accessibility_howto",
        /// Which of that page's animations to play (its #hash); empty for the default.
        val howToVariant: String = "",
        /// Set on the keep-awake screens (battery, Autostart). They are required like
        /// the permissions, but phones differ in how well they report them.
        val keepAwake: KeepAwake? = null,
    )

    /// [stillOff] is shown when the person returns without the setting changed.
    /// [canTell] is false when this phone does not say whether it is on, and
    /// [confirm] records the person's own word that it is.
    private class KeepAwake(
        val stillOff: String,
        val canTell: () -> Boolean,
        val confirm: () -> Unit,
    )

    private val steps: List<PermStep> by lazy {
        listOfNotNull(
            PermStep(
                title = "Allow microphone access",
                blurb = "Used only while you hold or tap the floating bubble.",
                actionLabel = "Allow microphone",
                onAction = ::requestMic,
                isGranted = ::micGranted,
                imageRes = R.drawable.onboard_mic,
            ),
            PermStep(
                title = "Display over other apps",
                blurb = "Lets the floating bubble appear above your keyboard in any app.",
                actionLabel = "Open Display settings",
                onAction = ::openOverlaySettings,
                isGranted = ::overlayGranted,
                imageRes = R.drawable.onboard_overlay,
            ),
            PermStep(
                title = "Turn on Accessibility",
                blurb = "Bulbul reads the text field you tap into so it can type your dictation there. You will see exactly what that means before anything is turned on.",
                actionLabel = "Review and continue",
                onAction = ::onAccessibilityAction,
                isGranted = ::accessibilityGranted,
                imageRes = R.drawable.onboard_accessibility,
                howTo = true,
            ),
            // Keeping Bulbul awake: one setting per screen, never two at once.
            PermStep(
                title = "Stop your phone closing Bulbul",
                blurb = if (KeepAlive.hasAutostartList()) {
                    "To save battery, your phone closes apps you aren\u2019t using, and the bubble goes too. One tap on No restrictions fixes that."
                } else {
                    "To save battery, your phone closes apps you aren\u2019t using, and the bubble goes too. Choosing Unrestricted fixes that."
                },
                actionLabel = "Open battery page",
                onAction = { openKeepAwakeSettings { KeepAlive.openBatterySettings(this) } },
                isGranted = { KeepAlive.batterySettled(this) },
                imageRes = 0,
                extra = ::keepAwakeNoteView,
                howTo = true,
                howToPage = "battery_howto",
                howToVariant = if (KeepAlive.hasAutostartList()) "norestrictions" else "",
                keepAwake = KeepAwake(
                    stillOff = if (KeepAlive.hasAutostartList()) {
                        "Not on yet. Choose No restrictions on that page."
                    } else {
                        "Not on yet. Choose Unrestricted on that page."
                    },
                    canTell = { true },
                    confirm = { KeepAlive.markBatteryDone(this) },
                ),
            ),
            if (!KeepAlive.hasAutostartList()) null else PermStep(
                title = "Let Bulbul start by itself",
                blurb = "Turn on Bulbul\u2019s switch in the Autostart list, so the bubble can come back after your phone closes it or restarts.",
                actionLabel = "Open Autostart list",
                onAction = { openKeepAwakeSettings { KeepAlive.openAutostart(this) } },
                isGranted = { KeepAlive.autostartSettled(this) },
                imageRes = 0,
                extra = ::keepAwakeNoteView,
                howTo = true,
                howToPage = "battery_howto",
                howToVariant = "autostart",
                keepAwake = KeepAwake(
                    stillOff = "Not on yet. Turn on Bulbul\u2019s switch in that list.",
                    canTell = { KeepAlive.autostartAllowed(this) != null },
                    confirm = { KeepAlive.markAutostartDone(this) },
                ),
            ),
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Phones stay upright: the app is laid out for portrait, and a sideways
        // screen only squeezes it. Tablets and unfolded foldables rotate freely.
        if (resources.configuration.smallestScreenWidthDp < 600) {
          requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
        setContentView(buildScaffold())
        if (!heroSeen()) {
            showingHero = true
            renderHero(animate = false)
            return
        }
        enterPermissionFlow(animate = false)
    }

    /// Computes the first ungranted permission and either renders it or,
    /// if nothing is missing, finishes the activity outright. Called once
    /// from onCreate (hero already seen) and once from the hero's own
    /// "Get started" button.
    private fun enterPermissionFlow(animate: Boolean) {
        showingHero = false
        val firstMissing = steps.indexOfFirst { !it.isGranted() }
        if (firstMissing < 0) {
            finish()
            return
        }
        step = firstMissing
        renderStep(animate = animate)
    }

    override fun onResume() {
        super.onResume()
        // Per-view only. resumeTimers()/pauseTimers() are process-wide: pausing them here
        // froze the main app's WebView too (timers and React's scheduler stopped, so every
        // page sat on "Loading" after setup closed).
        howToWeb?.onResume()
        resumed = true
        resumedAt = SystemClock.uptimeMillis()
        SettingsGuide.hide()
        if (showingHero) return
        checkForAutoAdvance()
        // Xiaomi's settings app saves the choice a moment after the page closes, so
        // look again before telling anyone it is still off.
        if (awayOnSettings) {
            awayOnSettings = false
            settingsVisits++
            scrollContent.postDelayed({ if (resumed) checkForAutoAdvance() }, 700)
            scrollContent.postDelayed({
                if (resumed) {
                    checkForAutoAdvance()
                    updateKeepAwakeNote()
                }
            }, 1800)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_MIC) checkForAutoAdvance()
    }

    /// Disabled while the walker is up — reaching this Activity at all means
    /// either the hero hasn't been dismissed yet or at least one permission
    /// is still missing (allGranted() already finishes the Activity
    /// everywhere else), so exiting via system Back would just reveal
    /// MainActivity's onboarding underneath with setup incomplete. Per
    /// product decision: nothing proceeds until all three are granted. This
    /// only guards the Activity-level exit — moving BACKWARD between
    /// already-visited screens (the footer's own Back button) is always
    /// allowed, since that can't un-grant anything.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (showingHero) {
            super.onBackPressed()
            return
        }
        // People come back from a settings page by pressing Back, often once more
        // than needed. That extra press must not skip the screen they came back to.
        if (advancing || SystemClock.uptimeMillis() - resumedAt < 800) return
        // From the second keep-awake screen, Back returns to the first.
        if (allGranted() && step > 0 && steps[step].keepAwake != null && steps[step - 1].keepAwake != null) {
            step--
            renderStep(animate = true)
            return
        }
        Toast.makeText(
            this,
            "Please finish these steps to continue.",
            Toast.LENGTH_SHORT,
        ).show()
    }

    // ---------------- Hero (once-only) state ----------------

    private fun heroPrefs() = getSharedPreferences("bulbul_setup", MODE_PRIVATE)

    private fun heroSeen(): Boolean = heroPrefs().getBoolean("hero_seen", false)

    private fun markHeroSeen() {
        heroPrefs().edit().putBoolean("hero_seen", true).apply()
    }

    // ---------------- Permission state ----------------

    private fun micGranted(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    private fun overlayGranted(): Boolean =
        Settings.canDrawOverlays(this)

    private fun accessibilityGranted(): Boolean =
        isAccessibilityServiceEnabled(this, BulbulAccessibilityService::class.java)

    private fun allGranted(): Boolean =
        micGranted() && overlayGranted() && accessibilityGranted()

    /// True once every screen of the walker is done: the three required
    /// permissions plus the keep-awake settings.
    private fun journeyDone(): Boolean = steps.all { it.isGranted() }

    /// Re-checks the CURRENT step's permission on every resume/permission
    /// result. If it just flipped from not-granted to granted during this
    /// visit, plays a brief success beat and advances to the next step
    /// (or finishes, on the last one). If all three end up granted — e.g.
    /// the user already had one from an earlier partial run — finishes
    /// immediately, same guarantee the old single-screen version made.
    private fun checkForAutoAdvance() {
        if (journeyDone()) {
            finish()
            return
        }
        if (advancing) return
        if (step !in steps.indices) return
        val current = steps[step]
        if (current.isGranted() && !stepEnteredGranted) {
            advancing = true
            playSuccessBeat {
                advancing = false
                if (step < steps.lastIndex) {
                    step++
                    renderStep(animate = true)
                } else {
                    finish()
                }
            }
        }
    }

    /// The only way forward from a step the user reached via Back that's
    /// ALREADY granted: auto-advance (above) only fires on a fresh
    /// not-granted → granted transition, which a mere revisit never
    /// triggers, so without this the footer's "Continue" button would be
    /// the only escape from an otherwise dead-end screen.
    private fun advanceManually() {
        if (step < steps.lastIndex) {
            step++
            renderStep(animate = true)
        } else {
            finish()
        }
    }

    // ---------------- Theme ----------------
    //
    // All ten onboarding screens (this activity's four, plus the six that
    // follow in the React wizard) share one set of illustrations generated
    // specifically for Bulbul's LIGHT theme. Forcing light here — rather
    // than following the system/app theme like the rest of the app does —
    // is deliberate: a dark-mode device would otherwise show a jarring
    // light-background image inside an otherwise-dark screen. This is a
    // one-time setup flow, not a surface the user lives in, so a fixed
    // light presentation is the right trade.
    private val bgColor = 0xFFEEF0F3.toInt()
    private val headingColor = 0xFF181B21.toInt()
    private val bodyColor = 0xFF5A6371.toInt()
    private val mutedColor = 0xFF7D8693.toInt()
    private val accentColor = 0xFF1F8C82.toInt()
    private val accentFillColor = 0xFF5EC8C0.toInt()
    private val onAccentColor = 0xFFFFFFFF.toInt()

    // ---------------- Scaffold ----------------
    //
    // Three fixed vertical zones: header (brand + progress, never
    // scrolls), a ScrollView that takes whatever space is left and
    // scrolls ONLY the illustration + headline, and a footer (Back +
    // one big primary button) pinned below it — never inside the
    // scrolling area, so a tall illustration can never push the action
    // button out of reach the way a single all-in-one ScrollView did.

    private fun buildScaffold(): View {
        // Sized for any screen: a readable column (never wider than 560dp, so a
        // tablet or an unfolded phone is not stretched), and padding that also
        // clears the real status bar, camera cutout and navigation bar on the
        // Android versions that draw the app edge to edge.
        val sidePad = maxOf(dp(20), (resources.displayMetrics.widthPixels - dp(560)) / 2)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(sidePad, dp(32), sidePad, dp(16))
            setBackgroundColor(bgColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        root.setOnApplyWindowInsetsListener { v, ins ->
            var l = 0; var t = 0; var r = 0; var b = 0
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = ins.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
                )
                l = bars.left; t = bars.top; r = bars.right; b = bars.bottom
            } else {
                @Suppress("DEPRECATION")
                run {
                    l = ins.systemWindowInsetLeft; t = ins.systemWindowInsetTop
                    r = ins.systemWindowInsetRight; b = ins.systemWindowInsetBottom
                }
            }
            v.setPadding(sidePad + l, dp(32) + t, sidePad + r, dp(16) + b)
            ins
        }

        // Brand header — launcher icon + wordmark, so setup feels on-brand.
        val brand = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(14))
        }
        brand.addView(ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher)
            layoutParams = LinearLayout.LayoutParams(dp(32), dp(32)).apply {
                rightMargin = dp(10)
            }
        })
        brand.addView(TextView(this).apply {
            text = "bulbul"
            textSize = 20f
            setTypeface(Typeface.create(Typeface.SERIF, Typeface.ITALIC))
            setTextColor(headingColor)
        })
        root.addView(brand)

        // Continuous progress across ALL ten onboarding screens (this
        // activity's four, then six more in the React wizard) — one bar
        // the user reads as a single journey, not two wizards each
        // restarting their own counter.
        progressContainer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(3),
            ).apply { bottomMargin = dp(4) }
        }
        root.addView(progressContainer)

        // The picture / animation area takes exactly the space between the header and
        // the footer. Nothing in it scrolls: each screen is drawn to fit that box,
        // whatever its size.
        scrollContent = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            ).apply { topMargin = dp(8) }
        }
        root.addView(scrollContent)

        // Fixed footer — always visible regardless of scroll position or
        // how tall the illustration renders. Back is compact; the primary
        // button fills whatever width is left (the whole row, when Back
        // is hidden on the hero and on the first permission screen).
        val footer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(12) }
        }
        footerBack = TextView(this).apply {
            text = "← Back"
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(accentColor)
            setPadding(dp(4), dp(18), dp(16), dp(18))
            isClickable = true
            isFocusable = true
            visibility = View.GONE
            setOnClickListener {
                if (!showingHero && step > 0) {
                    step--
                    renderStep(animate = true)
                }
            }
        }
        footer.addView(footerBack)
        footerPrimary = bigButton("") {}
        footer.addView(footerPrimary, LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            1f,
        ))
        root.addView(footer)

        return root
    }

    /// 1-based position of whatever's on screen right now within the full
    /// ten-screen journey (hero=1, the three permissions=2..4 — the React
    /// wizard's name/Groq/language/overlay/dictate-test/done steps continue
    /// 5..10 on the other side of this activity finishing).
    ///
    /// The one or two keep-awake screens share a single number (which phones show
    /// the second one varies, and the total must match the React wizard's).
    private fun globalStepNumber(): Int = when {
        showingHero -> 1
        steps[step].keepAwake != null -> steps.indexOfFirst { it.keepAwake != null } + 2
        else -> step + 2
    }

    private fun stepLabel(): String {
        val base = "Step ${globalStepNumber()} of $TOTAL_ONBOARDING_STEPS"
        val parts = steps.count { it.keepAwake != null }
        if (steps[step].keepAwake == null || parts < 2) return base
        return "$base, part ${step - steps.indexOfFirst { it.keepAwake != null } + 1} of $parts"
    }

    private fun renderProgress() {
        progressContainer.removeAllViews()
        val current = globalStepNumber()
        for (i in 1..TOTAL_ONBOARDING_STEPS) {
            val seg = View(this).apply {
                background = GradientDrawable().apply {
                    cornerRadius = dp(2).toFloat()
                    setColor(if (i <= current) accentFillColor else 0xFFD4D8E0.toInt())
                }
            }
            val lp = LinearLayout.LayoutParams(0, dp(3), 1f)
            lp.marginStart = if (i > 1) dp(3) else 0
            seg.layoutParams = lp
            progressContainer.addView(seg)
        }
    }

    // ---------------- Hero screen ----------------

    private fun renderHero(animate: Boolean) {
        renderProgress()
        footerBack.visibility = View.GONE
        footerPrimary.text = "Get started"
        footerPrimary.setOnClickListener {
            markHeroSeen()
            enterPermissionFlow(animate = true)
        }
        swapScrollContent(buildHeroIllustration(), animate)
    }

    private fun buildHeroIllustration(): View {
        val card = FrameLayout(this)
        card.addView(coverImage(R.drawable.onboard_hero))
        card.addView(TextView(this).apply {
            text = "Bulbul is faster than typing"
            textSize = 25f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(headingColor)
            gravity = Gravity.CENTER
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP,
            ).apply { topMargin = dp(28) }
        })
        return card
    }

    // ---------------- Step rendering ----------------

    private fun renderStep(animate: Boolean) {
        val s = steps[step]
        stepEnteredGranted = s.isGranted()
        awayOnSettings = false
        settingsVisits = 0
        keepAwakeNote = null
        renderProgress()
        footerBack.visibility = if (step > 0) View.VISIBLE else View.GONE
        updateFooterForStep(s, stepEnteredGranted)
        if (!s.howTo) {
            // Leaving the Accessibility screen: let its fade-out finish, then free the WebView.
            howToWeb?.let { w -> w.postDelayed({ w.destroy() }, 500) }
            howToWeb = null
        }
        swapScrollContent(buildStepIllustration(s), animate)
    }

    /// Sets the footer's primary button for the CURRENT step. Granted
    /// (a fresh grant, or a revisit via Back) always shows "Continue" so
    /// there's never a dead end; not-yet-granted shows the actual grant
    /// action.
    private fun updateFooterForStep(s: PermStep, granted: Boolean) {
        if (granted) {
            footerPrimary.text = "Continue →"
            footerPrimary.setOnClickListener { advanceManually() }
        } else {
            footerPrimary.text = s.actionLabel
            footerPrimary.setOnClickListener { s.onAction() }
        }
    }

    /// Quick slide-and-fade crossfade — no extra deps, just
    /// ViewPropertyAnimator. Shared by permission-to-permission transitions
    /// and the one hero-to-first-permission transition.
    private fun swapScrollContent(newContent: View, animate: Boolean) {
        if (!animate) {
            scrollContent.removeAllViews()
            scrollContent.addView(newContent)
            return
        }
        val old = scrollContent.getChildAt(0)
        if (old == null) {
            scrollContent.addView(newContent)
            return
        }
        old.animate().alpha(0f).translationX(dp(-16).toFloat()).setDuration(140)
            .withEndAction {
                scrollContent.removeAllViews()
                newContent.alpha = 0f
                newContent.translationX = dp(16).toFloat()
                scrollContent.addView(newContent)
                newContent.animate().alpha(1f).translationX(0f).setDuration(200).start()
            }.start()
    }

    /// The "Step n of 10 / title / blurb" block shared by every permission
    /// screen. Callers decide where it sits (over the picture, or above the
    /// how-to animation).
    private fun stepHeader(s: PermStep): LinearLayout {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        box.addView(TextView(this).apply {
            text = stepLabel()
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(mutedColor)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(4))
        })
        box.addView(TextView(this).apply {
            text = s.title
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(headingColor)
            gravity = Gravity.CENTER
            setPadding(dp(12), 0, dp(12), dp(6))
        })
        box.addView(TextView(this).apply {
            text = s.blurb
            textSize = 14f
            setTextColor(bodyColor)
            gravity = Gravity.CENTER
            setLineSpacing(dp(2).toFloat(), 1f)
            setPadding(dp(20), 0, dp(20), 0)
        })
        return box
    }

    /// The Accessibility screen is the one people get stuck on: some phones list
    /// Bulbul straight away, others hide it under "Downloaded apps", and some
    /// add a confirm dialog with a countdown. A looping, step-by-step
    /// animation (assets/accessibility_howto) shows all of that. It is a local
    /// page with no network access; it only reports its own height back so the
    /// view fits it exactly.
    @SuppressLint("SetJavaScriptEnabled")
    private fun buildHowToIllustration(s: PermStep): View {
        val outer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        outer.addView(stepHeader(s).apply { setPadding(0, dp(12), 0, dp(8)) })

        // The still picture shows first; once the animation page says its first
        // scene is up, the two cross-fade. If the page never reports in, the
        // picture simply stays.
        val frame = FrameLayout(this)
        // Screens without a still picture (the battery one) just fade the animation in.
        val still: View = if (s.imageRes != 0) coverImage(s.imageRes, safe = HOWTO_STILL_SAFE) else View(this)
        val web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            alpha = 0f
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.javaScriptEnabled = true
            // The animation is fixed-size art; system font scaling would make its text overflow.
            settings.textZoom = 100
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            addJavascriptInterface(object {
                // The page scales itself to whatever box it is given, so the
                // height it would like is no longer needed.
                @JavascriptInterface
                fun height(@Suppress("UNUSED_PARAMETER") cssPx: Int) {}

                @JavascriptInterface
                fun ready() {
                    runOnUiThread {
                        this@apply.animate().alpha(1f).setDuration(500).start()
                        still.animate().alpha(0f).setDuration(500).start()
                    }
                }
            }, "Howto")
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            val hash = if (s.howToVariant.isEmpty()) "" else "#${s.howToVariant}"
            loadUrl("file:///android_asset/${s.howToPage}/index.html$hash")
        }
        frame.addView(still)
        frame.addView(web)
        howToWeb?.destroy()
        howToWeb = web
        outer.addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        s.extra?.let { outer.addView(it()) }
        return outer
    }

    private var howToWeb: WebView? = null

    override fun onPause() {
        super.onPause()
        resumed = false
        howToWeb?.onPause()
    }

    override fun onDestroy() {
        howToWeb?.destroy()
        howToWeb = null
        super.onDestroy()
    }

    private fun buildStepIllustration(s: PermStep): View {
        if (s.howTo) return buildHowToIllustration(s)
        val card = FrameLayout(this)

        card.addView(coverImage(s.imageRes))

        val topText = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP,
            ).apply { topMargin = dp(24) }
        }
        topText.addView(TextView(this).apply {
            text = stepLabel()
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(mutedColor)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(4))
        })
        topText.addView(TextView(this).apply {
            text = s.title
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(headingColor)
            gravity = Gravity.CENTER
            setPadding(dp(12), 0, dp(12), dp(6))
        })
        topText.addView(TextView(this).apply {
            text = s.blurb
            textSize = 14f
            setTextColor(bodyColor)
            gravity = Gravity.CENTER
            setLineSpacing(dp(2).toFloat(), 1f)
            setPadding(dp(20), 0, dp(20), 0)
        })
        card.addView(topText)

        val extra = s.extra
        if (extra == null) return card
        val outer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        outer.addView(card, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        outer.addView(extra())
        return outer
    }

    /// The line under a keep-awake animation. Empty until the person comes back from
    /// the settings page with nothing changed; then it says what is still missing.
    /// There is no "skip": without these settings the phone stops Bulbul. But a phone
    /// that never reports the change must not lock anyone out of the app, so from
    /// the second return (or the first, if the phone cannot tell) it becomes a link
    /// to go on.
    private fun keepAwakeNoteView(): View {
        val note = TextView(this).apply {
            textSize = 14f
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            setPadding(dp(16), dp(12), dp(16), dp(12))
            minHeight = dp(44)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        keepAwakeNote = note
        return note
    }

    private fun updateKeepAwakeNote() {
        val note = keepAwakeNote ?: return
        val s = steps[step]
        val k = s.keepAwake ?: return
        if (advancing || s.isGranted() || settingsVisits == 0) return
        if (k.canTell() && settingsVisits < 2) {
            note.text = k.stillOff
            note.setTextColor(bodyColor)
            return
        }
        note.text = "I\u2019ve turned it on, continue"
        note.setTextColor(accentColor)
        note.setOnClickListener {
            if (advancing) return@setOnClickListener
            k.confirm()
            if (journeyDone()) finish() else advanceManually()
        }
    }

    private fun openKeepAwakeSettings(open: () -> Unit) {
        awayOnSettings = true
        open()
    }

    /// A picture that fills its box edge to edge (cropping, never stretching), the
    /// way the setup screens want it on any screen shape. The artwork's blank
    /// margins sit top and bottom, so the crop leans a little towards the top,
    /// where the headline is laid over it.
    ///
    /// [safe], when given, is the part of the artwork that must never be cropped
    /// (left, top, right, bottom as fractions of the picture). On phones the box
    /// is tall and narrow like the artwork, so edge-to-edge cropping keeps all of
    /// it and nothing changes. On a tablet the box is far wider, and filling its
    /// width would cut the headline card and the chat card off; there the picture
    /// shrinks just enough to keep [safe] whole, centred on the same pale
    /// background the artwork fades into.
    private fun coverImage(res: Int, topBias: Float = 0.35f, safe: RectF? = null): ImageView =
        ImageView(this).apply {
            setImageResource(res)
            scaleType = ImageView.ScaleType.MATRIX
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            addOnLayoutChangeListener { v, l, t, r, b, _, _, _, _ ->
                val iv = v as ImageView
                val d = iv.drawable ?: return@addOnLayoutChangeListener
                val vw = (r - l).toFloat()
                val vh = (b - t).toFloat()
                val iw = d.intrinsicWidth.toFloat()
                val ih = d.intrinsicHeight.toFloat()
                if (vw <= 0f || vh <= 0f || iw <= 0f || ih <= 0f) return@addOnLayoutChangeListener
                var sc = maxOf(vw / iw, vh / ih)
                var tx = (vw - iw * sc) / 2f
                var ty = -(ih * sc - vh) * topBias
                if (safe != null) {
                    val clipped = safe.left * iw * sc + tx < -0.5f ||
                        safe.right * iw * sc + tx > vw + 0.5f ||
                        safe.top * ih * sc + ty < -0.5f ||
                        safe.bottom * ih * sc + ty > vh + 0.5f
                    if (clipped) {
                        val sw = (safe.right - safe.left) * iw
                        val sh = (safe.bottom - safe.top) * ih
                        sc = minOf(sc, vw / sw, vh / sh)
                        tx = vw / 2f - (safe.left + safe.right) / 2f * iw * sc
                        ty = vh / 2f - (safe.top + safe.bottom) / 2f * ih * sc
                    }
                }
                val m = Matrix()
                m.postScale(sc, sc)
                m.postTranslate(tx, ty)
                iv.imageMatrix = m
            }
        }

    /// Full-width, generously-padded pill button — the "big button" style
    /// used throughout this journey (matching the reference onboarding
    /// flow this redesign was modeled on). Created once for the footer's
    /// persistent primary slot; callers mutate its text/click-listener
    /// per screen rather than recreating it, so its position never moves.
    private fun bigButton(label: String, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(onAccentColor)
            background = GradientDrawable().apply {
                setColor(accentColor)
                cornerRadius = dp(999).toFloat()
            }
            stateListAnimator = null
            setPadding(dp(28), dp(18), dp(28), dp(18))
            setOnClickListener { onClick() }
        }

    /// A brief native placeholder for "permission granted" before the wizard
    /// auto-advances — a check mark pops in over the scrollable content,
    /// holds briefly, then [onDone] fires.
    private fun playSuccessBeat(onDone: () -> Unit) {
        val overlay = TextView(this).apply {
            text = "✓"
            textSize = 48f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(accentColor)
            gravity = Gravity.CENTER
            alpha = 0f
            scaleX = 0.6f
            scaleY = 0.6f
        }
        scrollContent.addView(
            overlay,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        overlay.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(220)
            .withEndAction {
                overlay.postDelayed({
                    overlay.animate().alpha(0f).setDuration(160).withEndAction {
                        scrollContent.removeView(overlay)
                        onDone()
                    }.start()
                }, 500)
            }.start()
    }

    // ---------------- Grant actions ----------------

    private fun requestMic() {
        if (micGranted()) return
        ActivityCompat.requestPermissions(
            this,
            arrayOf(Manifest.permission.RECORD_AUDIO),
            REQ_MIC,
        )
    }

    private fun openOverlaySettings() {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:$packageName"),
        )
        startActivity(intent)
    }

    private fun openAccessibilitySettings() {
        // Android's own way to point at one row: where the phone's Settings app
        // supports it, it scrolls to Bulbul and flashes it. Others ignore these.
        val row = ComponentName(packageName, BulbulAccessibilityService::class.java.name).flattenToString()
        startActivity(
            Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                .putExtra(":settings:fragment_args_key", row)
                .putExtra(
                    ":settings:show_fragment_args",
                    Bundle().apply { putString(":settings:fragment_args_key", row) },
                ),
        )
        SettingsGuide.guideAccessibility(this) {
            isAccessibilityServiceEnabled(it, BulbulAccessibilityService::class.java)
        }
    }

    // ---------------- Accessibility: prominent disclosure + consent ----------------
    //
    // Google Play requires an in-app disclosure, shown BEFORE the person is
    // sent to the system Accessibility screen, that says what the service
    // accesses and why, and that only counts as consent when they take a
    // clear action (Agree). Tapping outside or pressing Back does nothing; the
    // only ways out are the two buttons. Declining is a supported path: the app
    // stays usable, just without typing into other apps, and the same
    // disclosure comes back if the person later chooses to turn it on.
    //
    // KEEP THE WORDING TRUE. Every sentence here maps to code:
    //  - reads the focused field / watches it ~12s: TextInjector, CorrectionWatcher
    //  - corrections kept on the phone only: corrections.json, never uploaded
    //  - audio + transcript go to the provider the person set up (Groq with their
    //    own key by default; a server they run; or nothing, for an on-device
    //    model): GroqClient, EndpointStt, EndpointLlm, LocalStt
    //  - Command mode sends the text selected in the other app, with the spoken
    //    instruction, to the same language-model provider: Command.run
    //  - app name + a few recent dictations as style hints: Cleanup.buildSystemPrompt
    // If any of that changes, change this text and bump ACCESSIBILITY_DISCLOSURE.

    private fun onAccessibilityAction() {
        if (disclosureAccepted(this)) {
            openAccessibilitySettings()
        } else {
            showAccessibilityDisclosure()
        }
    }

    private fun showAccessibilityDisclosure() {
        fun heading(sb: SpannableStringBuilder, t: String) {
            val start = sb.length
            sb.append(t).append("\n")
            sb.setSpan(StyleSpan(Typeface.BOLD), start, sb.length - 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val body = SpannableStringBuilder().apply {
            append("Bulbul is a voice typing accessibility tool for people who find typing painful, tiring or difficult, for example because of RSI, arthritis or limited hand movement. To type what you say into other apps, it needs Android\u2019s Accessibility service. Here is exactly what that involves.\n\n")
            heading(this, "What Bulbul does with it")
            append("\u2022 Notices when you tap into a text field in another app, so the floating bubble can appear.\n")
            append("\u2022 Reads the text already in that field, so your dictation is typed at the cursor, and keeps reading it for up to 12 seconds afterwards to notice if you fix a word by hand.\n")
            append("\u2022 Types your cleaned-up dictation into the field.\n")
            append("\u2022 Pauses itself on password fields.\n\n")
            heading(this, "What stays on your phone")
            append("When you dictate, the text Bulbul reads from other apps is not uploaded. When you correct a word, the before-and-after is saved only on this phone so Bulbul can suggest a dictionary entry. You can delete these in the app.\n\n")
            heading(this, "What is sent, and only when you use Bulbul")
            append("When you dictate, the audio you just recorded and its transcript are sent to the provider you set up, Groq with your own key unless you chose another provider, a server you run, or a model on this phone (which sends nothing). The name of the app you are typing in is included so the tone can match, and, if you leave personalization on, a few of your recent dictations as style examples.\n\n")
            append("If you use Command mode, the text you have selected in the other app is also sent, with your spoken instruction, to your language-model provider so it can carry out the edit. Nothing is sold or used for ads.\n\n")
            append("Some payment apps, including Google Pay in India, may block payments while Bulbul\u2019s Accessibility service is on. If that happens, turn Bulbul\u2019s Accessibility off in Android Settings, restart your phone, and turn it back on after you pay.\n\n")
            append("You can turn Accessibility off at any time in Android Settings.")
        }
        val text = TextView(this).apply {
            this.text = body
            textSize = 14f
            setTextColor(bodyColor)
            setLineSpacing(dp(2).toFloat(), 1f)
            setPadding(dp(22), dp(8), dp(22), dp(8))
        }
        val scroll = ScrollView(this).apply { addView(text) }
        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
            .setTitle("Bulbul needs Accessibility to type for you")
            .setView(scroll)
            .setCancelable(false)
            .setPositiveButton("Agree and continue") { _, _ ->
                setDisclosure(this, accepted = true)
                openAccessibilitySettings()
            }
            .setNegativeButton("No thanks") { _, _ ->
                setDisclosure(this, accepted = false)
                Toast.makeText(
                    this,
                    "Bulbul can\u2019t type into other apps without it. You can turn it on later from the banner in the app.",
                    Toast.LENGTH_LONG,
                ).show()
                finish()
            }
            .show()
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics,
        ).toInt()

    companion object {
        private const val REQ_MIC = 1001

        /// The part of the Accessibility still (onboard_accessibility) that holds the
        /// settings card, the arrow and the chat card, as fractions of the picture
        /// (left, top, right, bottom). Everything outside is soft background.
        private val HOWTO_STILL_SAFE = RectF(0.12f, 0.14f, 0.93f, 0.82f)

        /// Static read of the same "hero seen" flag [heroSeen] checks from
        /// an Activity instance — MainActivity needs this too, to decide
        /// whether to launch the walker even when all permissions already
        /// happen to be granted (e.g. a reinstall that retained grants but
        /// never showed the hero screen).
        fun heroSeenStatic(context: Context): Boolean =
            context.getSharedPreferences("bulbul_setup", Context.MODE_PRIVATE)
                .getBoolean("hero_seen", false)

        /// Total screens across the whole onboarding journey: this
        /// activity's hero + 4 screens (3 permissions and the keep-awake
        /// step), then the React wizard's name,
        /// Groq key, language, overlay tuning, dictate test, and done — 11
        /// in all. Kept as a plain shared constant (not literally synced
        /// across the native/webview boundary) so both halves number
        /// consistently; see onboarding-motion-plan.md. Must match
        /// GLOBAL_TOTAL_STEPS in OnboardingWizard.jsx.
        const val TOTAL_ONBOARDING_STEPS = 11

        /// Version of the disclosure wording above. Bump it when the text
        /// changes in substance so everyone sees the new version once.
        private const val ACCESSIBILITY_DISCLOSURE = 2
        private const val KEY_DISCLOSURE = "a11y_disclosure"

        private fun setupPrefs(context: Context) =
            context.getSharedPreferences("bulbul_setup", Context.MODE_PRIVATE)

        /// True once the person tapped "Agree" on the current wording.
        fun disclosureAccepted(context: Context): Boolean =
            setupPrefs(context).getInt(KEY_DISCLOSURE, 0) == ACCESSIBILITY_DISCLOSURE

        /// True when they tapped "No thanks" on the current wording, so
        /// MainActivity does not force the setup screen back up on every launch.
        fun accessibilityDeclined(context: Context): Boolean =
            setupPrefs(context).getInt(KEY_DISCLOSURE, 0) == -ACCESSIBILITY_DISCLOSURE

        private fun setDisclosure(context: Context, accepted: Boolean) {
            setupPrefs(context).edit()
                .putInt(KEY_DISCLOSURE, if (accepted) ACCESSIBILITY_DISCLOSURE else -ACCESSIBILITY_DISCLOSURE)
                .apply()
        }

        /// Walks Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES for
        /// [serviceClass]. There's no API that just answers "is my service
        /// on?" — the colon-separated string from Settings.Secure is what
        /// every accessibility-using app ends up parsing.
        ///
        /// Compare by ComponentName, NOT raw string. Android stores each
        /// enabled entry in either flattened form — "pkg/pkg.Class" (full)
        /// or "pkg/.Class" (short, leading dot) — and which one lands here
        /// depends on how the service was enabled: the system Settings
        /// toggle writes the SHORT form. A plain string equals against the
        /// full form then misses the short form and reports "not granted"
        /// even though the service is on (seen after a reinstall drops the
        /// grant and the user re-enables via Settings). unflattenFromString
        /// resolves the leading dot to the package, so ComponentName
        /// equality matches both forms.
        fun isAccessibilityServiceEnabled(
            context: Context,
            serviceClass: Class<*>,
        ): Boolean {
            val expected = ComponentName(context.packageName, serviceClass.name)
            val enabled = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            ) ?: return false
            val splitter = TextUtils.SimpleStringSplitter(':')
            splitter.setString(enabled)
            while (splitter.hasNext()) {
                if (ComponentName.unflattenFromString(splitter.next()) == expected) return true
            }
            return false
        }
    }
}
