// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

use anyhow::{anyhow, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig};
use parking_lot::Mutex;
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

/// Shared state between the cpal input callback and the orchestrator.
/// The callback always fires while the stream is playing, but only
/// pushes samples when `recording` is set — that way starting and
/// stopping a dictation is just a flag flip plus a fast WASAPI
/// `Start`/`Stop`, with no per-press device re-open.
struct SessionState {
    recording: AtomicBool,
    samples: Mutex<Vec<i16>>,
    /// When the first buffer of the current recording arrived, as
    /// nanoseconds past `epoch()` plus one (0 = none yet). Lets `finish`
    /// compare frames received against the wall clock without counting
    /// device start-up time, which on Bluetooth headsets can be a second.
    first_callback_ns: AtomicU64,
    #[cfg(target_os = "macos")]
    mac: MacCaptureState,
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct MacCaptureState {
    level: std::sync::atomic::AtomicU32,
    interrupted: AtomicBool,
}

impl SessionState {
    fn note_callback(&self) {
        if self.first_callback_ns.load(Ordering::Relaxed) == 0 {
            let ns = epoch().elapsed().as_nanos() as u64 + 1;
            let _ = self
                .first_callback_ns
                .compare_exchange(0, ns, Ordering::Relaxed, Ordering::Relaxed);
        }
    }

    #[cfg(target_os = "macos")]
    fn capture<T: Copy>(&self, data: &[T], to_pcm: impl Fn(T) -> i16) {
        let pcm = data.iter().copied().map(to_pcm);
        if data.is_empty() {
            return;
        }
        if !self.recording.load(Ordering::Acquire) {
            let peak = pcm.map(i16::unsigned_abs).max().unwrap_or(0);
            self.mac.level.fetch_max(u32::from(peak), Ordering::Relaxed);
            return;
        }
        let mut samples = self.samples.lock();
        if self.recording.load(Ordering::Acquire) {
            self.note_callback();
            samples.extend(pcm);
        }
    }
}

fn epoch() -> Instant {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    *EPOCH.get_or_init(Instant::now)
}

/// Module-singleton persistent audio. Built once on first use (or at
/// startup via `prewarm`); the stream stays alive for the lifetime of
/// the process. Between dictations the stream is paused, so the
/// Windows microphone-in-use indicator should only show while a
/// recording is actually in flight.
struct PersistentAudio {
    stream: Stream,
    state: Arc<SessionState>,
    device_name: String,
    sample_rate: u32,
    channels: u16,
    /// Whether the OS had granted microphone access when the stream was
    /// opened. macOS delivers silence, not an error, to a stream opened
    /// before the grant, so such a stream is reopened once access arrives.
    #[cfg(target_os = "macos")]
    mic_access: bool,
    #[cfg(target_os = "macos")]
    testing: bool,
}

/// What identifies an input setup: device name, sample rate, channel count.
#[cfg(target_os = "macos")]
type InputSig = (String, u32, u16);

#[cfg(target_os = "macos")]
impl PersistentAudio {
    fn signature(&self) -> InputSig {
        (self.device_name.clone(), self.sample_rate, self.channels)
    }
}

// SAFETY: cpal's Windows (WASAPI) Stream is internally thread-safe — the
// audio callback runs on a system audio thread, and play/pause are
// COM-protected. Holding it behind a Mutex<Option<...>> gives us
// exclusive access on the control side. We need the manual Send impl
// because cpal::Stream is platform-conditionally Send and the type
// system can't see the cfg.
unsafe impl Send for PersistentAudio {}

static PERSISTENT: OnceLock<Mutex<Option<PersistentAudio>>> = OnceLock::new();

fn slot() -> &'static Mutex<Option<PersistentAudio>> {
    PERSISTENT.get_or_init(|| Mutex::new(None))
}

/// Pre-warm the audio stream during app startup so the first dictation
/// doesn't pay the WASAPI initialisation tax (~300–700 ms on observed
/// hardware). Idempotent. Failures are logged but not fatal — we'll
/// retry lazily on the first press.
pub fn prewarm() {
    let t0 = Instant::now();
    match ensure_built() {
        Ok(_) => tracing::info!(
            "audio prewarm complete in {}ms",
            t0.elapsed().as_millis()
        ),
        Err(e) => tracing::warn!("audio prewarm failed (will retry on first press): {e:#}"),
    }
    #[cfg(target_os = "macos")]
    spawn_input_watch();
}

fn ensure_built() -> Result<()> {
    let mut g = slot().lock();
    if g.is_some() {
        return Ok(());
    }
    *g = Some(PersistentAudio::build()?);
    Ok(())
}

/// Throw the persistent stream away so the next press builds a new one.
fn invalidate_stream(_state: &Arc<SessionState>, reason: &str) {
    let mut stream = slot().lock();
    #[cfg(target_os = "macos")]
    if !stream.as_ref().is_some_and(|pa| Arc::ptr_eq(&pa.state, _state)) {
        return;
    }
    if stream.take().is_some() {
        tracing::warn!("audio: dropping the input stream ({reason}); the next dictation reopens it");
    }
}

