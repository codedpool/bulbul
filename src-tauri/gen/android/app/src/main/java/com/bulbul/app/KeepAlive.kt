package com.bulbul.app

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.Log

/// "Keep Bulbul ready": asks the system not to put Bulbul to sleep in the
/// background. Phones stop idle apps to save battery, and some makers (Xiaomi,
/// Oppo, Vivo, Huawei, others) are far more aggressive than stock Android, so
/// the accessibility service behind the floating bubble can be killed and left
/// dead until the user switches Accessibility off and on again.
///
/// Two things help: setting Bulbul's battery usage to "Unrestricted" (called
/// No restrictions on some phones), and on Xiaomi-family phones the separate
/// Autostart switch. Bulbul never asks Android for the restricted
/// battery-exemption permission: it only opens the phone's own settings page
/// and shows how to change it. The step is optional: skipping it never blocks
/// setup.
object KeepAlive {
    private const val TAG = "BulbulKeepAlive"
    private const val PREFS = "bulbul_setup"
    private const val KEY_SKIPPED = "keepalive_skipped"

    /// True when the system already lets Bulbul run in the background.
    fun isExempt(context: Context): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /// The person chose "Not now" (or backed out). Not asked again automatically.
    fun skipped(context: Context): Boolean = prefs(context).getBoolean(KEY_SKIPPED, false)

    fun markSkipped(context: Context) {
        prefs(context).edit().putBoolean(KEY_SKIPPED, true).apply()
    }

    /// Nothing left to ask: already exempt, or the person said not now.
    fun settled(context: Context): Boolean = isExempt(context) || skipped(context)

    /// Xiaomi, Redmi and POCO phones (MIUI / HyperOS) keep a separate Autostart list.
    fun hasAutostartList(): Boolean {
        val m = Build.MANUFACTURER.lowercase()
        return m.contains("xiaomi") || m.contains("redmi") || m.contains("poco")
    }

    /// Opens Bulbul's own battery page straight away ("App battery usage", where
    /// "Allow background usage" leads to Optimised / Unrestricted). Needs no special
    /// permission. Falls back to Bulbul's App info page, then to the system
    /// battery-optimisation list, on phones that do not have that page.
    fun openBatterySettings(context: Context) {
        val pkg = context.packageName
        val attempts = listOf(
            Intent("android.settings.VIEW_ADVANCED_POWER_USAGE_DETAIL", Uri.parse("package:$pkg")),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg")),
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
        )
        launchFirst(context, attempts)
    }

    /// Opens Xiaomi's Autostart list; falls back to Bulbul's app settings page.
    fun openAutostart(context: Context) {
        val attempts = listOf(
            Intent().setComponent(
                ComponentName(
                    "com.miui.securitycenter",
                    "com.miui.permcenter.autostart.AutoStartManagementActivity",
                ),
            ),
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")),
        )
        launchFirst(context, attempts)
    }

    private fun launchFirst(context: Context, attempts: List<Intent>) {
        for (intent in attempts) {
            try {
                context.startActivity(intent)
                return
            } catch (e: ActivityNotFoundException) {
                Log.d(TAG, "no handler for ${intent.action ?: intent.component}")
            } catch (e: SecurityException) {
                Log.d(TAG, "blocked: ${intent.action ?: intent.component}")
            }
        }
    }
}
