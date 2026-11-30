//! Melodic oscillators, instrument filters and envelopes for the web piano presets.
use crate::piano::PianoNote;
use serde::Deserialize;
use std::{collections::BTreeMap, f32::consts::TAU, sync::LazyLock};

pub(super) const RATE: f32 = 48_000.0;
const FLOOR: f32 = 0.0001;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Wave {
    Sine,
    Triangle,
    Square,
    Sawtooth,
}

#[derive(Deserialize)]
struct Partial {
    #[serde(rename = "type")]
    wave: Wave,
    detune: Option<f32>,
    gain: Option<f32>,
    ratio: Option<f32>,
}
#[derive(Deserialize)]
struct Filter {
    frequency: f32,
    q: f32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Vibrato {
    rate_hz: f32,
    depth_cents: f32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preset {
    oscillators: Vec<Partial>,
    filter: Filter,
    gain: f32,
    sustain_ratio: f32,
    hold_sustain: bool,
    held_decay_scale: Option<f32>,
    release_scale: f32,
    vibrato: Option<Vibrato>,
}

static PRESETS: LazyLock<BTreeMap<String, Preset>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../client/src/audio/piano-presets.json"
    ))
    .expect("bundled piano instrument presets")
});

pub(super) fn attack(n: u8) -> f32 {
    0.002 + f32::from(n.min(100)) * 0.006
}
pub(super) fn decay(n: u8) -> f32 {
    0.05 + f32::from(n.min(100)) * 0.027
}
pub(super) fn release(n: u8) -> f32 {
    0.03 + f32::from(n.min(100)) * 0.034
}
pub(super) fn brightness(n: u8) -> f32 {
    0.45 + f32::from(n.min(100)) * 0.0155
}

pub(super) fn ramp(start: f32, end: f32, progress: f32) -> f32 {
    start * (end / start).powf(progress.clamp(0.0, 1.0))
}

// PolyBLEP corrects jumps in the square and saw waveforms at high notes.
fn edge(phase: f32, step: f32) -> f32 {
    if phase < step {
        let t = phase / step;
        2.0 * t - t * t - 1.0
    } else if phase > 1.0 - step {
        let t = (phase - 1.0) / step;
        t * t + 2.0 * t + 1.0
    } else {
        0.0
    }
}

pub(super) fn oscillator(wave: Wave, phase: f32, step: f32) -> f32 {
    match wave {
        Wave::Sine => (TAU * phase).sin(),
        Wave::Triangle => 1.0 - 4.0 * ((phase + 0.25).fract() - 0.5).abs(),
        Wave::Sawtooth => 2.0 * phase - 1.0 - edge(phase, step),
        Wave::Square => {
            (if phase < 0.5 { 1.0 } else { -1.0 }) + edge(phase, step)
                - edge((phase + 0.5).fract(), step)
        }
    }
}

pub(super) enum FilterShape {
    Low,
    High,
    Band,
}
pub(super) struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}
impl Biquad {
    pub(super) fn new(shape: FilterShape, frequency: f32, q: f32) -> Self {
        let angle = TAU * frequency.clamp(10.0, RATE * 0.49) / RATE;
        let cosine = angle.cos();
        let alpha = angle.sin() / (2.0 * q);
        let b = match shape {
            FilterShape::Low => [(1.0 - cosine) / 2.0, 1.0 - cosine, (1.0 - cosine) / 2.0],
            FilterShape::High => [(1.0 + cosine) / 2.0, -(1.0 + cosine), (1.0 + cosine) / 2.0],
            FilterShape::Band => [alpha, 0.0, -alpha],
        };
        Self {
            b: b.map(|v| v / (1.0 + alpha)),
            a: [-2.0 * cosine / (1.0 + alpha), (1.0 - alpha) / (1.0 + alpha)],
            z: [0.0; 2],
        }
    }
    pub(super) fn sample(&mut self, input: f32) -> f32 {
        let y = self.b[0] * input + self.z[0];
        self.z[0] = self.b[1] * input - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * input - self.a[1] * y;
        y
    }
}

struct Harmonic {
    wave: Wave,
    phase: f32,
    step: f32,
    gain: f32,
}
pub(super) struct Tone {
    preset: &'static Preset,
    harmonics: Vec<Harmonic>,
    filter: Biquad,
    attack: f32,
    decay: f32,
    release: f32,
    tail: Option<(f32, f32)>,
}
impl Tone {
    pub(super) fn new(note: &PianoNote) -> Option<Self> {
        let preset = PRESETS.get(&note.instrument)?;
        let frequency = 440.0 * 2.0f32.powf((f32::from(note.midi) - 69.0) / 12.0);
        let harmonics = preset
            .oscillators
            .iter()
            .map(|p| Harmonic {
                wave: p.wave,
                phase: 0.0,
                step: frequency
                    * p.ratio.unwrap_or(1.0)
                    * 2.0f32.powf(p.detune.unwrap_or(0.0) / 1200.0)
                    / RATE,
                gain: p.gain.unwrap_or(1.0),
            })
            .collect();
        Some(Self {
            preset,
            harmonics,
            filter: Biquad::new(
                FilterShape::Low,
                preset.filter.frequency * brightness(note.brightness),
                preset.filter.q,
            ),
            attack: attack(note.attack),
            decay: decay(note.decay),
            release: (release(note.release) * preset.release_scale).max(0.02),
            tail: None,
        })
    }

    pub(super) fn sample(&mut self, t: f32, released: bool) -> Option<f32> {
        let p = self.preset;
        let held = if t < self.attack {
            ramp(FLOOR, p.gain, t / self.attack)
        } else if p.hold_sustain {
            ramp(
                p.gain,
                p.gain * p.sustain_ratio,
                (t - self.attack) / (self.decay * 0.6),
            )
        } else {
            let duration = (self.decay * p.held_decay_scale.unwrap_or(2.0)).max(0.25);
            if t >= self.attack + duration {
                return None;
            }
            ramp(p.gain, FLOOR, (t - self.attack) / duration)
        };
        if released && self.tail.is_none() {
            self.tail = Some((t, held));
        }
        let gain = match self.tail {
            Some((start, _)) if t - start >= self.release => return None,
            Some((start, level)) => ramp(level, FLOOR, (t - start) / self.release),
            None => held,
        };
        let bend = p.vibrato.as_ref().map_or(1.0, |v| {
            2.0f32.powf((TAU * v.rate_hz * t).sin() * v.depth_cents / 1200.0)
        });
        let mut sample = 0.0;
        for h in &mut self.harmonics {
            let step = (h.step * bend).min(0.49);
            sample += oscillator(h.wave, h.phase, step) * h.gain;
            h.phase = (h.phase + step).fract();
        }
        Some(self.filter.sample(sample * gain))
    }
}
