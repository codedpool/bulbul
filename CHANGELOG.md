# Changelog

All notable changes to Bulbul are tracked here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.3.0] — 2026-12-25

### Added

- **Command mode** — a second hold-to-talk hotkey (default Alt+Win on Windows, Option+Command on macOS, Shift+Alt+C on Linux, plus an optional mouse button; Bulbul asks before swapping if you pick a hotkey that dictation already holds) for speaking an instruction instead of dictating. With text selected, your instruction is applied to it and the result replaces it ("make this friendlier", "translate to Hindi"); with nothing selected, it does what you ask at the cursor ("write a short email asking for Friday off"). Your selection is only replaced once a result arrives. On Android, double-tap the bubble to start a command and tap once to run it. Uses whichever model handles cleanup and transforms.
- **On-device transcription** — download a speech model once and dictate without the internet. On desktop, pick from nine models (Moonshine tiny, Parakeet TDT 110M and 0.6B v2, Whisper tiny, base, small and large-v3 turbo, Qwen3-ASR 0.6B, Omnilingual ASR 300M). On Android, four models that run faster than real time on a mid-range phone: Moonshine tiny, Parakeet 110M, Whisper tiny and Whisper base. Pick one during setup or under Settings → Providers. Downloads resume if interrupted, are checked against published hashes, and check free disk space first. Models run in a separate small program, so a crash there can't take Bulbul down.
- **Use your own server for transcription and cleanup** — point Bulbul at any OpenAI-compatible server (Ollama, whisper.cpp, LM Studio, or a cloud provider) from the same dialog. Keys are never sent over plain http outside your own network.
- **Other cloud providers, picked from a list.** For transcription: OpenAI, Deepgram, Google Gemini, Mistral, Together AI and Fireworks AI. For cleanup: OpenAI, Claude, Gemini, Mistral, OpenRouter and others, or type in any OpenAI-compatible address.
- **Fix grammar.** A switch in Clean mode that also corrects plainly wrong grammar, in whichever language you speak. It never translates and never finishes a sentence for you. Off by default. Works on Android too.
- **Themed icons.** Small clay icons across the app, on by default. Prefer plain ones? Switch them off in Settings → General → Look and feel.
- **Retry on Groq** — if another provider fails during transcription or cleanup and you have a Groq key, that dictation is retried on Groq and you're told. Switch it off in the provider dialog.
- **Add your own on-device model** from a folder of sherpa-onnx files (advanced), and choose how long an idle model stays in memory.
- **All lowercase.** Everything Bulbul types comes out in small letters, with no capitals, whatever the cleanup mode. Switch it in Settings → General → Dictation, or from the strip on the right edge of the window. Works on Android too.
- **Also copy to clipboard, now on Windows, macOS and Linux.** Keep every dictation, command and transform on the clipboard, so it is one paste away if it landed in the wrong place. Off by default: Bulbul puts back whatever you had copied. Switch it in Settings → General → Dictation. (Thanks to @marquitoeldulce, #11.)
- **Choose the buttons on the pill.** Turn off the language, scratchpad and hide buttons that appear beside the pill when you hover it (Settings → General → Look and feel).
- **Polish can be a modifier-only hotkey.** The polish hotkey no longer needs a letter key, so on Windows and macOS it can be a short chord like Shift+Win, the way dictation and Command mode already could.
- **Write to the developer from Settings.** The same message dialog as the note button beside Sponsor, now also in Settings → About → Help and support.
- **A Hinglish language option** — everything romanized in Latin script instead of Devanagari. It sits beside Auto-detect, English, Hindi and the other languages, and is one hover away on the pill.

### Changed

- **A new setup on every system.** Each step now has its own illustration and fits the screen without scrolling. On macOS it also has its own microphone step. (Thanks to @Pskuntal1248, #9.)
- **Android setup keeps Bulbul running.** It now walks you through your phone's battery setting, and Autostart on Xiaomi, Redmi and POCO phones, so the bubble doesn't disappear after a while. Setup also explains what the Accessibility service is used for before asking you to switch it on.
- **Android has a new look**, with one Providers screen, shorter settings, and a banner that tells you if the Accessibility service has stopped.
- **Polish hotkey default is now Shift+Win** on Windows, Option+X on macOS and Shift+Alt+Z on Linux, instead of Shift+Alt+P. Setups that already have a polish hotkey keep it. Holding Shift together with Ctrl+Win no longer starts dictation, because that is ambiguous with Shift+Win.
- **Quick switches moved to a strip on the right edge.** Tap to talk, Mouse mode, Open at startup and Hide tray icon used to sit at the bottom of the sidebar. They are now icons on a thin strip at the right of the window that opens on hover, and it never opens by itself.
- **Settings is reorganised into tabs.** General is split into Dictation, Look and feel, About you and Startup and tray; About into Updates and setup and Help and support; Tap to talk and Mouse mode sit under Hotkeys; the Account pane is merged into Providers. Cleanup mode now shows what each mode does to a sentence, and Privacy shows a live summary of where your audio and text go. Every button in About lines up in one aligned column.
- **A new look for Home, Insights, Style, Transforms, Dictionary, Snippets and Scratchpad.** Flat pages that fit the default window without scrolling. Style shows the same sentence in each tone, Transforms shows its shortcuts as keys, and on the dark theme the wordmark and your name are gold. Dialogs match.
- **Insights, Corrections** now opens each correction to its full text with a word-by-word view of what changed, and the Your voice tab is laid out in two columns so it fits.
- **Home's greeting line** describes where your audio and text go with your current setup, instead of fixed text, and the streak card says what to do next.
- **Dictating while Bulbul is in front** now types into whichever text field has focus (a snippet, a dictionary word, a search box). Before, only the in-app Scratchpad accepted it, and everywhere else the text was dropped.
- **Cleanup and Command mode never write em dashes or en dashes.** They use a comma, full stop or plain hyphen instead.
- Groq stays the default. Existing setups are untouched.
- Hindi dictation is now always written in Devanagari, correcting the cases where Whisper used to render it in Urdu. Auto-detect resolves the same Hindi/Urdu speech to Hinglish (Latin script) instead, so switching between English and Hindi mid-sentence stays seamless.

### Removed

- **The "Top X%" speed ranking in Insights.** It came from fixed guesses rather than real data about other people, so it is gone. Your own words per minute stays.
- **The "default transform" choice in Transforms.** It did nothing.

### Fixed

- **Your words no longer appear in the app's own log output** on Windows, macOS and Linux. Dictations, commands, transforms and corrections were written there for debugging, and some Linux systems keep that output in the system journal. Bulbul now logs only lengths and timings. Nothing was ever sent anywhere. Android has worked this way since 1.2.4.
- **Mixed Hindi and English is no longer translated.** Cleanup keeps each half of the sentence in the language you said it in.
- **Android: setup and the bubble work properly on tablets**, and the bubble shows up more reliably when you tap into a text field.
- **Linux AppImage: the icon now shows in file managers and AppImage installers**, and the app can be started by a different user than the one who opened the AppImage.
- **macOS: the microphone is reopened when the input device changes**, and a denied microphone permission is reported instead of recording silence.
- **macOS: the dashboard can be dragged by its header**, and the listening pill follows the screen you are dictating on.
- **The empty Scratchpad and the Dictation settings pane no longer scroll** when everything fits.

## [1.2.4] — 2026-11-25

Android, Google Play only. Desktop and the GitHub release stay on 1.2.3.

### Changed

- **Accessibility disclosure** — before Bulbul sends you to Android's Accessibility settings, it now explains what the service does and what is and isn't sent anywhere, and asks you to agree. You can say no and keep using the app; it offers the step again from the banner whenever you want it.
- The Accessibility service is no longer declared as an accessibility tool, because Bulbul is a general dictation app. Its description in Android settings now says exactly what it does.

### Fixed

- Android no longer writes the text you dictated or corrected into the device log.

## [1.2.3] — 2026-11-24

### Added

- **Write to me** — a note button beside Sponsor lets you send the developer a message with your name, and your email only if you choose to share it. It works on desktop and Android and does not depend on the analytics setting.
- **A Sponsor button** in the app, and on the About page next to the other support buttons, plus GitHub funding links.
- **Android bubble states** — the bubble's border now shows what Bulbul is doing: a red pulse while recording, an amber sweep while processing, a green flash when the text lands, and a solid red border with a retry arrow when it failed.
- **Retry a failed dictation on Android** — tap the red bubble to send the same recording again without speaking twice.
- **Also copy to clipboard on Android** — every dictation can be copied too, with a short "Copied" toast, so it is one paste away if it landed in the wrong place. Off by default; switch it on in Settings.

### Fixed

- **Linux: Mouse mode could freeze the pointer.** The device grab now fails safe and always lets go.
- **Linux (X11): middle-click no longer also pastes your last selection** while Mouse mode owns that button.

### Changed

- **Android no longer saves failed recordings to disk.** The audio for a retry is held in memory only and is dropped after about ten seconds, when you start another recording, or when the service stops. Recordings saved by earlier versions are removed.
- **Analytics are sent through bulbultypes.xyz** instead of straight to the database, where every event is validated and rate-limited. The app no longer contains a database key. Analytics remain optional and anonymous.

## [1.2.2] — 2026-09-26

### Added

- **Tap to talk** — a new dictation mode where one press starts recording and the next stops it, instead of holding the hotkey the whole time.
- **Mouse mode** — bind a mouse button (middle-click by default) to start and stop dictation, independent of your keyboard hotkey.
- **Pill position** — pin the desktop overlay to the bottom or either side of the screen instead of always centering it.
- **Delete a dictation** from Home's recent activity list, on both desktop and Android.
- **Corrections memory on Android** — Bulbul now learns from the fixes you make by hand after dictating, the same way desktop does; those fixes show up in Insights and get suggested as Dictionary entries.
- **Photographic banners** on Home, Insights, Scratchpad, Transforms, Dictionary, Snippets, and Style, replacing the plain highlight card.
- **A guided, 10-screen setup wizard on Android** — walks through each permission with a real preview, a guided "try dictating" screen, an overlay size/opacity/position tuner, and language/API key setup, all before you land on the dashboard for the first time.

### Improved

- **Insights on Android now actually computes your catchphrase, most-used word, most-corrected word, and peak dictation time/app** instead of always showing "not enough data yet."
- **The Android Groq connection retries automatically** on a rate limit instead of failing outright, and self-heals if your saved cleanup model has since been retired by Groq.
- **Style's very-casual tone is more reliable** on both platforms — removed a contradiction in the instructions sent to the cleanup model that was fighting itself.
- **Settings feel snappier on Android** — changes apply immediately instead of waiting on the save to finish.
- **Scratchpad on Android** opens on the note list instead of jumping straight into the last note you had open.
- **The Android bottom navigation bar now sizes itself to your phone's actual gesture or 3-button navigation** instead of guessing — no more wasted gap on gesture nav, no more overlap on 3-button nav.
- **Editing a transform on Android** now opens a full-screen view instead of a small card the keyboard could cover.
- **Bulbul idles lighter on memory** on Windows — the overlay, dashboard, and scratchpad windows release memory back to the system while inactive and reclaim it instantly when needed.
- **Cleanup model selection keeps up with Groq automatically** — a background check cross-references the cached model list against what Groq currently supports, trimming any model Groq has since dropped.
- **Desktop updates finish themselves** — verified updates download quietly, survive a shutdown, and install the next time Bulbul starts. You can still install one immediately.

### Fixed

- **AI cleanup no longer needlessly falls back to a backup model** on an ordinary-length dictation — a missing request limit was letting Groq apply its own, much lower, default cap.
- **"Hide tray icon" survives a Windows restart.**

## [1.2.1] — 2026-09-12

A stability and Android-polish release, plus a permanent fix for how Bulbul keeps up with changes on Groq's side.

### Improved

- **Cleanup keeps up with Groq automatically** — the model order Bulbul uses for AI cleanup is now fetched from a small remote config in the background and cached locally, so a future change to Groq's available models no longer needs a new version of Bulbul to keep working smoothly. The default cleanup model is also updated to Qwen3.8 (Groq retired the previous Qwen3.6).
- **Android permission setup, one step at a time** — the first-run permission screen now walks Microphone, Display over other apps, and Accessibility one at a time instead of all three at once, and if a permission is later revoked, only asks again for whichever one is actually missing.
- **The floating bubble stays where you put it** — a stale internal size check was wrongly treating a validly placed bubble as off-screen and quietly resetting it to the default corner.
- **Cleaner Android taps** — removed the gray highlight box that flashed on every tap, most visible on the bottom navigation, replacing it with a proper pressed state.
- **Onboarding and the dashboard no longer sit under the 3-button navigation bar** on Android devices that use it instead of gestures.
- **Bulbul now shows up under the right category** in Android's app drawer and Settings, instead of "Others."
- **Android's "Check for updates" now opens the Play Store** instead of checking GitHub releases.
- **"Hide tray icon" actually stays hidden** across a restart on Windows.
- **The overlay pill is lighter on system resources while idle** — it no longer keeps redrawing itself continuously, and is restyled as a slimmer, quieter capsule.

## [1.2.0] — 2026-08-15

**The public launch.** Resilience + reach: cleanup and transcription now survive a model being retired or rate-limited by rotating through backups, the cleanup prompt is leaner (more dictations per day), and Android gains the same AI cleanup the desktop has. Includes everything in the cross-platform 1.1.x line.

### Added

- **Full AI cleanup on Android** — the mobile app now runs the same cleanup pass as desktop, driven by the Cleanup-mode dropdown (Raw / Clean / Polished). Android previously injected near-raw transcription; it now removes fillers, fixes punctuation, resolves self-corrections, handles bullet lists, and adapts tone per app — matching the desktop output.

### Improved

- **Cleanup survives model changes** — the cleanup step rotates through a chain of models (Qwen3 → GPT-OSS 20B → GPT-OSS 120B, then the raw transcript as a floor) instead of depending on a single one. If a model is rate-limited or retired, your dictation still gets cleaned instead of breaking. Text transforms and the Android cleanup get the same fallthrough.
- **Speech-to-text fallback** — transcription falls back from Whisper Large v3 Turbo to Whisper Large v3 if the primary is unavailable.
- **More dictations per day** — the cleanup prompt was trimmed substantially (roughly 1.8× the daily dictation budget on Groq's free tier) with no drop in cleanup quality.
- **Simpler Settings** — the cleanup-model picker is gone; Bulbul picks the model automatically, with the fallback chain behind it.
- **Insights heatmap** — the streak card no longer leaves an empty gap between the grid and its legend.

### Changed

- **"Personalize cleanup from past dictations" now defaults to off** on every platform — opt in when you want it.

## [1.1.1] — 2026-08-08

A cross-platform polish release ahead of the public launch. Everything from the cross-platform 1.1.0, plus editable transform hotkeys, accurate per-app names on every desktop, reliable Android auto-updates, and a round of window-chrome and install polish.

### Added

- **Customizable transform hotkeys** — rebind any transform's slot shortcut from its editor: click **Hotkey**, press your combo, done. A custom binding takes over only when it's a valid, registrable combo; anything empty or unusable falls back to the default (`Alt`/`⌘`+`1`…`9`), so every slot always has a working key. (Desktop only — the recorder is hidden on Android, which runs transforms from the text-selection popup.)

### Improved

- **Accurate per-app names everywhere** — the dashboard history and per-app Style now show the real application name (VS Code, WhatsApp, Firefox, Slack…) instead of a raw executable name or bundle identifier. Windows reads the executable's product name, macOS uses the app's localized name, and Linux (X11) reads the active window's class. *(On a GNOME Wayland session, Linux app detection is unavailable — GNOME restricts window introspection for unprivileged apps — so per-app hints degrade gracefully there; an X11/Xorg session restores them.)*
- **Reliable Android auto-updates** — release APKs are signed in CI with Bulbul's own keystore, giving a stable signing identity so the app updates itself across releases without a reinstall.
- **Steadier macOS window chrome** — native **maximize** is back, the sidebar and theme toggles float to the corners and stay put across collapse and maximize, and the content clears the traffic-light buttons instead of overlapping them.
- **Tidier desktop dashboard** — content sits in a rounded surface that clears the window controls on Windows and Linux, and reaching the top or bottom of a list no longer rubber-bands the whole window.
- **Smoother Linux install on Fedora / openSUSE** — the one-line installer installs reliably on `dnf`-based distros.
- **Clearer Windows first run** — if Windows Defender false-flags the unsigned installer, it now explains that it's a known false positive and how to allow it, instead of a bare error.
- **Onboarding** — the "how to get a Groq API key" step plays a short video walkthrough.
- **More reliable Windows hotkey** — the modifier-only hotkeys (Ctrl+Win, Alt+Win) use a low-level keyboard hook that Windows could quietly drop after background power-throttling, a screen lock, or sleep/resume — silently killing hold-to-talk until you restarted Bulbul. Bulbul now keeps the hook alive (opting out of power throttling) and re-asserts it on a watchdog, so it recovers on its own within seconds instead of staying dead. And if something blocks the hook outright (some security software does), it now shows a banner instead of failing silently — with a one-tap switch to a key-based shortcut, which isn't affected.
- **In-app dictation on updated Windows** — a recent Windows WebView2 update stopped routing the modifier-only hotkeys (Ctrl+Win, Alt+Win) to Bulbul's global hook while Bulbul's *own* window had focus, so the setup-wizard hotkey test and in-app scratchpad dictation stopped responding (dictation into every other app was unaffected). Bulbul now detects the chord in the window itself and drives the dictation directly, so those work again.
- **Smoother onboarding** — the "Pick your dictation hotkey" step now fits the window so the live test box stays in view (no scrolling), and double-clicking the setup wizard no longer maximizes it into a state with no way back.

### Contributors

- [@Pskuntal1248](https://github.com/Pskuntal1248) (Parth singh) — macOS window-chrome polish: re-enabling native maximize (main window only, keeping the scratchpad guarded), relocating the sidebar and theme toggles to floating corner buttons that survive collapse and maximize, native fullscreen detection, and scroll-bounce containment. Verified on real Mac hardware. ([#3](https://github.com/codedpool/bulbul/pull/3))

## [1.1.0] — 2026-07-18

One codebase, four platforms: this release brings Bulbul to **macOS**, **Linux**, and **Android**, alongside the existing Windows app — with a round of cross-platform audio-quality and Linux polish on top.

### Added

- **macOS support** — full hold-to-talk dictation on macOS 11+, including modifier-chord hotkeys (⌃⌘, ⌥⌘, ⌃⇧Space), retina-aware menu-bar tray icon with template-image dark-mode tinting, native NSPasteboard paste with transient/concealed markers (so clipboard managers skip the entry), AppleScript-driven Cmd+V keystroke through System Events (more reliable across macOS versions than CGEvent posting, especially on Tahoe), TIS/UCKeyTranslate-aware modifier polling, AXIsProcessTrusted accessibility-permission detection, AVFoundation mic-permission status check + programmatic request, NSAppleEventsUsageDescription declared, ad-hoc signing with hardened-runtime entitlement. Native window chrome with a floating sidebar toggle next to the traffic lights. Universal binary covers Apple Silicon + Intel.
- **Linux support** — hold-to-talk dictation on X11 and Wayland. Hotkeys read `/dev/input` directly (evdev) for instant, compositor-independent hold-to-talk, with the GNOME/KDE shortcut portal and X11 grabs as fallbacks; typing goes through a kernel `uinput` virtual keyboard (the path GNOME can't block), falling back to the RemoteDesktop portal and `wl-clipboard` paste. The `.deb` and `.rpm` grant `uinput`/evdev access on install via a udev `uaccess` rule — so hold-to-talk and typing work immediately, with no logout/login (`.AppImage` is also provided for other distros). A dashboard banner reports the live session's hotkey/paste capabilities.
- **Android support** — Bulbul on phones (arm64 APK). A floating bubble appears whenever the keyboard does; hold or tap it to dictate into any app, with the transcript injected directly into the focused field via the accessibility service (no clipboard round-trip, no paste toast). Includes: native first-run permission walker + in-app onboarding wizard, dictionary corrections and snippet expansion applied to every dictation, per-app detection with history badges and a per-app Style pass (beta), text-selection transforms via the system popup toolbar, in-app scratchpad dictation, drag-to-snooze for the bubble (with resume in Settings), bubble opacity/size controls, opt-in anonymous telemetry, and dark/light theming that follows the in-app theme.
- **Mac-aware onboarding wizard** — Permissions step inserted between Welcome and API key (Microphone + Accessibility cards, both polled every 1.5s for live status), hotkey-preset labels rendered with native ⌃⌥⇧⌘ glyphs, "Quit & Relaunch" button on the Accessibility card for cases where the OS doesn't refresh TCC trust mid-process.
- **Visible rejection feedback** — when the dictation pipeline drops a take (too short, silence-induced hallucination), the overlay pill now briefly turns amber with a short label ("Too short — try again" / "No audio — check mic") instead of silently shrinking. Same diagnostic visibility applies to the dashboard: every transcript Whisper returns is persisted to history, including hallucination-filter drops, so users can see exactly what was heard regardless of injection outcome.
- **In-app usage guides** — dismissible "How to dictate" and "How transforms work" cards on the Home and Transforms pages (they return on relaunch), plus platform-aware copy across the app (hotkey wording on desktop, bubble wording on Android).

### Improved

- **Consistent transcription on every platform** — the same microphone used to sound better on Windows (which silently pre-cleans mic input) than on Linux/macOS/Android. Bulbul now cleans it itself: on desktop, an 80 Hz high-pass strips rumble and a loudness-target auto-gain lifts quiet or uneven speech (bounded so it never clips); on Android, capture uses the speech-recognition source plus the phone's noise-suppression and auto-gain, with a software backstop.
- **Reliable typing on Linux X11** — text injects into other apps through the kernel `uinput` virtual keyboard, and highlighted-text transforms read the X11 PRIMARY selection directly.
- **Robust overlay on Linux** — the pill survives X11 window managers that re-place it and paints transparent from the first frame; the native WebKitGTK tooltip no longer doubles up with Bulbul's themed one. The onboarding test box and scratchpad transforms are solid on Linux too.
- **Session-aware Linux banner** — reports the live session's hotkey/paste status and only prompts for the GNOME tray extension when a tray isn't already present.
- **Platform-native hotkey labels** — transform-slot chips show ⌘ on macOS and Super on Linux instead of the Windows-key glyph.
- **Self-healing autostart (desktop)** — "start on login" persists your intent and reconciles it on every launch, so it survives an OS update or anything that drops the registry/login entry.
- **Fedora / openSUSE first-run parity** — the `.rpm` ships the same input-access post-install scriptlet as the `.deb`, and `install.sh` routes rpm-based distros to it, so hold-to-talk and typing work there with no logout/login.
- **Steady macOS window chrome** — the sidebar toggle and traffic-light buttons stay put when maximized or in fullscreen, plus a Reset-permission escape hatch for a stale Accessibility grant.
- **Resilient Android permissions** — recovers from missing or revoked permissions (re-checks on resume), matches the accessibility service by component identity, and pauses in password fields.
- **Android self-update** — checks GitHub Releases and updates itself, matching the desktop flow.

### Contributors

- [@Pskuntal1248](https://github.com/Pskuntal1248) (Parth singh) — macOS paste-keystroke hardening (switching the Cmd+V path from CGEvent to AppleScript via System Events, which delivers reliably on macOS Tahoe where the CGEvent path could silently no-op) and per-platform transform-slot bindings (Cmd+1..9 on macOS in place of Alt+1..9, which on Mac would globally capture the special-character chords ¡™£¢∞§¶•ª). Verified end-to-end on real Tahoe hardware. ([#1](https://github.com/codedpool/bulbul/pull/1))

## [1.0.1] — 2026-07-02

### Added

- **Optional display name** — captured on the onboarding Welcome step (a single optional first-name field) and editable later in Settings → Personalization. Used to greet the user on the Home page (*"Welcome back, Roman"*) and to sign Compose drafts with their actual name instead of the model's `[Your Name]` placeholder. Stays in the local config file; never sent to any backend.
- **Compose transform** — a new default transform that turns a dictated brief into a full draft (letter, email, message, memo). Adapts greeting / sign-off / tone to the format implied by the brief. Companion to **Polish**, which is now strictly for refining wording.
- **Binding-failure banner on Transforms** — when one or more `Alt+N` transform shortcuts can't be registered (another app owns the combo, group-policy lock, etc.), a clear banner at the top of the Transforms page lists each failed shortcut with a human-readable reason — no more silent red chips that only explain themselves on hover.
- **Hide tray icon** option (sidebar footer toggle, mirrored in Settings → Startup) — Bulbul keeps running in the background and the hotkey still works, but the system-tray icon disappears and the dictation pill is shown only during an active dictation. Re-launching Bulbul from the Start menu focuses the existing window (via the single-instance plugin) so the dashboard is recoverable
- **Onboarding language step** — new wizard step between API key and hotkey, with locale-aware default: `hi-*` and `ur-*` system locales pre-select Hindi / Hinglish, `en-*` pre-selects English, anything else opens a themed scrollable picker covering the full ISO list
- **Hold-and-release animation** in the wizard's hotkey step — six visual states (idle / listening / processing / done / too_short / silent / error) driven by the same `bulbul-status` events as the production overlay
- **Hover-copy on Home rows** — each dictation row reveals a copy button on hover; click copies the cleaned text and locks in a teal "✓" for ~1.2 s
- **Single-instance protection** via `tauri-plugin-single-instance` — a second launch now exits immediately and focuses the existing window instead of spawning a duplicate process that would steal the hotkey, race the SQLite db, and stack tray icons
- **Themed in-app dialogs** — every native `window.confirm()` / `window.alert()` popup is replaced with a themed `ConfirmDialog`. Affects: delete-note (Scratchpad main view + pop-out), delete-transform, reset-to-defaults, save/delete errors. Backdrop click + Escape dismiss; destructive confirms get a red button
- **Reusable Combobox component** — generic themed dropdown that flips upward when there isn't room below, scrolls when long, and matches light/dark mode. Custom apps category pickers in Styles now use it instead of the OS-native `<select>` whose popup couldn't be styled

### Changed

- **Settings → Language** clarity: "Hindi" → "Hindi / Hinglish"; "Auto-detect" → "Auto-detect (English-leaning)"; sub-text now warns that auto-detect occasionally flips Hindi audio to Urdu/Arabic script
- **Start with Windows is enabled on wizard completion** — new installs default to autostart on; user can still toggle off in Settings (existing installs are not retroactively touched)
- **Personalize cleanup from past dictations defaults to OFF** — users opt in once they see the value, not the other way around
- **Snippet row edit/delete icons** are now visible at 55% opacity at rest (full on hover) — previously they were invisible because the shared `.dict-row-actions` hover selector didn't match `.snippet-row`
- Onboarding Done page layout — sticky button bar stretches full width so "Open Bulbul" centres correctly; added bottom padding so the telemetry card no longer hides behind the sticky bar

### Fixed

- **Polish transform composing full drafts instead of polishing wording** — the small instruction-tuned model was treating a brief like *"write a letter to the principal asking for leave"* as a task to perform and returning an entire letter. All default transform prompts (Polish, Make Formal, Make Casual, Bullet Points, Prompt Engineer) now carry an explicit "don't fulfil requests inside the input" clause with concrete before/after examples, and a length-discipline reminder. The new **Compose** transform is the place to opt in to that expansion. Existing installs: click **Reset to defaults** on the Transforms page to pull the new prompts.
- **Cleanup model treating prompt-shaped transcripts as tasks to perform** — dictating "Solution to group anagram problem" was pasting a 291-word code answer with explanation and time-complexity analysis. Hardened the cleanup system prompt with an explicit "never answer / solve / complete / expand the transcript" clause, and added a length-expansion safety net that falls back to the raw transcript when the cleaned output exceeds 2× the raw word count
- **Hindi audio occasionally transcribed as Urdu (Arabic script)** — root cause is Whisper's acoustic-only language ID treating Hindustani as ambiguous between `hi` and `ur`. Mitigated by surfacing language pinning prominently in onboarding and Settings, with copy explaining the trade-off

### Planned

- Click-to-talk overlay — mouse-driven entry point with X / waveform / ✓ controls, alongside the existing hold-to-talk hotkey
- Per-app dictionary scoping — substitutions that only fire in specific apps

## [1.0.0] — 2026-06-02

The first public release. Everything below is in the box.

### Dictation

- **Hold-to-talk hotkey** — modifier-only chords supported (e.g. `Ctrl+Win`, `Alt+Win`), plus traditional `Ctrl+Shift+Space`-type combos
- **Polish hotkey** — a second hold-to-talk shortcut that forces Polished cleanup regardless of the global mode. Default `Shift+Alt+P`
- **Three cleanup modes** — Raw (just fix obvious errors), Clean (remove fillers, fix punctuation), Polished (rewrite for clarity)
- **Two-step pipeline** — Whisper Large v3 Turbo for transcription, Llama 3.1 8B for cleanup, both via Groq
- **Multi-language** — 23 languages supported, including Hindi (Devanagari and romanized Hinglish); auto-detect by default
- **Silence detection** — clips below -55 dBFS are dropped to avoid Whisper's "thank you" hallucination
- **Rate-limit aware** — backoff with user-visible "Rate limited · Ns" indicator instead of silent hang

### Personalization

- **Per-app style** — pick Formal / Casual / Very Casual per app category (Personal / Work / Email / Other); the cleanup model adapts tone and punctuation
- **Custom app overrides** — map specific executables (e.g. `Cursor.exe`) to a category, overriding the built-in mappings
- **Venue hint** — the cleanup model is told which app the text will be pasted into (e.g. "Windows Terminal", "Outlook"), so formatting adapts
- **Bullet-list detection** — speak an enumeration ("first ... second ... third ..."), get a markdown bullet list
- **Personalization few-shot** — the cleanup model sees up to 3 of your recent dictations in the same app + mode, so it matches your historical style
- **Dictionary** — word substitutions applied after cleanup; case-sensitive or not; per-entry hit counts
- **Snippets** — triggers that expand to longer text (e.g. "my email" → real email)
- **Transforms** — custom rewrite prompts bound to `Alt+1` through `Alt+9` (Polish, Make Formal, Translate, Bulletize, plus your own)
- **Correction memory** — when you edit what Bulbul typed, it remembers the correction pattern for next time (password fields skipped)

### UX

- **Always-on-top overlay** — a small pill at the bottom of the screen shows listening / processing / injecting state
- **Tray icon** — left-click opens Settings; right-click for Quit and update controls
- **First-run wizard** — guides through API key, hotkey, and a live dictation test with sample text
- **Scratchpad** — a standalone notes window with Transforms applied to selections
- **Insights** — usage stats, voice profile (most-used words, peak times, catchphrases), recent dictation history
- **Themes** — light / dark / system

### Distribution

- **Signed auto-update** — Bulbul polls GitHub Releases every 6 hours, silently downloads new versions, shows a banner when ready. Restart (or quit from the tray) to apply. Installers are signed with the maintainer's minisign key; downloads that don't verify are rejected
- **Open at startup** toggle — boots silently to the tray
- **Start with Windows** toggle — autostart via the registry

### Privacy

- **No Bulbul-owned server** — your audio goes to Groq with your key; everything else stays on your machine
- **Local SQLite** — dictation history, dictionary, snippets, transforms, notes all in `%APPDATA%\Bulbul\bulbul.db`
- **Anonymous usage telemetry** — opt-out — counts, durations, error categories, mode and language. Never your transcripts, audio, dictionary, or the foreground app name. Toggleable in Settings → Privacy

[Unreleased]: https://github.com/codedpool/bulbul/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/codedpool/bulbul/releases/tag/v1.3.0
[1.2.3]: https://github.com/codedpool/bulbul/releases/tag/v1.2.3
[1.2.2]: https://github.com/codedpool/bulbul/releases/tag/v1.2.2
[1.2.1]: https://github.com/codedpool/bulbul/releases/tag/v1.2.1
[1.2.0]: https://github.com/codedpool/bulbul/releases/tag/v1.2.0
[1.1.1]: https://github.com/codedpool/bulbul/releases/tag/v1.1.1
[1.1.0]: https://github.com/codedpool/bulbul/releases/tag/v1.1.0
[1.0.1]: https://github.com/codedpool/bulbul/releases/tag/v1.0.1
[1.0.0]: https://github.com/codedpool/bulbul/releases/tag/v1.0.0
