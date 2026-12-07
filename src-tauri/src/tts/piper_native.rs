//! Built-in Piper engine: runs a Piper voice (`<name>.onnx` + `<name>.onnx.json`) inside Vellum.
//!
//! Nothing external is needed: ONNX inference and the espeak-ng phonemizer are compiled into the app
//! (the `native-tts` cargo feature, via the `piper-rs` crate). Voice files stay outside the app and are
//! linked or imported by the user, so the installer does not grow with each voice.
//!
//! Everything here except `synth_blocking` is plain Rust (config parsing, WAV encoding) so it is
//! unit-tested without loading a model.
use super::Voice;
use crate::error::{AppError, AppResult};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The prepared data folder, or the explanation of why there is none.
fn espeak_ready() -> AppResult<()> {
    // Not prepared at start-up (tests, tools): do it now with what can be found without the app's resource folder.
    match super::espeak_data::prepare_espeak(None) {
        Ok(_) => Ok(()),
        Err(e) => Err(AppError::msg(e)),
    }
}

#[derive(Deserialize, Debug)]
struct AudioCfg {
    #[serde(default = "default_rate")]
    sample_rate: u32,
}

impl Default for AudioCfg {
    fn default() -> Self {
        AudioCfg { sample_rate: default_rate() }
    }
}

fn default_rate() -> u32 {
    22_050
}

/// The parts of a voice's `.onnx.json` that Vellum needs.
#[derive(Deserialize, Default, Debug)]
struct VoiceConfig {
    #[serde(default)]
    audio: AudioCfg,
    #[serde(default)]
    num_speakers: u32,
    #[serde(default)]
    speaker_id_map: HashMap<String, u32>,
}

pub struct VoiceInfo {
    pub sample_rate: u32,
    pub voices: Vec<Voice>,
}

/// `x.onnx` → `x.onnx.json`
pub fn config_path(model: &Path) -> PathBuf {
    let mut s = model.as_os_str().to_os_string();
    s.push(".json");
    PathBuf::from(s)
}

fn voices_from_config(label: &str, cfg: &VoiceConfig) -> Vec<Voice> {
    if cfg.num_speakers > 1 {
        let mut named: Vec<(u32, String)> = cfg.speaker_id_map.iter().map(|(name, id)| (*id, name.clone())).collect();
        named.sort();
        if !named.is_empty() {
            return named.into_iter().map(|(id, name)| Voice { id: id.to_string(), label: name }).collect();
        }
        // Multi-speaker model without names: offer the speakers by number.
        return (0..cfg.num_speakers).map(|i| Voice { id: i.to_string(), label: format!("{label} · speaker {i}") }).collect();
    }
    vec![Voice { id: "0".into(), label: label.to_string() }]
}

/// Read a voice's JSON: sample rate and the speakers it offers.
pub fn read_info(model: &Path) -> AppResult<VoiceInfo> {
    let cfg_path = config_path(model);
    let raw = std::fs::read_to_string(&cfg_path)
        .map_err(|e| AppError::msg(format!("Could not read the voice's settings file ({}): {e}", cfg_path.display())))?;
    let cfg: VoiceConfig =
        serde_json::from_str(&raw).map_err(|e| AppError::msg(format!("{} is not a valid Piper voice file: {e}", cfg_path.display())))?;
    let label = model.file_stem().and_then(|s| s.to_str()).unwrap_or("voice").to_string();
    Ok(VoiceInfo { sample_rate: cfg.audio.sample_rate, voices: voices_from_config(&label, &cfg) })
}