/// `ensure_built`, but on macOS first checks that the stream still matches
/// the machine. The stream is opened once at launch and bound to whatever
/// was selected then; CoreAudio keeps feeding it from that device (or from
/// nothing) after a headset connects, a USB mic is plugged in, a headset
/// switches profile and changes rate, or the user changes Sound settings,
/// so recordings come out silent or from the wrong source until the app
/// restarts. A denied microphone permission is reported outright because
/// macOS answers it with silence rather than an error.
fn ensure_fresh(slot: &mut Option<PersistentAudio>) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let status = microphone_status();
        if status == "denied" || status == "restricted" {
            slot.take();
            return Err(anyhow!(
                "Microphone access is {status} for Bulbul. Open System Settings > Privacy & Security > Microphone and turn Bulbul on."
            ));
        }
        let requested = input_signature();
        if slot.as_ref().is_some_and(|pa| {
            requested.as_ref() != Some(&pa.signature())
                || (status == "granted" && !pa.mic_access)
                || pa.state.mac.interrupted.load(Ordering::Acquire)
        }) {
            tracing::info!("audio: reopening input for {:?}", requested);
            slot.take();
        }
    }
    if slot.is_none() {
        *slot = Some(PersistentAudio::build()?);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
static INPUT_DEVICE: Mutex<String> = Mutex::new(String::new());

#[cfg(target_os = "macos")]
pub fn select_input(name: &str) {
    *INPUT_DEVICE.lock() = name.to_string();
}

#[cfg(target_os = "macos")]
fn selected_input(host: &cpal::Host) -> Option<cpal::Device> {
    let selected = INPUT_DEVICE.lock().clone();
    if !selected.is_empty() {
        let builtin = (selected == crate::config::BUILTIN_INPUT_DEVICE).then(mac_audio_transports);
        if let Ok(mut devices) = host.input_devices() {
            if let Some(device) = devices.find(|device| {
                device.name().is_ok_and(|name| match &builtin {
                    Some(transports) => transports.get(&name) == Some(&coreaudio_sys::kAudioDeviceTransportTypeBuiltIn),
                    None => name == selected,
                })
            }) {
                return Some(device);
            }
        }
    }
    host.default_input_device()
}

#[cfg(target_os = "macos")]
fn mac_audio_transports() -> std::collections::HashMap<String, u32> {
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};
    use coreaudio_sys::*;
    use std::mem::{size_of, size_of_val};
    use std::ptr::null;

    fn address(selector: u32) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster,
        }
    }

    let list = address(kAudioHardwarePropertyDevices);
    let mut size = 0;
    // CoreAudio fills only the initialized storage and updates the byte count.
    unsafe {
        if AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &list, 0, null(), &mut size) != 0 {
            return Default::default();
        }
        let mut ids = vec![0u32; size as usize / size_of::<u32>()];
        size = size_of_val(ids.as_slice()) as u32;
        if AudioObjectGetPropertyData(kAudioObjectSystemObject, &list, 0, null(), &mut size, ids.as_mut_ptr().cast()) != 0 {
            return Default::default();
        }
        ids.truncate(size as usize / size_of::<u32>());
        ids.into_iter().filter_map(|id| {
            let mut transport = 0u32;
            let mut size = size_of::<u32>() as u32;
            if AudioObjectGetPropertyData(id, &address(kAudioDevicePropertyTransportType), 0, null(), &mut size, (&mut transport as *mut u32).cast()) != 0
            {
                return None;
            }
            let mut name: CFStringRef = null();
            let mut size = size_of::<CFStringRef>() as u32;
            if AudioObjectGetPropertyData(id, &address(kAudioObjectPropertyName), 0, null(), &mut size, (&mut name as *mut CFStringRef).cast()) != 0
                || name.is_null()
            {
                return None;
            }
            Some((CFString::wrap_under_create_rule(name).to_string(), transport))
        }).collect()
    }
}

#[cfg(target_os = "macos")]
fn input_signature() -> Option<InputSig> {
    let device = selected_input(&cpal::default_host())?;
    let name = device.name().ok()?;
    let config = device.default_input_config().ok()?;
    Some((name, config.sample_rate().0, config.channels()))
}

#[cfg(target_os = "macos")]
fn input_connected(name: &str) -> bool {
    // A failed enumeration says nothing about the bound stream.
    name == "<unknown>" || cpal::default_host().input_devices().map_or(true, |mut devices| {
        devices.any(|device| device.name().ok().as_deref() == Some(name))
    })
}

#[cfg(target_os = "macos")]
#[derive(serde::Serialize)]
pub struct InputDevice {
    name: String,
    built_in: bool,
    virtual_device: bool,
}

#[cfg(target_os = "macos")]
pub fn input_devices() -> Result<Vec<InputDevice>> {
    use coreaudio_sys::{
        kAudioDeviceTransportTypeAggregate as AGGREGATE, kAudioDeviceTransportTypeBuiltIn as BUILT_IN,
        kAudioDeviceTransportTypeVirtual as VIRTUAL,
    };
    let mut names: Vec<_> = cpal::default_host().input_devices()?.filter_map(|d| d.name().ok()).collect();
    names.sort();
    names.dedup();
    let transports = mac_audio_transports();
    Ok(names.into_iter().map(|name| {
        let transport = transports.get(&name).copied();
        InputDevice {
            name,
            built_in: transport == Some(BUILT_IN),
            virtual_device: matches!(transport, Some(VIRTUAL | AGGREGATE)),
        }
    }).collect())
}

#[cfg(target_os = "macos")]
#[derive(serde::Serialize)]
pub struct InputStatus {
    active_device: Option<String>,
    testing: bool,
    level: f32,
}

#[cfg(target_os = "macos")]
pub fn input_status() -> InputStatus {
    let stream = slot().lock();
    let stream = stream.as_ref().filter(|pa| !pa.state.mac.interrupted.load(Ordering::Acquire));
    InputStatus {
        active_device: stream.map(|pa| pa.device_name.clone()),
        testing: stream.is_some_and(|pa| pa.testing),
        level: stream.map_or(0.0, |pa| {
            if pa.testing {
                pa.state.mac.level.swap(0, Ordering::Relaxed) as f32 / 32768.0
            } else {
                0.0
            }
        }),
    }
}

