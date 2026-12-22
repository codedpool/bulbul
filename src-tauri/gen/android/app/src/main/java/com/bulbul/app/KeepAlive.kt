package com.bulbul.app

import android.app.AppOpsManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import android.util.Log

/// "Keep Bulbul ready": asks the system not to put Bulbul to sleep in the
/// background. Phones stop idle apps to save battery, and some makers (Xiaomi,
/// Oppo, Vivo, Huawei, others) are far more aggressive than stock Android, so
/// the accessibility service behind the floating bubble can be killed and left
/// dead until the user switches Accessibility off and on again.
///
/// Two things help, and setup asks for them one screen at a time: setting
/// Bulbul's battery usage to "Unrestricted" (called No restrictions on some
/// phones), and on Xiaomi-family phones the separate Autostart switch. Bulbul
/// never holds Android's restricted battery-exemption permission: it only opens
/// the phone's own settings page, with a small card on top saying what to tap
/// (see SettingsGuide). Setup requires both, because without them the phone stops
/// Bulbul in the background.
object KeepAlive {
    private const val TAG = "BulbulKeepAlive"
    private const val PREFS = "bulbul_setup"
    private const val KEY_BATTERY_DONE = "keepalive_skipped"
    private const val KEY_AUTOSTART_DONE = "autostart_skipped"

    /// Xiaomi's own app-op number for "start in the background". Not part of
    /// Android, so it is only ever read on phones that have the Autostart list.
    private const val MIUI_OP_AUTOSTART = 10008

    /// True when the system already lets Bulbul run in the background.
    fun isExempt(context: Context): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /// The battery screen needs nothing more: the system already leaves Bulbul
    /// alone, or the person said they turned it on and the phone did not report it.
    fun batterySettled(context: Context): Boolean =
        isExempt(context) || prefs(context).getBoolean(KEY_BATTERY_DONE, false)

    fun markBatteryDone(context: Context) {
        prefs(context).edit().putBoolean(KEY_BATTERY_DONE, true).apply()
    }

    /// Same for the Autostart screen. Phones without that list have nothing to do.
    fun autostartSettled(context: Context): Boolean =
        !hasAutostartList() || autostartAllowed(context) == true ||
            prefs(context).getBoolean(KEY_AUTOSTART_DONE, false)

    fun markAutostartDone(context: Context) {
        prefs(context).edit().putBoolean(KEY_AUTOSTART_DONE, true).apply()
    }

    /// Nothing left to ask on either screen.
    fun settled(context: Context): Boolean = batterySettled(context) && autostartSettled(context)

    /// Whether Bulbul's Autostart switch is on, or null when the phone won't say.
    /// Xiaomi has no public call for this, so every failure means "unknown" and
    /// setup asks the person instead.
    fun autostartAllowed(context: Context): Boolean? {
        if (!hasAutostartList()) return null
        return try {
            val ops = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
            val check = AppOpsManager::class.java.getMethod(
                "checkOpNoThrow",
                Int::class.javaPrimitiveType,
                Int::class.javaPrimitiveType,
                String::class.java,
            )
            val mode = check.invoke(ops, MIUI_OP_AUTOSTART, Process.myUid(), context.packageName) as Int
            mode == AppOpsManager.MODE_ALLOWED
        } catch (e: Exception) {
            Log.d(TAG, "autostart state unknown: ${e.javaClass.simpleName}")
            null
        }
    }

    /// Xiaomi, Redmi and POCO phones (MIUI / HyperOS) keep a separate Autostart list.
    fun hasAutostartList(): Boolean {
        val m = Build.MANUFACTURER.lowercase()
        return m.contains("xiaomi") || m.contains("redmi") || m.contains("poco")
    }

    /// Opens the page where Bulbul's battery choice is made. On Xiaomi-family
    /// phones that is "Battery details", with "No restrictions" one tap away; the
    /// stock page there hides the same choice a level deeper behind a switch that
    /// already looks on. Everywhere else it is "App battery usage", where "Allow
    /// background usage" leads to Unrestricted. Falls back to App info, then to
    /// the system battery-optimisation list. Needs no special permission.
    fun openBatterySettings(context: Context) {
        val pkg = Uri.parse("package:${context.packageName}")
        val attempts = mutableListOf<Pair<Intent, SettingsGuide.Hint>>()
        if (hasAutostartList()) {
            attempts += Intent("android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", pkg).setComponent(
                ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.powercenter.legacypowerrank.PowerDetailActivity",
                ),
            ) to SettingsGuide.Hint.NO_RESTRICTIONS
        }
        attempts += Intent("android.settings.VIEW_ADVANCED_POWER_USAGE_DETAIL", pkg) to
            SettingsGuide.Hint.BACKGROUND_USAGE
        attempts += Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg) to
            SettingsGuide.Hint.APP_INFO_BATTERY
        attempts += Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS) to
            SettingsGuide.Hint.BATTERY_LIST
        launchFirst(context, attempts) { isExempt(it) }
    }

    /// Opens Xiaomi's Autostart list; falls back to Bulbul's app settings page.
    fun openAutostart(context: Context) {
        val attempts = listOf(
            Intent().setComponent(
                ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.permcenter.autostart.AutoStartManagementActivity",
                ),
            ) to SettingsGuide.Hint.AUTOSTART_LIST,
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:${context.packageName}"),
            ) to SettingsGuide.Hint.APP_INFO_AUTOSTART,
        )
        launchFirst(context, attempts) { autostartAllowed(it) == true }
    }

    /// Opens the first page this phone has, and lays the matching hint over it.
    private fun launchFirst(
        context: Context,
        attempts: List<Pair<Intent, SettingsGuide.Hint>>,
        isDone: (Context) -> Boolean,
    ) {
        for ((intent, hint) in attempts) {
            try {
                context.startActivity(intent)
                SettingsGuide.show(context, hint, isDone)
                return
            } catch (e: ActivityNotFoundException) {
                Log.d(TAG, "no handler for ${intent.component ?: intent.action}")
            } catch (e: SecurityException) {
                Log.d(TAG, "blocked: ${intent.component ?: intent.action}")
            }
        }
    }
}