/// 16-bit mono PCM WAV. Like Piper itself, each chunk is scaled so its loudest sample sits just below full scale.
pub fn wav_from_samples(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let peak = samples.iter().fold(0.0f32, |m, s| m.max(s.abs())).max(0.01);
    let scale = 0.95 / peak;
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        let v = (s * scale * 32767.0).round().clamp(-32768.0, 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Synthesize one chunk of text to a complete WAV. Runs on a blocking thread: inference is CPU-heavy.
pub async fn synthesize(model_path: &str, voice: &str, text: &str) -> AppResult<Vec<u8>> {
    let path = PathBuf::from(model_path);
    if !path.is_file() {
        return Err(AppError::msg(format!("Voice file is missing: {}", path.display())));
    }
    let info = read_info(&path)?;
    let speaker: i64 = voice.parse().unwrap_or(0).max(0);
    let text = text.to_string();
    let samples = tokio::task::spawn_blocking(move || synth_blocking(&path, speaker, &text)).await??;
    if samples.is_empty() {
        return Err(AppError::msg("The voice produced no audio for this text."));
    }
    Ok(wav_from_samples(&samples, info.sample_rate))
}

#[cfg(feature = "native-tts")]
fn synth_blocking(model: &Path, speaker: i64, text: &str) -> AppResult<Vec<f32>> {
    use piper_rs::synth::PiperSpeechSynthesizer;
    use std::sync::{Arc, Mutex, OnceLock};

    espeak_ready()?;

    /// One synthesis at a time. The player prefetches the next sentences while the current one is playing, so
    /// several of these calls overlap. espeak-ng (the text-to-phoneme step) keeps global state and is not
    /// thread-safe: overlapping calls garble the phonemes (repeated or swallowed words) and can crash the app.
    /// The lock is held for the whole call, until the audio has been collected.
    static SYNTH_LOCK: Mutex<()> = Mutex::new(());
    let _one_at_a_time = SYNTH_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    /// The most recently used voice stays loaded: loading a model per sentence would be far too slow.
    /// One slot keeps memory bounded; switching voice or speaker reloads.
    type Loaded = (PathBuf, i64, Arc<PiperSpeechSynthesizer>);
    static LOADED: OnceLock<Mutex<Option<Loaded>>> = OnceLock::new();
    let slot = LOADED.get_or_init(|| Mutex::new(None));

    let synth = {
        let mut guard = slot.lock().map_err(|_| AppError::msg("The voice engine is in a bad state; restart Vellum."))?;
        match guard.as_ref() {
            Some((p, s, synth)) if p == model && *s == speaker => synth.clone(),
            _ => {
                let cfg = config_path(model);
                let voice = piper_rs::from_config_path(&cfg).map_err(|e| AppError::msg(format!("Could not load the voice {}: {e}", model.display())))?;
                if speaker > 0 {
                    let _ = voice.set_speaker(speaker);
                }
                let synth = Arc::new(
                    PiperSpeechSynthesizer::new(voice).map_err(|e| AppError::msg(format!("Could not start the voice engine: {e}")))?,
                );
                *guard = Some((model.to_path_buf(), speaker, synth.clone()));
                synth
            }
        }
    };

    let audio = synth
        .synthesize_parallel(text.to_string(), None)
        .map_err(|e| AppError::msg(format!("Speech synthesis failed: {e}")))?;
    let mut samples: Vec<f32> = Vec::new();
    for part in audio {
        let part = part.map_err(|e| AppError::msg(format!("Speech synthesis failed: {e}")))?;
        samples.append(&mut part.into_vec());
    }
    Ok(samples)
}

#[cfg(not(feature = "native-tts"))]
fn synth_blocking(_model: &Path, _speaker: i64, _text: &str) -> AppResult<Vec<f32>> {
    Err(AppError::Unavailable(
        "This build of Vellum was made without the built-in voice engine. Rebuild with the `native-tts` feature, or use a speech server (Models menu).".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_path_appends_json() {
        assert_eq!(config_path(Path::new("/v/en_GB-alba-medium.onnx")), PathBuf::from("/v/en_GB-alba-medium.onnx.json"));
    }

    #[test]
    fn single_speaker_voice_uses_file_name() {
        let cfg: VoiceConfig = serde_json::from_str(r#"{"audio":{"sample_rate":22050},"num_speakers":1}"#).unwrap();
        let v = voices_from_config("alba", &cfg);
        assert_eq!(v.len(), 1);
        assert_eq!((v[0].id.as_str(), v[0].label.as_str()), ("0", "alba"));
    }

    #[test]
    fn multi_speaker_lists_named_speakers_in_id_order() {
        let cfg: VoiceConfig =
            serde_json::from_str(r#"{"num_speakers":3,"speaker_id_map":{"carol":2,"alice":0,"bob":1}}"#).unwrap();
        let v = voices_from_config("x", &cfg);
        let labels: Vec<&str> = v.iter().map(|x| x.label.as_str()).collect();
        assert_eq!(labels, ["alice", "bob", "carol"]);
        assert_eq!(v[2].id, "2");
    }

    #[test]
    fn missing_sample_rate_defaults() {
        let cfg: VoiceConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg.audio.sample_rate, 22_050);
    }

    #[test]
    fn wav_has_valid_header_and_length() {
        let wav = wav_from_samples(&[0.0, 0.5, -0.5, 0.25], 22_050);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(wav.len(), 44 + 8);
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 8);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 22_050);
    }

    #[test]
    fn wav_scales_peak_below_full_scale_and_survives_silence() {
        let wav = wav_from_samples(&[0.1, -0.2], 16_000);
        let loudest = i16::from_le_bytes(wav[46..48].try_into().unwrap()).unsigned_abs();
        assert!((loudest as f32 - 0.95 * 32767.0).abs() < 2.0, "{loudest}");
        let quiet = wav_from_samples(&[0.0, 0.0], 16_000);
        assert_eq!(&quiet[44..], &[0, 0, 0, 0]);
    }
}