#[cfg(target_os = "macos")]
pub fn set_input_test(enabled: bool) -> Result<()> {
    let mut stream = slot().lock();
    if enabled {
        if stream.as_ref().is_some_and(|pa| pa.state.recording.load(Ordering::Acquire)) {
            return Err(anyhow!("Finish the current dictation before testing the microphone."));
        }
        ensure_fresh(&mut stream)?;
        let pa = stream.as_mut().expect("stream initialized by ensure_fresh");
        pa.state.mac.level.store(0, Ordering::Relaxed);
        if let Err(error) = pa.stream.play() {
            stream.take();
            return Err(error).context("starting the microphone test");
        }
        pa.testing = true;
    } else if let Some(pa) = stream.as_mut().filter(|pa| pa.testing) {
        pa.testing = false;
        if let Err(error) = pa.stream.pause() {
            stream.take();
            return Err(error).context("stopping the microphone test");
        }
    }
    Ok(())
}

/// The OS's microphone authorization: "granted", "denied", "restricted",
/// "not_determined" or "unknown". Only macOS has a per-app grant that can
/// silently turn a stream into silence, so every other platform says
/// "granted".
#[cfg(target_os = "macos")]
pub fn microphone_status() -> &'static str {
    use objc2::msg_send;
    use objc2::runtime::AnyClass;
    use objc2_foundation::NSString;

    // SAFETY: AVCaptureDevice.authorizationStatusForMediaType: is a
    // documented pure-query class method, callable from any thread. The
    // NSString argument outlives the message send.
    unsafe {
        let Some(cls) = AnyClass::get(c"AVCaptureDevice") else {
            tracing::warn!("AVCaptureDevice class not found; AVFoundation linkage may have failed");
            return "unknown";
        };
        // AVMediaTypeAudio's value is the FourCC "soun".
        let media_type = NSString::from_str("soun");
        let status: i64 = msg_send![cls, authorizationStatusForMediaType: &*media_type];
        match status {
            0 => "not_determined",
            1 => "restricted",
            2 => "denied",
            3 => "granted",
            _ => "unknown",
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn microphone_status() -> &'static str {
    "granted"
}

/// Keeps the idle input stream matched to the machine on macOS. CoreAudio
/// can be listened to for device changes, but a Bluetooth connect fires a
/// burst of them while the device is half-switched; polling the
/// selected input once a second and acting only on a change seen twice in a
/// row gives the same debounce with plain property reads. Never touches a
/// stream that is recording (the next dictation's `ensure_fresh` and the
/// post-recording rate check cover that case), and waits at least
/// `MIN_REBUILD_GAP` between rebuilds so a device that never settles
/// cannot spin.
#[cfg(target_os = "macos")]
fn spawn_input_watch() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let spawned = std::thread::Builder::new()
            .name("bulbul-audio-watch".into())
            .spawn(input_watch_loop);
        if let Err(e) = spawned {
            tracing::warn!("audio: could not start the input watcher: {e}");
        }
    });
}

#[cfg(target_os = "macos")]
fn input_watch_loop() {
    const POLL: Duration = Duration::from_secs(1);
    const MIN_REBUILD_GAP: Duration = Duration::from_secs(10);
    let mut pending: Option<Option<InputSig>> = None;
    let mut last_rebuild: Option<Instant> = None;
    loop {
        std::thread::sleep(POLL);
        let mut g = slot().lock();
        let Some(pa) = g.as_ref() else {
            // Nothing open (the launch-time build failed). Try again once
            // the microphone is allowed, but never prompt from here.
            drop(g);
            pending = None;
            if microphone_status() == "granted" {
                if let Err(e) = ensure_built() {
                    tracing::debug!("audio: watcher could not open the input: {e:#}");
                }
            }
            continue;
        };
        if pa.state.recording.load(Ordering::Acquire) {
            if !input_connected(&pa.device_name) {
                pa.state.mac.interrupted.store(true, Ordering::Release);
            }
            continue;
        }
        let now = input_signature();
        let changed = now.as_ref() != Some(&pa.signature())
            || (microphone_status() == "granted" && !pa.mic_access)
            || pa.state.mac.interrupted.load(Ordering::Acquire);
        if !changed {
            pending = None;
            continue;
        }
        if pending.as_ref() != Some(&now) {
            pending = Some(now);
            continue;
        }
        if last_rebuild.is_some_and(|t| t.elapsed() < MIN_REBUILD_GAP) {
            continue;
        }
        let was = pa.signature();
        pending = None;
        last_rebuild = Some(Instant::now());
        tracing::warn!("audio: input changed from {was:?} to {now:?} while idle; reopening");
        *g = None;
        if now.is_none() {
            continue;
        }
        match PersistentAudio::build() {
            Ok(fresh) => *g = Some(fresh),
            Err(e) => tracing::warn!("audio: reopening the input failed (will retry): {e:#}"),
        }
    }
}

