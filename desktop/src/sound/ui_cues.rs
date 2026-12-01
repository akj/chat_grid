//! Offline-renderable interface cues share the browser's waveforms and envelope.
use rodio::{
    Source,
    buffer::SamplesBuffer,
    source::{SawtoothWave, SineWave, TriangleWave},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UiCue {
    Blip,
    Coordinates { near_structure: bool },
    Confirm,
    Cancel,
    TileDiscovery { has_item: bool, has_door: bool },
    TileUser,
    EffectLevel { at_default: bool },
}

pub(super) fn render(cue: UiCue, master: f32) -> SamplesBuffer {
    let mut tones: Vec<(Box<dyn Source + Send>, u32, f32)> = Vec::new();
    match cue {
        UiCue::Blip => tones.push((Box::new(TriangleWave::new(660.0)), 50, 0.35)),
        UiCue::Coordinates { near_structure } => tones.push((
            Box::new(TriangleWave::new(if near_structure {
                880.0
            } else {
                660.0
            })),
            50,
            0.35,
        )),
        UiCue::Confirm => tones.push((Box::new(SineWave::new(880.0)), 100, 0.5)),
        UiCue::Cancel => tones.push((Box::new(SawtoothWave::new(440.0)), 100, 0.3)),
        UiCue::EffectLevel { at_default } => tones.push((
            Box::new(SineWave::new(if at_default { 659.25 } else { 440.0 })),
            100,
            0.35,
        )),
        UiCue::TileDiscovery { has_item, has_door } => {
            if has_item {
                tones.push((Box::new(SineWave::new(1320.0)), 120, 0.45));
            }
            if has_door {
                tones.push((Box::new(SineWave::new(1760.0)), 120, 0.45));
            }
        }
        UiCue::TileUser => tones.push((Box::new(SineWave::new(880.0)), 120, 0.45)),
    }
    let master = if master.is_finite() {
        master.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let rate = tones
        .first()
        .map_or(48000.try_into().unwrap(), |(source, ..)| {
            source.sample_rate()
        });
    let mut samples = Vec::new();
    for (wave, milliseconds, gain) in tones {
        debug_assert_eq!(rate, wave.sample_rate());
        let count = (u64::from(rate.get()) * u64::from(milliseconds) / 1000) as usize;
        samples.extend(wave.take(count).enumerate().map(|(i, sample)| {
            sample * gain * (0.001 / gain).powf(i as f32 / count as f32) * master
        }));
    }
    SamplesBuffer::new(1.try_into().unwrap(), rate, samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pcm(cue: UiCue, master: f32) -> (u32, Vec<f32>) {
        let source = render(cue, master);
        assert_eq!(source.channels().get(), 1);
        (source.sample_rate().get(), source.collect())
    }

    fn energy(samples: &[f32], rate: u32, frequency: f32) -> f32 {
        let (real, imaginary) =
            samples
                .iter()
                .enumerate()
                .fold((0.0, 0.0), |(re, im), (i, sample)| {
                    let phase = std::f32::consts::TAU * frequency * i as f32 / rate as f32;
                    (re + sample * phase.cos(), im + sample * phase.sin())
                });
        real * real + imaginary * imaginary
    }

    #[test]
    fn coordinate_blip_uses_the_browser_triangle_pitch_and_duration() {
        let (rate, plain) = pcm(
            UiCue::Coordinates {
                near_structure: false,
            },
            1.0,
        );
        assert_eq!(plain, pcm(UiCue::Blip, 1.0).1);
        let (_, near) = pcm(
            UiCue::Coordinates {
                near_structure: true,
            },
            1.0,
        );
        assert_eq!(near.len(), plain.len());
        assert!((near.len() as f32 / rate as f32 - 0.05).abs() < 0.001);
        assert!(energy(&near, rate, 880.0) > energy(&near, rate, 660.0) * 10.0);
    }

    #[test]
    fn a_shared_item_and_door_square_keeps_both_complete_sequential_notes() {
        let (rate, both) = pcm(
            UiCue::TileDiscovery {
                has_item: true,
                has_door: true,
            },
            1.0,
        );
        let (_, item) = pcm(
            UiCue::TileDiscovery {
                has_item: true,
                has_door: false,
            },
            1.0,
        );
        let (_, door) = pcm(
            UiCue::TileDiscovery {
                has_item: false,
                has_door: true,
            },
            1.0,
        );
        assert_eq!(item.len(), rate as usize * 120 / 1000);
        assert_eq!(both.len(), item.len() + door.len());
        assert_eq!(&both[..item.len()], item);
        assert_eq!(&both[item.len()..], door);
        assert!(energy(&item, rate, 1320.0) > energy(&item, rate, 1760.0) * 100.0);
        assert!(energy(&door, rate, 1760.0) > energy(&door, rate, 1320.0) * 100.0);
    }

    #[test]
    fn effect_levels_keep_their_distinct_default_and_adjustment_tones() {
        for (at_default, frequency, other) in [(true, 659.25, 440.0), (false, 440.0, 659.25)] {
            let (rate, samples) = pcm(UiCue::EffectLevel { at_default }, 1.0);
            assert_eq!(samples.len(), rate as usize / 10);
            assert!(energy(&samples, rate, frequency) > energy(&samples, rate, other) * 100.0);
        }
    }

    #[test]
    fn confirmation_matches_the_browser_tone_and_master_gain_applies_to_all_cues() {
        let (rate, full) = pcm(UiCue::Confirm, 1.0);
        assert_eq!(full.len(), rate as usize / 10);
        assert!(energy(&full, rate, 880.0) > energy(&full, rate, 660.0) * 100.0);
        for cue in [
            UiCue::Blip,
            UiCue::Coordinates {
                near_structure: false,
            },
            UiCue::Coordinates {
                near_structure: true,
            },
            UiCue::Confirm,
            UiCue::Cancel,
            UiCue::EffectLevel { at_default: false },
            UiCue::EffectLevel { at_default: true },
            UiCue::TileDiscovery {
                has_item: true,
                has_door: true,
            },
        ] {
            let (_, full) = pcm(cue, 1.0);
            let (_, half) = pcm(cue, 0.5);
            assert!(full.iter().any(|sample| sample.abs() > 0.01));
            assert!(
                full.iter()
                    .zip(half)
                    .all(|(a, b)| (*a * 0.5 - b).abs() < 1e-6)
            );
            assert!(pcm(cue, 0.0).1.iter().all(|sample| *sample == 0.0));
        }
        assert!(
            pcm(
                UiCue::TileDiscovery {
                    has_item: false,
                    has_door: false
                },
                1.0
            )
            .1
            .is_empty()
        );
    }
}
