//! The browser drum kit maps MIDI notes onto fourteen synthesized percussion sounds.
use super::tone::{self, RATE, Wave, oscillator, ramp};
use crate::biquad::{Biquad, FilterShape};
use crate::piano::PianoNote;

enum Generator {
    Sweep {
        wave: Wave,
        start: f32,
        end: f32,
        glide: f32,
        phase: f32,
    },
    Noise {
        bits: bool,
        seed: u32,
        frame: u32,
        held: f32,
    },
}
struct Layer {
    generator: Generator,
    filter: Option<Biquad>,
    delay: f32,
    duration: f32,
    level: f32,
    attack: f32,
    fade: bool,
}
impl Layer {
    fn sweep(wave: Wave, start: f32, end: f32, glide: f32, duration: f32, level: f32) -> Self {
        Self {
            generator: Generator::Sweep {
                wave,
                start,
                end,
                glide,
                phase: 0.0,
            },
            filter: None,
            delay: 0.0,
            duration,
            level,
            attack: 0.0,
            fade: true,
        }
    }
    fn noise(shape: FilterShape, hz: f32, bits: bool, duration: f32) -> Self {
        Self {
            generator: Generator::Noise {
                bits,
                seed: 0x51ab_702f,
                frame: 0,
                held: 0.0,
            },
            filter: Some(Biquad::new(RATE, shape, hz, 1.0)),
            delay: 0.0,
            duration: (duration.max(0.02) + 0.03).min(if bits { 0.45 } else { 0.5 }),
            level: 1.0,
            attack: 0.0,
            fade: false,
        }
    }
    fn sample(&mut self, time: f32) -> f32 {
        let t = time - self.delay;
        if !(0.0..self.duration).contains(&t) {
            return 0.0;
        }
        let raw = match &mut self.generator {
            Generator::Sweep {
                wave,
                start,
                end,
                glide,
                phase,
            } => {
                let step = ramp(*start, *end, t / *glide) / RATE;
                let s = oscillator(*wave, *phase, step);
                *phase = (*phase + step).fract();
                s
            }
            Generator::Noise {
                bits,
                seed,
                frame,
                held,
            } => {
                if !*bits || frame.is_multiple_of(16) {
                    *seed ^= *seed << 13;
                    *seed ^= *seed >> 17;
                    *seed ^= *seed << 5;
                    let sample = (*seed as f32 / u32::MAX as f32) * 2.0 - 1.0;
                    *held = if *bits {
                        (sample * 8.0).round() / 8.0
                    } else {
                        sample
                    };
                }
                *frame += 1;
                *held
            }
        };
        let filtered = self.filter.as_mut().map_or(raw, |f| f.sample(raw));
        let level = if t < self.attack {
            ramp(0.0001, self.level, t / self.attack)
        } else if self.fade {
            ramp(
                self.level,
                0.0001,
                (t - self.attack) / (self.duration - self.attack),
            )
        } else {
            self.level
        };
        level * filtered
    }
}

pub(super) struct Drum {
    layers: Vec<Layer>,
    attack: f32,
    decay: f32,
    end: f32,
}
impl Drum {
    pub(super) fn new(note: &PianoNote) -> Self {
        let index = note.midi % 14;
        let decay = 0.03 + tone::decay(note.decay) * 0.5;
        let release = 0.02 + tone::release(note.release) * 0.35;
        let bright = tone::brightness(note.brightness);
        let pitch = (f32::from(note.midi) - 60.0) / 24.0;
        let mut layers = Vec::new();
        match index {
            0 | 1 | 6..=8 => {
                let (from, to, d, glide) = match index {
                    0 => (145.0, 36.0, (decay + release * 0.35) * 1.15, 0.95),
                    1 => (185.0, 52.0, decay + release * 0.2, 0.95),
                    6 => (120.0, 70.0, decay * 0.95 + release * 0.2, 0.85),
                    7 => (175.0, 100.0, decay * 0.86 + release * 0.16, 0.85),
                    _ => (250.0, 138.0, decay * 0.78 + release * 0.14, 0.85),
                };
                layers.push(Layer::sweep(
                    Wave::Sine,
                    from,
                    to,
                    (d * glide).max(if index < 2 { 0.07 } else { 0.05 }),
                    d.max(if index < 2 { 0.08 } else { 0.07 }),
                    1.0,
                ));
            }
            2 | 3 | 12 => {
                let (d, level) = match index {
                    2 => (decay * 0.55 + release * 0.08, 0.75),
                    3 => (decay * 0.92 + release * 0.18, 1.0),
                    _ => (decay * 0.8 + release * 0.15, 0.45),
                };
                layers.push(Layer::sweep(
                    Wave::Triangle,
                    220.0,
                    130.0,
                    (d * 0.45).max(0.03),
                    (d * 0.55).max(0.04),
                    0.45 * level,
                ));
                layers.push(Layer::noise(FilterShape::High, 1800.0, false, d * 0.65));
                if index == 12 {
                    layers.push(Layer::noise(
                        FilterShape::High,
                        1900.0 * bright,
                        true,
                        decay * 0.75,
                    ));
                }
            }
            4 => layers.push(Layer::noise(
                FilterShape::High,
                6500.0 * bright,
                false,
                decay * 0.25,
            )),
            5 => layers.push(Layer::noise(
                FilterShape::High,
                5200.0 * bright,
                false,
                decay * 0.8 + release * 0.2,
            )),
            9 => {
                for delay in [0.0, 0.018, 0.035] {
                    let mut burst = Layer::noise(
                        FilterShape::Band,
                        2100.0,
                        false,
                        ((decay + release * 0.1) * 0.25).max(0.03),
                    );
                    burst.delay = delay;
                    burst.attack = 0.002;
                    burst.level = 0.85;
                    burst.fade = true;
                    layers.push(burst);
                }
            }
            10 | 11 => {
                let (f, e, d) = if index == 10 {
                    (
                        310.0 + pitch * 30.0,
                        150.0 + pitch * 15.0,
                        decay * 0.95 + release * 0.15,
                    )
                } else {
                    (
                        420.0 + pitch * 40.0,
                        210.0 + pitch * 22.0,
                        decay * 0.88 + release * 0.12,
                    )
                };
                let mut pow = Layer::sweep(
                    Wave::Square,
                    f,
                    e.max(35.0),
                    (d * 0.9).max(0.04),
                    d.max(0.06),
                    0.75,
                );
                pow.filter = Some(Biquad::new(RATE, FilterShape::Band, 1700.0, 1.2));
                layers.push(pow);
            }
            _ => layers.push(Layer::noise(
                FilterShape::Band,
                2700.0 * bright,
                true,
                decay * 0.45,
            )),
        }
        let end = layers
            .iter()
            .map(|l| l.delay + l.duration)
            .fold(0.0, f32::max);
        Self {
            layers,
            attack: (tone::attack(note.attack) * 0.18).max(0.001),
            decay,
            end,
        }
    }
    pub(super) fn sample(&mut self, t: f32) -> Option<f32> {
        if t >= self.end {
            return None;
        }
        let envelope = if t < self.attack {
            ramp(0.0001, 0.22, t / self.attack)
        } else {
            ramp(
                0.22,
                0.0001,
                (t - self.attack) / (self.decay - self.attack).max(0.001),
            )
        };
        Some(
            self.layers
                .iter_mut()
                .map(|layer| layer.sample(t))
                .sum::<f32>()
                * envelope,
        )
    }
}