impl PersistentAudio {
    fn build() -> Result<Self> {
        let host = cpal::default_host();
        #[cfg(target_os = "macos")]
        let device = selected_input(&host).context("no microphone available — check macOS Sound settings")?;
        #[cfg(not(target_os = "macos"))]
        let device = host
            .default_input_device()
            .context("no default input device — check Windows sound settings")?;
        let name = device.name().unwrap_or_else(|_| "<unknown>".to_string());
        let config = device
            .default_input_config()
            .context("could not query default input config")?;
        tracing::info!(
            "audio: building persistent stream from device {:?} @ {} Hz, {} channels, {:?}",
            name,
            config.sample_rate().0,
            config.channels(),
            config.sample_format()
        );

        let sample_rate = config.sample_rate().0;
        let channels = config.channels();
        #[cfg(target_os = "macos")]
        let mic_access = microphone_status() == "granted";
        let stream_config: StreamConfig = config.clone().into();
        epoch();
        let state = Arc::new(SessionState {
            recording: AtomicBool::new(false),
            samples: Mutex::new(Vec::with_capacity((sample_rate as usize) * 4)),
            first_callback_ns: AtomicU64::new(0),
            #[cfg(target_os = "macos")]
            mac: MacCaptureState::default(),
        });

        #[cfg(target_os = "macos")]
        let err_fn = {
            let state = state.clone();
            move |err| {
                state.mac.interrupted.store(true, Ordering::Release);
                tracing::error!("audio stream error: {err}");
            }
        };
        #[cfg(not(target_os = "macos"))]
        let err_fn = |err| tracing::error!("audio stream error: {err}");
        let stream = match config.sample_format() {
            SampleFormat::F32 => {
                let st = state.clone();
                device.build_input_stream(
                    &stream_config,
                    move |data: &[f32], _| {
                        #[cfg(target_os = "macos")]
                        st.capture(data, |s| (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16);
                        #[cfg(not(target_os = "macos"))]
                        if st.recording.load(Ordering::Acquire) {
                            st.note_callback();
                            let mut g = st.samples.lock();
                            g.reserve(data.len());
                            for &s in data {
                                let clamped = s.clamp(-1.0, 1.0);
                                g.push((clamped * i16::MAX as f32) as i16);
                            }
                        }
                    },
                    err_fn,
                    None,
                )?
            }
            SampleFormat::I16 => {
                let st = state.clone();
                device.build_input_stream(
                    &stream_config,
                    move |data: &[i16], _| {
                        #[cfg(target_os = "macos")]
                        st.capture(data, |s| s);
                        #[cfg(not(target_os = "macos"))]
                        if st.recording.load(Ordering::Acquire) {
                            st.note_callback();
                            st.samples.lock().extend_from_slice(data);
                        }
                    },
                    err_fn,
                    None,
                )?
            }
            SampleFormat::U16 => {
                let st = state.clone();
                device.build_input_stream(
                    &stream_config,
                    move |data: &[u16], _| {
                        #[cfg(target_os = "macos")]
                        st.capture(data, |s| (s as i32 - 32768) as i16);
                        #[cfg(not(target_os = "macos"))]
                        if st.recording.load(Ordering::Acquire) {
                            st.note_callback();
                            let mut g = st.samples.lock();
                            g.reserve(data.len());
                            for &s in data {
                                // u16 silence sits at 32768, not i16::MAX (32767).
                                g.push((s as i32 - 32768) as i16);
                            }
                        }
                    },
                    err_fn,
                    None,
                )?
            }
            fmt => return Err(anyhow!("unsupported sample format: {fmt:?}")),
        };

        // Initial play→pause warms WASAPI fully — subsequent play() is
        // then just IAudioClient::Start (the fast path), not the full
        // create-and-negotiate flow that dominated press→listening.
        stream
            .play()
            .context("warming the persistent stream (initial play)")?;
        stream
            .pause()
            .context("warming the persistent stream (initial pause)")?;
        Ok(Self {
            stream,
            state,
            device_name: name,
            sample_rate,
            channels,
            #[cfg(target_os = "macos")]
            mic_access,
            #[cfg(target_os = "macos")]
            testing: false,
        })
    }
}

/// Public recorder facade. Holds a clone of the persistent state and
/// the metadata needed to encode the final WAV; the cpal stream itself
/// lives in the static slot and is never dropped between dictations.
pub struct Recorder {
    state: Arc<SessionState>,
    device_name: String,
    sample_rate: u32,
    channels: u16,
}

impl Recorder {
    pub fn start() -> Result<Self> {
        let t0 = Instant::now();
        let mut g = slot().lock();
        ensure_fresh(&mut g)?;
        let pa = g.as_mut().expect("persistent audio present after ensure_fresh");
        // Reset session state before unpausing so the callback never sees
        // a stale buffer on its first invocation of the new session.
        pa.state.samples.lock().clear();
        pa.state.first_callback_ns.store(0, Ordering::Release);
        pa.state.recording.store(true, Ordering::Release);
        let play_started = Instant::now();
        #[cfg(target_os = "macos")]
        {
            pa.testing = false;
        }
        if let Err(error) = pa.stream.play() {
            #[cfg(target_os = "macos")]
            pa.state.recording.store(false, Ordering::Release);
            #[cfg(target_os = "macos")]
            g.take();
            return Err(error).context("stream.play");
        }
        tracing::debug!(
            "audio: session start — ensure_built+lock={}µs stream.play={}µs",
            play_started.duration_since(t0).as_micros(),
            play_started.elapsed().as_micros(),
        );
        Ok(Self {
            state: pa.state.clone(),
            device_name: pa.device_name.clone(),
            sample_rate: pa.sample_rate,
            channels: pa.channels,
        })
    }

    #[cfg(target_os = "macos")]
    fn stop_capture(&self) {
        let mut stream = slot().lock();
        self.state.recording.store(false, Ordering::Release);
        // A replacement input must never be paused by the previous session.
        if let Some(pa) = stream.as_ref().filter(|pa| Arc::ptr_eq(&pa.state, &self.state)) {
            if let Err(e) = pa.stream.pause() {
                tracing::warn!("audio: stream.pause failed: {e}");
                stream.take();
            }
        }
    }

    /// Release the mic without encoding a discarded clip.
    #[cfg(target_os = "macos")]
    pub fn discard(self) {
        self.stop_capture();
        self.state.samples.lock().clear();
    }

