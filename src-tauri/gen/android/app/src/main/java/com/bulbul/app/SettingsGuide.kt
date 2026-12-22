// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

package com.bulbul.app

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.OvershootInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/// A small card shown over the phone's own settings page during setup, naming the
/// one thing to tap and drawing it with a blinking marker. It goes away when the
/// setting changes (and brings setup back), when the person taps Hide, when they
/// return to Bulbul, or after a few minutes.
///
/// It cannot mark the real row: that would mean reading the settings screen
/// through the Accessibility service, which Bulbul only uses for text fields.
///
/// Not used on the Accessibility pages: Android takes other apps' cards off the
/// screen there, on purpose, so nothing can sit near the switch or its warning.
/// Those get a plain toast as the page opens, and only the trip back to setup
/// (see [guideAccessibility]).
object SettingsGuide {
    private const val TAG = "BulbulSettingsGuide"
    private const val POLL_MS = 500L
    private const val WARNING_APP = "com.miui.securitycenter"
    private const val MAX_MS = 3 * 60_000L
    private const val DONE_HOLD_MS = 900L

    /// [row] is the setting as the phone words it, drawn as a small copy of that
    /// row; [isSwitch] draws a switch on it instead of a plain row.
    enum class Hint(
        val title: String,
        val row: String,
        val isSwitch: Boolean,
        val detail: String,
        val bird: Int = R.drawable.bird_sleepy,
        /// The row is Bulbul's own entry in a list, so it carries the app icon.
        val isApp: Boolean = false,
    ) {
        NO_RESTRICTIONS(
            "Tap No restrictions", "No restrictions", false,
            "It is the first choice under Battery saver.",
        ),
        BACKGROUND_USAGE(
            "Tap Allow background usage", "Allow background usage", false,
            "Tap the words, not the switch. Then choose Unrestricted.",
        ),
        APP_INFO_BATTERY(
            "Tap Battery", "Battery", false,
            "Then choose Unrestricted or No restrictions.",
        ),
        BATTERY_LIST(
            "Find Bulbul in the list", "Bulbul", false,
            "Tap it and choose Don\u2019t optimise.",
            R.drawable.bird_search, true,
        ),
        AUTOSTART_LIST(
            "Find Bulbul, turn its switch on", "Bulbul", true,
            "The list is in A to Z order. Scroll if you don\u2019t see it.",
            R.drawable.bird_search, true,
        ),
        APP_INFO_AUTOSTART(
            "Turn on Autostart", "Autostart", true,
            "Scroll down if you don\u2019t see it.",
            R.drawable.bird_search,
        ),
    }

    private val main = Handler(Looper.getMainLooper())
    private var card: View? = null
    private var pulse: ObjectAnimator? = null
    private var title: TextView? = null
    private var bird: ImageView? = null
    private var detail: TextView? = null
    private var rowBox: View? = null

