//! Binaural convolution with the measured browser HRIRs. Bearings are clockwise from north.
use std::f32::consts::PI;

const IMPULSES: &[u8] = include_bytes!("../assets/browser-hrir.pcm");
const RING_SIZES: [usize; 10] = [24, 24, 24, 24, 24, 24, 24, 12, 6, 1];
const TAPS: usize = 256;
const MEASURED_RATE: f32 = 44_100.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Bearing {
    pub azimuth: f32,
    pub elevation: f32,
}

fn measurement(ring: usize, azimuth: f32, tap: usize) -> f32 {
    let count = RING_SIZES[ring];
    let start: usize = RING_SIZES[..ring].iter().sum();
    let pos = azimuth.rem_euclid(360.0) * count as f32 / 360.0;
    let index = pos.floor() as usize;
    let sample = |i: usize| {
        let offset = ((start + i % count) * TAPS + tap) * 2;
        f32::from(i16::from_le_bytes([IMPULSES[offset], IMPULSES[offset + 1]])) / 32768.0
    };
    let first = sample(index);
    first + pos.fract() * (sample(index + 1) - first)
}

fn sinc(x: f32) -> f32 {
    if x.abs() < 0.00001 {
        1.0
    } else {
        (PI * x).sin() / (PI * x)
    }
}

fn kernel(bearing: Bearing, rate: u32, output: &mut [[f32; 2]]) {
    let elevation = (bearing.elevation.clamp(-45.0, 90.0) + 45.0) / 15.0;
    let lower = elevation.floor() as usize;
    let upper = (lower + 1).min(RING_SIZES.len() - 1);
    let mut original = [[0.0; 2]; TAPS];
    for (tap, pair) in original.iter_mut().enumerate() {
        for (ear, azimuth) in [-bearing.azimuth, bearing.azimuth].into_iter().enumerate() {
            let a = measurement(lower, azimuth, tap);
            pair[ear] = a + (measurement(upper, azimuth, tap) - a) * elevation.fract();
        }
    }
    output.fill([0.0; 2]);
    let rate_ratio = MEASURED_RATE / rate as f32;
    let cutoff = rate_ratio.recip().min(1.0);
    // Reverse the taps for a contiguous oldest-to-newest dot product.
    for (i, pair) in output.iter_mut().rev().enumerate() {
        let t = i as f32 * rate_ratio;
        if t >= TAPS as f32 {
            break;
        }
        if rate == 44_100 {
            *pair = original[i];
            continue;
        }
        let radius = 8.0 / cutoff;
        let from = (t - radius).ceil().max(0.0) as usize;
        let to = ((t + radius).floor() as usize + 1).min(TAPS);
        for (j, coefficients) in original[from..to].iter().enumerate() {
            let delta = (t - (from + j) as f32) * cutoff;
            let weight = sinc(delta) * sinc(delta / 8.0) * cutoff * rate_ratio;
            pair[0] += coefficients[0] * weight;
            pair[1] += coefficients[1] * weight;
        }
    }
}

pub struct Binaural {
    rate: u32,
    bearing: Bearing,
    taps: Vec<[f32; 2]>,
    previous: Vec<[f32; 2]>,
    history: Vec<f32>,
    write: usize,
    fade: usize,
}

impl Binaural {
    pub fn new(rate: u32, bearing: Bearing) -> Self {
        let count = (TAPS as f32 * rate as f32 / MEASURED_RATE).ceil() as usize;
        let mut taps = vec![[0.0; 2]; count];
        kernel(bearing, rate, &mut taps);
        Self {
            rate,
            bearing,
            previous: taps.clone(),
            taps,
            history: vec![0.0; 2 * count],
            write: 0,
            fade: 0,
        }
    }

    pub fn tail_len(&self) -> usize {
        self.taps.len() - 1
    }

    pub fn aim(&mut self, bearing: Bearing) {
        if bearing == self.bearing {
            return;
        }
        self.bearing = bearing;
        std::mem::swap(&mut self.previous, &mut self.taps);
        kernel(bearing, self.rate, &mut self.taps);
        self.fade = 128;
    }

    pub fn sample(&mut self, mono: f32) -> [f32; 2] {
        let n = self.taps.len();
        self.history[self.write] = mono;
        self.history[self.write + n] = mono;
        self.write = (self.write + 1) % n;
        let history = &self.history[self.write..self.write + n];
        let mut current = convolve(history, &self.taps);
        if self.fade != 0 {
            let previous = convolve(history, &self.previous);
            let weight = self.fade as f32 / 128.0;
            current[0] += weight * (previous[0] - current[0]);
            current[1] += weight * (previous[1] - current[1]);
            self.fade -= 1;
        }
        current
    }
}

fn convolve(history: &[f32], taps: &[[f32; 2]]) -> [f32; 2] {
    let mut sums = [[0.0; 2]; 4];
    let (blocks, rest) = history.as_chunks::<4>();
    let (kernels, tail) = taps.as_chunks::<4>();
    for (block, kernel) in blocks.iter().zip(kernels) {
        for i in 0..4 {
            sums[i][0] += block[i] * kernel[i][0];
            sums[i][1] += block[i] * kernel[i][1];
        }
    }
    for (sample, k) in rest.iter().zip(tail) {
        sums[0][0] += sample * k[0];
        sums[0][1] += sample * k[1];
    }
    [
        sums.iter().map(|s| s[0]).sum(),
        sums.iter().map(|s| s[1]).sum(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn impulse(rate: u32, azimuth: f32, elevation: f32) -> Vec<[f32; 2]> {
        let mut filter = Binaural::new(rate, Bearing { azimuth, elevation });
        (0..=filter.tail_len())
            .map(|i| filter.sample(if i == 0 { 1.0 } else { 0.0 }))
            .collect()
    }

    #[test]
    fn front_impulse_matches_the_original_browser_samples_in_both_ears() {
        let output = impulse(44100, 0.0, 0.0);
        assert_eq!(output.len(), TAPS);
        for (i, pair) in output.iter().enumerate() {
            assert_eq!(*pair, [measurement(3, 0.0, i); 2]);
        }
    }

    #[test]
    fn directions_mirror_and_the_near_ear_leads_at_device_rates() {
        for rate in [22050, 44100, 48000, 96000] {
            let right = impulse(rate, 90.0, 0.0);
            let left = impulse(rate, -90.0, 0.0);
            assert!(
                right
                    .iter()
                    .zip(&left)
                    .all(|(r, l)| r[0] == l[1] && r[1] == l[0])
            );
            let energy = |ear: usize| right.iter().map(|p| p[ear] * p[ear]).sum::<f32>();
            assert!(energy(1) > 2.0 * energy(0), "rate {rate}");
            let onset = |ear: usize| right.iter().position(|p| p[ear].abs() > 0.035).unwrap();
            assert!(onset(1) < onset(0));
        }
        assert_ne!(impulse(44100, 0.0, 0.0), impulse(44100, 0.0, 60.0));
        assert_ne!(impulse(44100, 0.0, 0.0), impulse(44100, 180.0, 0.0));
    }
}