    /// Stop recording and return WAV bytes plus signal metrics.
    pub fn finish(self) -> Result<RecordingResult> {
        let stop_ns = epoch().elapsed().as_nanos() as u64;
        // Stop the cpal callback from accepting more samples, then pause
        // the WASAPI stream so the mic-indicator goes back to "off"
        // between dictations. We drain the session buffer afterwards
        // because the callback may still be mid-write when we flip the
        // recording flag.
        #[cfg(target_os = "macos")]
        self.stop_capture();
        #[cfg(not(target_os = "macos"))]
        {
            let g = slot().lock();
            if let Some(pa) = g.as_ref() {
                pa.state.recording.store(false, Ordering::Release);
                if let Err(e) = pa.stream.pause() {
                    tracing::warn!("audio: stream.pause failed: {e}");
                }
            }
        }
        let samples = std::mem::take(&mut *self.state.samples.lock());

        // Does the amount of audio delivered match the rate we declared?
        // A stream whose device changed format after it was opened (Bluetooth
        // headset switching profile, another app changing the device rate)
        // keeps labelling the new audio with the old rate, so speech reaches
        // Whisper at the wrong speed and comes back as gibberish. The wall
        // clock can't be fooled by that, so we measure against it.
        let frames = samples.len() / self.channels.max(1) as usize;
        let first_ns = self.state.first_callback_ns.load(Ordering::Acquire);
        let live_for = (first_ns != 0)
            .then(|| Duration::from_nanos(stop_ns.saturating_sub(first_ns - 1)));
        #[cfg(target_os = "macos")]
        if self.state.mac.interrupted.load(Ordering::Acquire) || !input_connected(&self.device_name) {
            let message = format!("Recording interrupted: {} became unavailable. Start another dictation to reconnect.", self.device_name);
            invalidate_stream(&self.state, &message);
            return Err(anyhow!("{message}"));
        }
        let mut rate = self.sample_rate;
        let mut drop_reason: Option<String> = None;
        if let Some(wall) = live_for.filter(|w| !w.is_zero()) {
            tracing::info!(
                "audio: {frames} frames in {:.2}s from {:?} = {:.0} Hz measured, {} Hz declared, {} ch",
                wall.as_secs_f64(),
                self.device_name,
                frames as f64 / wall.as_secs_f64(),
                self.sample_rate,
                self.channels
            );
            if let RateCheck::Off { measured, fixed_to } =
                check_capture_rate(self.sample_rate, frames, wall)
            {
                tracing::warn!(
                    "audio: {:?} delivered ~{measured} Hz but the stream was opened at {} Hz; {}",
                    self.device_name,
                    self.sample_rate,
                    match fixed_to {
                        Some(r) => format!("labelling this clip {r} Hz"),
                        None => "leaving the clip as recorded".to_string(),
                    }
                );
                if let Some(r) = fixed_to {
                    rate = r;
                }
                drop_reason = Some(format!("it delivered ~{measured} Hz, not {} Hz", self.sample_rate));
            }
        }

        // Downmix to mono if needed.
        let mono: Vec<i16> = if self.channels <= 1 {
            samples
        } else {
            let ch = self.channels as usize;
            samples
                .chunks_exact(ch)
                .map(|frame| {
                    let sum: i32 = frame.iter().map(|&s| s as i32).sum();
                    (sum / ch as i32) as i16
                })
                .collect()
        };

        // Capture the *pre-normalization* peak AND RMS. The silence gate
        // upstream must look at both pre-AGC — otherwise AGC inflates the
        // noise floor and the gate becomes useless. We want two metrics
        // because peak alone is fooled by a single click in an otherwise
        // silent room (a mouse-click spike can lift peak above -55 dBFS
        // while average energy stays at room-tone levels), and RMS alone
        // would be fooled by a sustained drone. Speech reliably has both
        // a high peak AND a meaningful average — only ambient noise has
        // one without the other.
        let peak_dbfs = compute_peak_dbfs(&mono);
        let rms_dbfs = compute_rms_dbfs(&mono);
        let max_window_rms_dbfs = compute_max_window_rms_dbfs(&mono, rate);
        let seconds = if rate == 0 {
            0.0
        } else {
            mono.len() as f32 / rate as f32
        };

        // A live microphone always has a noise floor, so exactly-zero audio
        // means the stream is dead (opened before Microphone access was
        // granted, or bound to a route that went away). Reopen it next time.
        if peak_dbfs <= -119.0 && seconds >= 0.5 {
            drop_reason.get_or_insert_with(|| "it recorded pure digital silence".to_string());
        }
        if let Some(reason) = drop_reason {
            invalidate_stream(&self.state, &reason);
        }

        // Strip sub-speech rumble and DC before AGC + upload. Windows'
        // microphone enhancement already high-passes the raw capture;
        // ALSA/PulseAudio (Linux) and CoreAudio (macOS) hand us the raw
        // signal, so low-frequency noise (fans, desk thumps, HVAC, DC
        // offset) otherwise survives all the way to Whisper and drags
        // accuracy down. 80 Hz sits below the speech fundamental, so
        // nothing intelligible is removed. This is why the same mic
        // transcribes cleanly on Windows but noisier on Linux/macOS.
        let mono = high_pass(mono, rate, HIGH_PASS_HZ);

        // Loudness-target AGC. Whisper mistranscribes low-amplitude input,
        // so we lift quiet speech to a healthy level. A pure peak-normalize
        // is fooled by a single click that pins the peak while the actual
        // speech stays quiet — common on raw Linux/macOS capture — so we
        // also target the loudest 30 ms window's RMS and take whichever
        // asks for MORE gain. The result is always >= the old peak-only
        // gain, so the already-clean Windows path is never boosted less
        // than before; a -1 dBFS peak ceiling guards against clipping and
        // MAX_GAIN stops near-silence exploding into hiss.
        let (normalized, applied_gain) = normalize_loudness(
            mono,
            rate,
            TARGET_PEAK_DBFS,
            TARGET_RMS_DBFS,
            PEAK_CEILING_DBFS,
            MAX_GAIN_LINEAR,
        );
        if applied_gain > 1.01 {
            tracing::info!(
                "AGC boost: peak {:.1} dBFS -> ~{:.1} dBFS (gain {:.1}x)",
                peak_dbfs,
                peak_dbfs + 20.0 * applied_gain.log10(),
                applied_gain
            );
        }

        // Resample to 16 kHz — Whisper's internal rate, so we're not throwing
        // away anything by doing it locally with a proper anti-alias filter
        // instead of uploading the full-rate WAV and letting Whisper downsample
        // on its end. Cuts the upload payload to ~1/3 on a 48 kHz mic. Mics
        // with other native rates pass through unchanged.
        let (final_samples, out_rate) = if rate == 48000 {
            (decimate_48k_to_16k(&normalized), 16000u32)
        } else {
            (normalized, rate)
        };

        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: out_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };

