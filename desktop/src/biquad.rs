//! Web Audio biquad coefficients for native instrument and effect rendering.
use std::f32::consts::TAU;

pub(crate) enum FilterShape {
    Low,
    High,
    Band,
}
pub(crate) struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}
impl Biquad {
    pub(crate) fn new(sample_rate: f32, shape: FilterShape, frequency: f32, q: f32) -> Self {
        let angle = TAU * frequency.clamp(10.0, sample_rate * 0.49) / sample_rate;
        let cosine = angle.cos();
        // Web Audio specifies resonance in dB for lowpass/highpass and linear Q for bandpass.
        let resonance = match shape {
            FilterShape::Low | FilterShape::High => 10.0f32.powf(q / 20.0),
            FilterShape::Band => q,
        };
        let alpha = angle.sin() / (2.0 * resonance);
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
    pub(crate) fn sample(&mut self, input: f32) -> f32 {
        let y = self.b[0] * input + self.z[0];
        self.z[0] = self.b[1] * input - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * input - self.a[1] * y;
        y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cutoff_gain_matches_web_audio_resonance_units() {
        for (shape, expected) in [
            (FilterShape::Low, 2.0),
            (FilterShape::High, 2.0),
            (FilterShape::Band, 1.0),
        ] {
            let mut filter = Biquad::new(48_000.0, shape, 1000.0, 20.0 * 2.0f32.log10());
            let mut energy = 0.0;
            for i in 0..9600 {
                let sample = filter.sample((i as f32 * TAU / 48.0).sin());
                if i >= 4800 {
                    energy += sample * sample;
                }
            }
            let amplitude = (energy / 2400.0).sqrt();
            assert!((amplitude - expected).abs() < 0.005, "observed {amplitude}");
        }
    }
}