    /// Shows [hint]. [isDone] is polled while the card is up; when it turns true
    /// the card says so and setup is brought back to the front.
    fun show(context: Context, hint: Hint, isDone: (Context) -> Boolean) {
        hide()
        val app = context.applicationContext
        if (!Settings.canDrawOverlays(app)) return
        val wm = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val view = build(app, hint)
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }
        val width = minOf(app.resources.displayMetrics.widthPixels - dp(app, 16), dp(app, 400))
        val params = WindowManager.LayoutParams(
            width,
            WindowManager.LayoutParams.WRAP_CONTENT,
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            y = dp(app, 8)
        }
        try {
            wm.addView(view, params)
        } catch (e: Exception) {
            // The settings page still opened; the setup screen explained the tap.
            Log.w(TAG, "could not show guide", e)
            clearRefs()
            return
        }
        card = view
        view.alpha = 0f
        view.animate().alpha(1f).setStartDelay(350).setDuration(250).start()
        waitFor(app, isDone) { finishAndReturn(app) }
    }

    /// For the Accessibility pages: says the way once, then brings setup back when
    /// the service is on. Call right after opening them.
    fun guideAccessibility(context: Context, isDone: (Context) -> Boolean) {
        hide()
        val app = context.applicationContext
        val way = if (KeepAlive.hasAutostartList()) {
            "Tap Downloaded apps, then Bulbul, then turn it on"
        } else {
            "Find Bulbul, maybe under Downloaded apps, then turn it on"
        }
        Toast.makeText(app, way, Toast.LENGTH_LONG).show()
        // Leaves the phone's own warning alone until it has closed.
        waitFor(app, { isDone(it) && ownTopPackage(it) != WARNING_APP }) {
            main.postDelayed({ returnToSetup(app) }, DONE_HOLD_MS)
        }
    }

    /// Polls [isDone] until it is true, then runs [onDone]; gives up after a while.
    private fun waitFor(app: Context, isDone: (Context) -> Boolean, onDone: () -> Unit) {
        // Already on when the page opened (a second visit): nothing to wait for.
        if (isDone(app)) return
        val startedAt = SystemClock.elapsedRealtime()
        main.postDelayed(object : Runnable {
            override fun run() {
                when {
                    isDone(app) -> onDone()
                    SystemClock.elapsedRealtime() - startedAt > MAX_MS -> hide()
                    else -> main.postDelayed(this, POLL_MS)
                }
            }
        }, POLL_MS)
    }

    /// Which app's page is on top of Bulbul's own task. Settings pages open inside
    /// it, and Android lets an app ask about its own task; nothing on the page is read.
    private fun ownTopPackage(c: Context): String? = try {
        (c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).appTasks
            .mapNotNull { it.taskInfo }
            .firstOrNull { it.baseActivity?.className == MainActivity::class.java.name }
            ?.topActivity?.packageName
    } catch (e: Exception) {
        null
    }

    fun hide() {
        main.removeCallbacksAndMessages(null)
        val view = card
        clearRefs()
        if (view != null) {
            try {
                val wm = view.context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
                wm.removeView(view)
            } catch (e: Exception) {
                Log.w(TAG, "could not remove guide", e)
            }
        }
    }

    private fun clearRefs() {
        pulse?.cancel()
        pulse = null
        card = null
        title = null
        bird = null
        detail = null
        rowBox = null
    }

    private fun finishAndReturn(app: Context) {
        pulse?.cancel()
        rowBox?.visibility = View.GONE
        title?.text = "All done, thank you!"
        bird?.let {
            it.setImageResource(R.drawable.bird_tick)
            it.scaleX = 0.7f
            it.scaleY = 0.7f
            it.animate().scaleX(1f).scaleY(1f).setDuration(350).setInterpolator(OvershootInterpolator(2.5f)).start()
        }
        detail?.text = "Going back to Bulbul"
        main.postDelayed({
            // Some phones refuse to let an app bring itself forward. The card then
            // stays, so it must say what to do and not claim something is happening.
            detail?.text = "Press Back to return to Bulbul"
            returnToSetup(app)
            main.postDelayed({ hide() }, 6000)
        }, DONE_HOLD_MS)
    }

    private fun returnToSetup(app: Context) {
        try {
            app.startActivity(
                Intent(app, SetupActivity::class.java).addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP,
                ),
            )
        } catch (e: Exception) {
            Log.w(TAG, "could not return to setup", e)
        }
    }

    // ---------------- Drawing ----------------

    private val ink = 0xFF181B21.toInt()
    private val body = 0xFF5A6371.toInt()
    private val teal = 0xFF1F8C82.toInt()
    private val mintWash = 0xFFE7F6F4.toInt()

    private fun build(c: Context, hint: Hint): View {
        val box = LinearLayout(c).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(c, 16), dp(c, 12), dp(c, 16), dp(c, 14))
            background = GradientDrawable().apply {
                setColor(0xFFFFFFFF.toInt())
                cornerRadius = dp(c, 22).toFloat()
                setStroke(dp(c, 2), teal)
            }
            elevation = dp(c, 10).toFloat()
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        val head = LinearLayout(c).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        bird = ImageView(c).apply {
            setImageResource(hint.bird)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        head.addView(bird, LinearLayout.LayoutParams(dp(c, 52), dp(c, 52)).apply { marginEnd = dp(c, 10) })
        title = TextView(c).apply {
            text = hint.title
            textSize = 16f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ink)
        }
        head.addView(title, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        head.addView(TextView(c).apply {
            text = "Hide"
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(teal)
            gravity = Gravity.CENTER
            minWidth = dp(c, 48)
            minHeight = dp(c, 44)
            contentDescription = "Hide this tip"
            isClickable = true
            setOnClickListener { hide() }
        })
        box.addView(head)

        rowBox = sampleRow(c, hint)
        box.addView(rowBox, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(c, 4) })

        detail = TextView(c).apply {
            text = hint.detail
            textSize = 13f
            setTextColor(body)
        }
        box.addView(detail, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(c, 8) })

        // Room for the shadow, which a window would otherwise cut off.
        return FrameLayout(c).apply {
            setPadding(dp(c, 6), dp(c, 6), dp(c, 6), dp(c, 12))
            clipToPadding = false
            addView(box)
        }
    }

    /// A small copy of the settings row, with the blinking marker on the spot to tap.
    private fun sampleRow(c: Context, hint: Hint): View {
        val row = LinearLayout(c).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(c, 14), dp(c, 6), dp(c, 8), dp(c, 6))
            background = GradientDrawable().apply {
                setColor(mintWash)
                cornerRadius = dp(c, 14).toFloat()
            }
            clipChildren = false
            clipToPadding = false
            // A picture of the row, not a control: the title already says it.
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        if (hint.isApp) {
            row.addView(ImageView(c).apply { setImageResource(R.mipmap.ic_launcher) },
                LinearLayout.LayoutParams(dp(c, 28), dp(c, 28)).apply { marginEnd = dp(c, 10) })
        }
        row.addView(TextView(c).apply {
            text = hint.row
            textSize = 15f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(ink)
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val spot = FrameLayout(c).apply { clipChildren = false }
        if (hint.isSwitch) {
            val track = FrameLayout(c).apply {
                background = GradientDrawable().apply {
                    setColor(0xFF2F7CF6.toInt())
                    cornerRadius = dp(c, 12).toFloat()
                }
            }
            track.addView(View(c).apply { background = circle(0xFFFFFFFF.toInt()) },
                FrameLayout.LayoutParams(dp(c, 18), dp(c, 18), Gravity.CENTER_VERTICAL or Gravity.END)
                    .apply { marginEnd = dp(c, 3) })
            spot.addView(track, FrameLayout.LayoutParams(dp(c, 42), dp(c, 24), Gravity.CENTER))
        }
        val ring = View(c).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(ColorStateList.valueOf(0x331F8C82))
                setStroke(dp(c, 2), teal)
            }
        }
        spot.addView(ring, FrameLayout.LayoutParams(dp(c, 32), dp(c, 32), Gravity.CENTER))
        if (!hint.isSwitch) {
            spot.addView(View(c).apply { background = circle(teal) },
                FrameLayout.LayoutParams(dp(c, 10), dp(c, 10), Gravity.CENTER))
        }
        row.addView(spot, LinearLayout.LayoutParams(dp(c, 56), dp(c, 40)))

        // Respects "remove animations": the marker then simply stays visible.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()) {
            pulse = ObjectAnimator.ofPropertyValuesHolder(
                ring,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 0.7f, 1.2f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 0.7f, 1.2f),
                PropertyValuesHolder.ofFloat(View.ALPHA, 1f, 0.25f),
            ).apply {
                duration = 750
                repeatCount = ValueAnimator.INFINITE
                repeatMode = ValueAnimator.REVERSE
                start()
            }
        }
        return row
    }

    private fun circle(color: Int) = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
    }

    private fun dp(c: Context, v: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), c.resources.displayMetrics,
        ).toInt()
}