        let mut buf = Cursor::new(Vec::<u8>::new());
        {
            let mut writer = hound::WavWriter::new(&mut buf, spec).context("creating WAV writer")?;
            for s in final_samples {
                writer.write_sample(s)?;
            }
            writer.finalize()?;
        }
        Ok(RecordingResult {
            wav: buf.into_inner(),
            peak_dbfs,
            rms_dbfs,
            max_window_rms_dbfs,
            seconds,
        })
    }

    pub fn captured_seconds(&self) -> f32 {
        let len = self.state.samples.lock().len() as f32;
        if self.sample_rate == 0 {
            0.0
        } else {
            len / (self.sample_rate as f32 * self.channels.max(1) as f32)
        }
    }
}

pub struct RecordingResult {
    pub wav: Vec<u8>,
    pub peak_dbfs: f32,
    pub rms_dbfs: f32,
    /// RMS of the loudest 30 ms window in the clip. This is what the
    /// silence gate should look at — clip-wide RMS gets dragged down by
    /// leading/trailing dead air, which penalises slow speakers and
    /// distant talkers even when their actual speech is clearly audible.
    pub max_window_rms_dbfs: f32,
    pub seconds: f32,
}

/// Rates capture devices really run at. A mislabelled stream delivers one
/// of these, so a measurement is only trusted as a fix when it lands on one.
const STANDARD_RATES: [u32; 10] = [
    8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000,
];

/// Buffer granularity makes the measurement noisy on short clips, so
/// anything shorter is never judged.
const MIN_RATE_CHECK: Duration = Duration::from_millis(1500);

#[derive(Debug, PartialEq)]
enum RateCheck {
    Ok,
    Off { measured: u32, fixed_to: Option<u32> },
}

/// Compares the frames a recording actually received with what its declared
/// sample rate says should have arrived in that time.
fn check_capture_rate(declared: u32, frames: usize, wall: Duration) -> RateCheck {
    if declared == 0 || wall < MIN_RATE_CHECK {
        return RateCheck::Ok;
    }
    let measured = frames as f64 / wall.as_secs_f64();
    let ratio = measured / declared as f64;
    if (0.75..=1.33).contains(&ratio) {
        return RateCheck::Ok;
    }
    // Relabel only on a clear-cut mismatch that lands on a real rate.
    // Anything murkier is more likely dropped buffers, and relabelling
    // those would make the clip worse.
    let clear_cut = ratio <= 0.6 || ratio >= 1.5;
    let fixed_to = STANDARD_RATES
        .iter()
        .copied()
        .find(|&r| (r as f64 - measured).abs() / measured <= 0.04)
        .filter(|_| clear_cut);
    RateCheck::Off {
        measured: measured.round() as u32,
        fixed_to,
    }
}

fn compute_peak_dbfs(samples: &[i16]) -> f32 {
    let peak = samples
        .iter()
        .map(|&s| s.unsigned_abs() as u32)
        .max()
        .unwrap_or(0);
    if peak == 0 {
        return -120.0;
    }
    20.0 * (peak as f32 / i16::MAX as f32).log10()
}

/// Average energy of the clip in dBFS. Computed in f64 because squaring
/// i16 samples and summing across a multi-second recording can overflow
/// f32's mantissa precision near full-scale clips. Returns -120 dBFS for
/// truly empty or pure-zero buffers as a safe floor.
fn compute_rms_dbfs(samples: &[i16]) -> f32 {
    if samples.is_empty() {
        return -120.0;
    }
    let scale = i16::MAX as f64;
    let sum_sq: f64 = samples
        .iter()
        .map(|&s| {
            let f = s as f64 / scale;
            f * f
        })
        .sum();
    let rms = (sum_sq / samples.len() as f64).sqrt();
    if rms <= 0.0 {
        return -120.0;
    }
    (20.0 * rms.log10()) as f32
}

/// RMS in dBFS of the loudest 30 ms window in the clip. Sliding hop is
/// 15 ms (50 % overlap) so a voiced moment never falls between cracks.
///
/// We need this because the silence gate that runs over the recording
/// can't use the clip-wide RMS — a user who speaks softly from across
/// the room and pauses between words has a clip whose average energy is
/// dominated by silence, even when the actual speech is plainly audible
/// in any individual window. The maximum window RMS reflects the
/// *loudest moment* in the clip, which is what we actually care about
/// when deciding "is there any speech here at all?".
///
/// Returns -120 dBFS for empty / zero buffers so the caller can compare
/// against a fixed threshold without special-casing.
fn compute_max_window_rms_dbfs(samples: &[i16], sample_rate: u32) -> f32 {
    if samples.is_empty() || sample_rate == 0 {
        return -120.0;
    }
    let window = ((sample_rate as usize) * 30 / 1000).max(1);
    // Short clip: one window is the whole thing — fall back to clip RMS.
    if samples.len() <= window {
        return compute_rms_dbfs(samples);
    }
    let hop = (window / 2).max(1);
    let scale = i16::MAX as f64;
    let mut best_db = f32::NEG_INFINITY;
    let mut start = 0;
    while start + window <= samples.len() {
        let sum_sq: f64 = samples[start..start + window]
            .iter()
            .map(|&s| {
                let f = s as f64 / scale;
                f * f
            })
            .sum();
        let rms = (sum_sq / window as f64).sqrt();
        if rms > 0.0 {
            let dbfs = (20.0 * rms.log10()) as f32;
            if dbfs > best_db {
                best_db = dbfs;
            }
        }
        start += hop;
    }
    if best_db == f32::NEG_INFINITY {
        -120.0
    } else {
        best_db
    }
}

