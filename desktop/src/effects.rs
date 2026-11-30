//! Audio effects with the web client's levels, routing and impulse envelopes.
#[cfg(test)]
mod tests;
use crate::biquad::{Biquad, FilterShape};
use fft_convolver::TwoStageFFTConvolver;
use serde::{Deserialize, Serialize};
use std::{f32::consts::TAU, sync::LazyLock};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffectId {
    Reverb,
    Echo,
    Flanger,
    HighPass,
    LowPass,
    #[default]
    Off,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: EffectId,
    pub label: String,
    pub default_value: f32,
}
pub static PRESETS: LazyLock<Vec<Preset>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../client/src/audio/effect-presets.json"))
        .expect("bundled effect definitions")
});

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Effect {
    pub id: EffectId,
    pub level: f32,
}

impl Effect {
    pub(crate) fn from_item(params: &serde_json::Value, radio: bool) -> Self {
        let (name, amount) = if radio {
            ("mediaEffect", "mediaEffectValue")
        } else {
            ("emitEffect", "emitEffectValue")
        };
        let id = params[name]
            .as_str()
            .and_then(|name| {
                EffectId::deserialize(
                    serde::de::value::StrDeserializer::<serde::de::value::Error>::new(
                        &name.trim().to_ascii_lowercase(),
                    ),
                )
                .ok()
            })
            .unwrap_or_default();
        if id == EffectId::Off {
            return Self::default();
        }
        let level = params[amount].as_f64().unwrap_or(50.0).clamp(0.0, 100.0);
        Self {
            id,
            level: (level * 10.0).round() as f32 / 10.0,
        }
    }
}

/// One channel of effect history. Create on a worker before handing to a renderer.
pub struct Processor {
    shape: Shape,
    dry: f32,
    wet: f32,
}
enum Shape {
    Direct,
    Filter(Biquad),
    Delay(Delay),
    Reverb(Box<TwoStageFFTConvolver<f32>>),
}
struct Delay {
    line: Vec<f32>,
    cursor: usize,
    base: f32,
    depth: f32,
    phase: f32,
    step: f32,
    feedback: f32,
}
impl Delay {
    fn new(rate: f32, mix: f32, flanger: bool) -> Self {
        let (seconds, base, depth, hz, feedback) = if flanger {
            (
                0.05,
                0.0005 + mix * 0.012,
                0.0002 + mix * 0.015,
                0.05 + mix * 1.8,
                0.04 + mix * 0.9,
            )
        } else {
            (1.0, 0.04 + mix * 0.76, 0.0, 0.0, 0.02 + mix * 0.44)
        };
        Self {
            line: vec![0.0; (seconds * rate).ceil() as usize + 2],
            cursor: 0,
            base: base * rate,
            depth: depth * rate,
            phase: 0.0,
            step: TAU * hz / rate,
            feedback,
        }
    }
    fn sample(&mut self, input: f32) -> f32 {
        let delay = (self.base + self.depth * self.phase.sin()).max(1.0);
        let frames = delay.floor() as usize;
        let size = self.line.len();
        let index = (self.cursor + size - frames) % size;
        let older = self.line[(index + size - 1) % size];
        let delayed = self.line[index] + (older - self.line[index]) * delay.fract();
        self.line[self.cursor] = input + delayed * self.feedback;
        self.cursor = (self.cursor + 1) % size;
        self.phase += self.step;
        if self.phase >= TAU {
            self.phase -= TAU
        }
        delayed
    }
}
impl Processor {
    pub fn new(effect: Effect, rate: u32, channel: u16) -> Result<Self, String> {
        if !(8000..=384000).contains(&rate) {
            return Err("Unsupported effect sample rate.".into());
        }
        let rate = rate as f32;
        let mix = if effect.level.is_finite() {
            (effect.level.clamp(0.0, 100.0) * 10.0).round() / 1000.0
        } else {
            0.5
        };
        let (shape, dry, wet) = match effect.id {
            EffectId::Off => (Shape::Direct, 1.0, 0.0),
            EffectId::HighPass | EffectId::LowPass => {
                let (kind, hz) = if effect.id == EffectId::HighPass {
                    (FilterShape::High, 120.0 + mix * 7000.0)
                } else {
                    (FilterShape::Low, 7800.0 - mix * 7750.0)
                };
                (
                    Shape::Filter(Biquad::new(rate, kind, hz, 0.7 + mix * 8.0)),
                    0.0,
                    1.0,
                )
            }
            EffectId::Echo => {
                let m = mix * 0.8;
                (
                    Shape::Delay(Delay::new(rate, m, false)),
                    1.0 - m * 0.85,
                    0.08 + m * 0.92,
                )
            }
            EffectId::Flanger => (
                Shape::Delay(Delay::new(rate, mix, true)),
                1.0 - mix * 0.82,
                0.05 + mix * 0.95,
            ),
            EffectId::Reverb => {
                let bucket = (mix * 100.0).round() / 100.0;
                let length = (rate * (0.4 + bucket * 4.2)) as usize;
                let mut seed = 0x91ad_f023u32.wrapping_add(u32::from(channel));
                let mut ir = Vec::with_capacity(length);
                let mut power = 0.0f64;
                for index in 0..length {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    let noise = (seed as f32 / u32::MAX as f32) * 2.0 - 1.0;
                    let tap = noise * (1.0 - index as f32 / length as f32).powf(1.0 + bucket * 3.6);
                    ir.push(tap);
                    power += f64::from(tap).powi(2);
                }
                // Web Audio convolver impulse normalization and sample-rate compensation.
                let rms = (power / length as f64).sqrt().max(0.000125) as f32;
                let normalization = 0.00125 * 44_100.0 / (rate * rms);
                for tap in &mut ir {
                    *tap *= normalization;
                }
                let mut reverb = TwoStageFFTConvolver::default();
                reverb
                    .init_default(128, &ir)
                    .map_err(|err| format!("Could not prepare reverb: {err:?}"))?;
                (
                    Shape::Reverb(Box::new(reverb)),
                    1.0 - mix * 0.8,
                    0.06 + mix * 0.94,
                )
            }
        };
        Ok(Self { shape, dry, wet })
    }
    /// Process a mono buffer in place without allocating in the audio callback.
    pub fn process(&mut self, block: &mut [f32]) {
        match &mut self.shape {
            Shape::Direct => {}
            Shape::Filter(filter) => {
                for sample in block {
                    *sample = filter.sample(*sample);
                }
            }
            Shape::Delay(delay) => {
                for sample in block {
                    *sample = *sample * self.dry + delay.sample(*sample) * self.wet;
                }
            }
            Shape::Reverb(convolver) => {
                let mut wet = [0.0; 128];
                for input in block.chunks_mut(wet.len()) {
                    let out = &mut wet[..input.len()];
                    convolver
                        .process(input, out)
                        .expect("equal convolution buffer lengths");
                    for (sample, reverb) in input.iter_mut().zip(out) {
                        *sample = *sample * self.dry + *reverb * self.wet;
                    }
                }
            }
        }
    }
}