/// The floor target: bring the peak to just below 0 dBFS so we never clip
/// on the loudest sample after rounding. -3 dBFS = ~0.708 of full scale.
/// This is the old peak-normalize target, kept as a lower bound so the
/// Windows path is never boosted less than it was before this change.
const TARGET_PEAK_DBFS: f32 = -3.0;

/// The loudness target: bring the loudest 30 ms window's RMS up to here.
/// Speech RMS typically sits 12–16 dB below its peak, so -16 dBFS RMS
/// pairs with a peak comfortably under the -1 dBFS ceiling. This is what
/// actually rescues quiet-but-clicky Linux/macOS capture, where the peak
/// target alone under-boosts because a stray transient pins the peak.
const TARGET_RMS_DBFS: f32 = -16.0;

/// Never let the post-gain peak exceed this — headroom against clipping
/// when the RMS target demands aggressive gain.
const PEAK_CEILING_DBFS: f32 = -1.0;

/// High-pass corner. Below the speech fundamental (~85 Hz for a low male
/// voice), so it removes only rumble/DC, never intelligible content.
const HIGH_PASS_HZ: f32 = 80.0;

/// Hard ceiling on how much we'll amplify. +29.5 dB lifts a -50 dBFS
/// whisper to ~-20 dBFS — comfortably above Whisper's confidence floor —
/// without letting near-silent buffers explode into hiss.
const MAX_GAIN_LINEAR: f32 = 30.0;

/// Loudness-target auto-gain. Computes the gain that would hit the peak
/// target AND the gain that would hit the loudest-window RMS target, then
/// applies whichever is LARGER — clamped by a peak ceiling (no clipping)
/// and MAX_GAIN (no exploding near-silence). Because the peak-target gain
/// is always one of the candidates and we take the max, the result is
/// never smaller than the previous peak-only normalize, so the clean
/// Windows path can't regress. Only ever amplifies (gain >= 1.0).
fn normalize_loudness(
    mut samples: Vec<i16>,
    sample_rate: u32,
    target_peak_dbfs: f32,
    target_rms_dbfs: f32,
    ceiling_dbfs: f32,
    max_gain: f32,
) -> (Vec<i16>, f32) {
    let peak = samples
        .iter()
        .map(|&s| s.unsigned_abs() as u32)
        .max()
        .unwrap_or(0);
    if peak == 0 {
        return (samples, 1.0);
    }
    let full = i16::MAX as f32;
    let peak_f = peak as f32;

    // Gain to reach the peak target (the floor — old behaviour).
    let gain_peak = 10f32.powf(target_peak_dbfs / 20.0) * full / peak_f;

    // Gain to bring the loudest 30 ms window's RMS up to target. Uses the
    // windowed RMS (not clip-wide) so leading/trailing silence doesn't
    // drag it down and over-boost.
    let win_rms_dbfs = compute_max_window_rms_dbfs(&samples, sample_rate);
    let gain_rms = if win_rms_dbfs <= -119.0 {
        1.0
    } else {
        10f32.powf((target_rms_dbfs - win_rms_dbfs) / 20.0)
    };

    // Take the more aggressive of the two, but never push the peak past
    // the ceiling, and never exceed MAX_GAIN.
    let ceiling_gain = 10f32.powf(ceiling_dbfs / 20.0) * full / peak_f;
    let gain = gain_peak
        .max(gain_rms)
        .min(ceiling_gain)
        .clamp(1.0, max_gain);

    if (gain - 1.0).abs() < 0.01 {
        return (samples, 1.0);
    }
    let max = full;
    let min = i16::MIN as f32;
    for s in samples.iter_mut() {
        let v = (*s as f32 * gain).clamp(min, max);
        *s = v as i16;
    }
    (samples, gain)
}

/// Second-order Butterworth high-pass (RBJ biquad, Q = 0.707) applied in
/// f32 to avoid quantisation. Removes DC offset and low-frequency rumble
/// that raw Linux/macOS capture carries and Windows' mic enhancement
/// already strips. Returns the input untouched for empty buffers or an
/// unusable sample rate.
fn high_pass(samples: Vec<i16>, sample_rate: u32, fc_hz: f32) -> Vec<i16> {
    if samples.is_empty() || sample_rate == 0 {
        return samples;
    }
    let sr = sample_rate as f32;
    // Guard: the corner must be below Nyquist or the filter is meaningless.
    if fc_hz <= 0.0 || fc_hz >= sr / 2.0 {
        return samples;
    }
    let w0 = 2.0 * std::f32::consts::PI * fc_hz / sr;
    let cos_w0 = w0.cos();
    let sin_w0 = w0.sin();
    let q = std::f32::consts::FRAC_1_SQRT_2; // 0.7071 → Butterworth
    let alpha = sin_w0 / (2.0 * q);

    let a0 = 1.0 + alpha;
    let b0 = ((1.0 + cos_w0) / 2.0) / a0;
    let b1 = (-(1.0 + cos_w0)) / a0;
    let b2 = ((1.0 + cos_w0) / 2.0) / a0;
    let a1 = (-2.0 * cos_w0) / a0;
    let a2 = (1.0 - alpha) / a0;

    let mut x1 = 0.0f32;
    let mut x2 = 0.0f32;
    let mut y1 = 0.0f32;
    let mut y2 = 0.0f32;
    let mut out = Vec::with_capacity(samples.len());
    for &s in &samples {
        let x0 = s as f32;
        let y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
        out.push(y0.clamp(i16::MIN as f32, i16::MAX as f32) as i16);
    }
    out
}

/// 48 kHz → 16 kHz decimate-by-3 with a Hamming-windowed sinc anti-alias
/// filter (33 taps, cutoff ~8 kHz). Speech sits below 8 kHz so nothing
/// useful is dropped; the upload becomes 3× smaller, which is the whole
/// point. Whisper resamples to 16 kHz internally anyway — we're just doing
/// the conversion locally so we don't pay upload time on bytes Whisper
/// would discard.
fn decimate_48k_to_16k(input: &[i16]) -> Vec<i16> {
    let coeffs = lp_coefficients_48_to_16();
    let n_taps = coeffs.len();
    let center = n_taps / 2; // integer; coefficients are symmetric
    let out_len = input.len() / 3;
    let mut output = Vec::with_capacity(out_len);
    for k in 0..out_len {
        let center_in = (k * 3 + center) as isize;
        let mut sum = 0.0f32;
        for j in 0..n_taps {
            let idx = center_in + j as isize - center as isize;
            if idx >= 0 && (idx as usize) < input.len() {
                sum += input[idx as usize] as f32 * coeffs[j];
            }
        }
        let v = sum.clamp(i16::MIN as f32, i16::MAX as f32);
        output.push(v as i16);
    }
    output
}

/// Cached low-pass FIR coefficients for the 48 → 16 kHz decimator above.
/// Computed once on first dictation, reused forever. 33-tap Hamming-windowed
/// sinc at fc = 1/6 of the input rate (i.e. 8 kHz at 48 kHz input), with
/// DC gain normalised to 1.0.
fn lp_coefficients_48_to_16() -> &'static [f32; 33] {
    static COEFFS: OnceLock<[f32; 33]> = OnceLock::new();
    COEFFS.get_or_init(|| {
        const N: usize = 33;
        const FC: f32 = 1.0 / 6.0;
        let center = (N as f32 - 1.0) / 2.0;
        let mut c = [0.0f32; N];
        let mut sum = 0.0f32;
        for i in 0..N {
            let x = i as f32 - center;
            let sinc = if x.abs() < f32::EPSILON {
                2.0 * FC
            } else {
                (2.0 * std::f32::consts::PI * FC * x).sin() / (std::f32::consts::PI * x)
            };
            let w = 0.54
                - 0.46
                    * (2.0 * std::f32::consts::PI * i as f32 / (N as f32 - 1.0)).cos();
            c[i] = sinc * w;
            sum += c[i];
        }
        // Normalise DC gain to 1.0 so the resampled signal keeps the same
        // amplitude as the input — important because AGC has already set
        // the peak to TARGET_PEAK_DBFS and we don't want to undo that.
        for x in c.iter_mut() {
            *x /= sum;
        }
        c
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn discarded_clip_releases_recording_and_ignores_late_samples() {
        let state = Arc::new(SessionState {
            recording: AtomicBool::new(true),
            samples: Mutex::new(vec![123]),
            first_callback_ns: AtomicU64::new(0),
            mac: MacCaptureState::default(),
        });
        Recorder {
            state: state.clone(),
            device_name: "test".into(),
            sample_rate: 16_000,
            channels: 1,
        }
        .discard();
        assert!(!state.recording.load(Ordering::Acquire));
        state.capture(&[456i16], |s| s);
        assert!(state.samples.lock().is_empty());
    }

    fn secs(s: f64) -> Duration {
        Duration::from_secs_f64(s)
    }

    #[test]
    fn matching_rate_is_fine() {
        assert_eq!(check_capture_rate(48_000, 144_000, secs(3.0)), RateCheck::Ok);
    }

    #[test]
    fn ordinary_clock_drift_is_fine() {
        assert_eq!(check_capture_rate(44_100, 138_000, secs(3.0)), RateCheck::Ok);
    }

    #[test]
    fn short_clips_are_never_judged() {
        assert_eq!(check_capture_rate(48_000, 16_000, secs(1.0)), RateCheck::Ok);
    }

    #[test]
    fn a_headset_that_switched_to_16k_is_relabelled() {
        assert_eq!(
            check_capture_rate(48_000, 32_000, secs(2.0)),
            RateCheck::Off { measured: 16_000, fixed_to: Some(16_000) }
        );
    }

    #[test]
    fn half_rate_and_faster_than_declared_are_relabelled() {
        assert_eq!(
            check_capture_rate(48_000, 48_000, secs(2.0)),
            RateCheck::Off { measured: 24_000, fixed_to: Some(24_000) }
        );
        assert_eq!(
            check_capture_rate(16_000, 48_000, secs(2.0)),
            RateCheck::Off { measured: 24_000, fixed_to: Some(24_000) }
        );
    }

    #[test]
    fn a_murky_shortfall_is_flagged_but_not_relabelled() {
        // 0.68x of 48 kHz sits close to 32 kHz but is not a clear-cut
        // mismatch, so it is probably dropped buffers.
        assert_eq!(
            check_capture_rate(48_000, 65_000, secs(2.0)),
            RateCheck::Off { measured: 32_500, fixed_to: None }
        );
    }

    #[test]
    fn a_rate_nobody_uses_is_flagged_but_not_relabelled() {
        assert_eq!(
            check_capture_rate(48_000, 24_000, secs(2.0)),
            RateCheck::Off { measured: 12_000, fixed_to: None }
        );
    }

    #[test]
    fn a_zero_declared_rate_is_ignored() {
        assert_eq!(check_capture_rate(0, 1_000, secs(3.0)), RateCheck::Ok);
    }

    #[test]
    fn only_the_first_callback_is_timestamped() {
        let st = SessionState {
            recording: AtomicBool::new(true),
            samples: Mutex::new(Vec::new()),
            first_callback_ns: AtomicU64::new(0),
            #[cfg(target_os = "macos")]
            mac: MacCaptureState::default(),
        };
        st.note_callback();
        let first = st.first_callback_ns.load(Ordering::Relaxed);
        assert!(first > 0);
        std::thread::sleep(Duration::from_millis(5));
        st.note_callback();
        assert_eq!(st.first_callback_ns.load(Ordering::Relaxed), first);
    }
}
