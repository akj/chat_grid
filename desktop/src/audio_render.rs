//! Shared standard stereo rendering for confirmed world sources and voice PCM.

use crate::binaural::{Bearing, Binaural};
use crate::world_audio::OutputMode;
use crate::world_audio::{AudioLayer, AudioPosition, SharedAudioScene, SpatialMix};
use rodio::Source;
use std::time::Duration;

/// Smooth gain and equal-power stereo balance without browser distance attenuation.
/// Mono input uses equal-power stereo gains; stereo input preserves its center balance.
pub struct StandardSource<I: Source> {
    input: I,
    scene: SharedAudioScene,
    position: Option<AudioPosition>,
    user: Option<String>,
    emitter: Option<String>,
    instrument: Option<String>,
    world_generation: u64,
    filters: [Lowpass; 2],
    binaural: Option<Binaural>,
    wet: f32,
    preserve_at_source: bool,
    tail_left: usize,
    cutoff: f32,
    range: f64,
    base_gain: f32,
    layer: AudioLayer,
    right: Option<f32>,
    frames: usize,
    target: SpatialMix,
    gain: f32,
    transition_gain: f32,
    pan: f32,
}

impl<I: Source> StandardSource<I> {
    pub fn new(
        input: I,
        scene: SharedAudioScene,
        position: Option<AudioPosition>,
        range: f64,
        base_gain: f32,
        layer: AudioLayer,
    ) -> Self {
        assert!(
            input.channels().get() <= 2,
            "StandardSource requires mono or stereo PCM"
        );
        let (target, world_generation) = scene
            .read()
            .map(|scene| {
                let mix = match &position {
                    Some(position) => scene.mix(position, range, base_gain, layer),
                    None => scene.local_mix(base_gain, layer),
                };
                (mix, scene.world_generation())
            })
            .unwrap_or((SpatialMix::default(), 0));
        let gain = if position.is_none() { target.gain } else { 0.0 };
        Self {
            input,
            scene,
            preserve_at_source: position.is_none() || matches!(layer, AudioLayer::Item),
            position,
            user: None,
            emitter: None,
            instrument: None,
            world_generation,
            filters: [Lowpass::default(); 2],
            binaural: None,
            wet: 0.0,
            tail_left: 0,
            cutoff: target.lowpass_hz,
            range,
            base_gain,
            layer,
            right: None,
            frames: 0,
            target,
            gain,
            transition_gain: 1.0,
            pan: target.pan,
        }
    }

    pub fn preserve_stereo_at_source(mut self, enabled: bool) -> Self {
        self.preserve_at_source = enabled;
        self
    }

    pub fn for_user(
        input: I,
        scene: SharedAudioScene,
        user_id: String,
        range: f64,
        base_gain: f32,
    ) -> Self {
        let mut source = Self::new(input, scene, None, range, base_gain, AudioLayer::Voice);
        source.user = Some(user_id);
        source.preserve_at_source = false;
        source.gain = 0.0;
        source
    }

    pub fn for_emitter(input: I, scene: SharedAudioScene, id: String, layer: AudioLayer) -> Self {
        let mut source = Self::new(input, scene, None, 20.0, 1.0, layer);
        source.emitter = Some(id);
        source.gain = 0.0;
        source
    }

    pub fn for_piano(
        input: I,
        scene: SharedAudioScene,
        item: String,
        position: AudioPosition,
        range: f64,
    ) -> Self {
        let mut source = Self::new(input, scene, Some(position), range, 1.0, AudioLayer::Item);
        source.instrument = Some(item);
        source
    }

    fn resolve_mix(&self) -> Option<(SpatialMix, f32)> {
        let scene = self.scene.read().ok()?;
        if self.user.is_none() && self.world_generation != scene.world_generation() {
            return None;
        }
        let mix = if let Some(user) = &self.user {
            scene.mix_user(user, self.range, self.base_gain, self.layer)
        } else if let Some(emitter) = &self.emitter {
            scene.mix_emitter(emitter)
        } else if let Some(position) = self
            .instrument
            .as_deref()
            .and_then(|id| scene.instrument_position(id))
        {
            scene.mix(position, self.range, self.base_gain, self.layer)
        } else if let Some(position) = &self.position {
            scene.mix(position, self.range, self.base_gain, self.layer)
        } else {
            scene.local_mix(self.base_gain, self.layer)
        };
        Some((mix, scene.transition_gain(self.layer)))
    }
}

impl<I: Source> Iterator for StandardSource<I> {
    type Item = f32;

    fn next(&mut self) -> Option<Self::Item> {
        if let Some(right) = self.right.take() {
            return Some(right);
        }
        let input = self.input.next();
        let sample = match input {
            Some(sample) => sample,
            None if self.tail_left > 0 => {
                self.tail_left -= 1;
                0.0
            }
            None => return None,
        };
        let (left, right) = if self.input.channels().get() == 1 {
            let sample = sample * std::f32::consts::FRAC_1_SQRT_2;
            (sample, sample)
        } else {
            (sample, self.input.next().unwrap_or(0.0))
        };
        if self.frames.is_multiple_of(128) {
            (self.target, self.transition_gain) = self.resolve_mix()?;
            let smoothing = 1.0 - (-128.0 / (self.input.sample_rate().get() as f32 * 0.02)).exp();
            self.cutoff += (self.target.lowpass_hz - self.cutoff) * smoothing;
            for filter in &mut self.filters {
                filter.configure(self.cutoff, self.input.sample_rate().get() as f32);
            }
        }
        self.frames = self.frames.wrapping_add(1);
        let smoothing = 1.0 - (-1.0 / (self.input.sample_rate().get() as f32 * (0.2 / 3.0))).exp();
        self.gain += (self.target.gain - self.gain) * smoothing;
        self.pan += (self.target.pan - self.pan) * smoothing;
        let left = self.filters[0].sample(left);
        let right = self.filters[1].sample(right);
        let bearing = match self.target.output {
            OutputMode::Binaural(Some(bearing)) => Some(bearing),
            OutputMode::Binaural(None) if !self.preserve_at_source => Some(Bearing::default()),
            _ => None,
        };
        let mut dry = if self.target.output == OutputMode::Mono {
            let mono = if self.input.channels().get() == 1 {
                left
            } else {
                (left + right) * 0.5
            };
            [mono, mono]
        } else {
            stereo_balance(left, right, self.pan)
        };
        if let Some(bearing) = bearing {
            if self.binaural.is_none() {
                self.binaural = Some(Binaural::new(self.input.sample_rate().get(), bearing));
            }
            self.binaural.as_mut().unwrap().aim(bearing);
            self.wet = (self.wet + 1.0 / 128.0).min(1.0);
        } else {
            self.wet = (self.wet - 1.0 / 128.0).max(0.0);
        }
        if self.wet > 0.0
            && let Some(filter) = &mut self.binaural
        {
            let mono = if self.input.channels().get() == 1 {
                left * std::f32::consts::SQRT_2
            } else {
                (left + right) * 0.5
            };
            let hrtf = filter.sample(mono);
            for i in 0..2 {
                dry[i] += self.wet * (hrtf[i] - dry[i]);
            }
            if input.is_some() {
                self.tail_left = filter.tail_len();
            }
        } else {
            self.binaural = None;
            self.tail_left = 0;
        }
        let [left, right] = dry;
        self.right = Some(right * self.gain * self.transition_gain);
        Some(left * self.gain * self.transition_gain)
    }
}

impl<I: Source> Source for StandardSource<I> {
    fn current_span_len(&self) -> Option<usize> {
        self.input.current_span_len().map(|len| {
            len * (2 / self.input.channels().get() as usize)
                + usize::from(self.right.is_some())
                + if len == 0 { 2 * self.tail_left } else { 0 }
        })
    }
    fn channels(&self) -> std::num::NonZeroU16 {
        std::num::NonZeroU16::new(2).unwrap()
    }
    fn sample_rate(&self) -> std::num::NonZeroU32 {
        self.input.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.input.total_duration()
    }
}

/// Preserve source stereo at center and fold channels towards the selected side.
pub fn stereo_balance(left: f32, right: f32, pan: f32) -> [f32; 2] {
    let pan = pan.clamp(-1.0, 1.0);
    if pan <= 0.0 {
        let angle = (pan + 1.0) * std::f32::consts::FRAC_PI_2;
        [left + right * angle.cos(), right * angle.sin()]
    } else {
        let angle = pan * std::f32::consts::FRAC_PI_2;
        [left * angle.cos(), right + left * angle.sin()]
    }
}

#[derive(Clone, Copy)]
struct Lowpass {
    coefficients: [f32; 5],
    history: [f32; 2],
}

impl Default for Lowpass {
    fn default() -> Self {
        Self {
            coefficients: [1.0, 0.0, 0.0, 0.0, 0.0],
            history: [0.0; 2],
        }
    }
}

impl Lowpass {
    fn configure(&mut self, cutoff: f32, sample_rate: f32) {
        if cutoff >= 19_999.0 {
            self.coefficients = [1.0, 0.0, 0.0, 0.0, 0.0];
            self.history = [0.0; 2];
            return;
        }
        let frequency =
            2.0 * std::f32::consts::PI * cutoff.clamp(20.0, sample_rate * 0.499) / sample_rate;
        let alpha = frequency.sin() / (2.0 * 10.0_f32.powf(1.0 / 20.0));
        let denominator = 1.0 + alpha;
        self.coefficients = [
            (1.0 - frequency.cos()) / (2.0 * denominator),
            (1.0 - frequency.cos()) / denominator,
            (1.0 - frequency.cos()) / (2.0 * denominator),
            -2.0 * frequency.cos() / denominator,
            (1.0 - alpha) / denominator,
        ];
    }

    fn sample(&mut self, input: f32) -> f32 {
        let [b0, b1, b2, a1, a2] = self.coefficients;
        let output = b0 * input + self.history[0];
        self.history[0] = b1 * input - a1 * output + self.history[1];
        self.history[1] = b2 * input - a2 * output;
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::SessionState;
    use crate::world_audio::{AudioScene, AudioSettings};
    use rodio::buffer::SamplesBuffer;
    use serde_json::json;
    use std::{
        num::NonZero,
        sync::{Arc, RwLock},
    };

    #[test]
    fn colocated_stereo_survives_hrtf_and_mono_centers_both_channels() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"me","x":0,"y":0,"z":0,"facingDeg":90,"acousticZoneId":"floor:0"}})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        let mut settings = AudioSettings {
            hrtf: true,
            ..Default::default()
        };
        scene.write().unwrap().update(&state, settings);
        let position = AudioPosition::from(state.player.as_ref().unwrap());
        let east = AudioPosition {
            x: 3.0,
            ..position.clone()
        };
        let mix = scene
            .read()
            .unwrap()
            .mix(&east, 20.0, 1.0, AudioLayer::World);
        assert_eq!(mix.output, OutputMode::Binaural(Some(Bearing::default())));
        let pcm = SamplesBuffer::new(
            NonZero::new(2).unwrap(),
            NonZero::new(44100).unwrap(),
            [1.0f32, 0.25].repeat(2000),
        );
        let mut source = StandardSource::new(
            pcm,
            scene.clone(),
            Some(position),
            20.0,
            1.0,
            AudioLayer::Item,
        );
        let left = source.nth(1024).unwrap();
        let right = source.next().unwrap();
        assert!(left > 0.0 && (right / left - 0.25).abs() < 0.0001);
        assert!(source.binaural.is_none());
        settings.mono = true;
        scene.write().unwrap().update(&state, settings);
        assert_eq!(source.nth(1024), source.next());
    }

    #[test]
    fn teleport_fade_silences_binaural_world_audio_but_keeps_feedback() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"me","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        scene.write().unwrap().update(
            &state,
            AudioSettings {
                hrtf: true,
                ..Default::default()
            },
        );
        let position = AudioPosition {
            x: 3.0,
            ..AudioPosition::from(state.player.as_ref().unwrap())
        };
        let energy = |layer| {
            let input = SamplesBuffer::new(
                NonZero::new(1).unwrap(),
                NonZero::new(44100).unwrap(),
                vec![0.5; 1000],
            );
            StandardSource::new(
                input,
                scene.clone(),
                Some(position.clone()),
                20.0,
                1.0,
                layer,
            )
            .map(f32::abs)
            .sum::<f32>()
        };
        assert!(energy(AudioLayer::World) > 1.0);
        scene
            .write()
            .unwrap()
            .set_transition_gain(0.0, std::time::Duration::ZERO);
        for layer in [AudioLayer::World, AudioLayer::Item, AudioLayer::Voice] {
            assert_eq!(energy(layer), 0.0);
        }
        assert!(energy(AudioLayer::Feedback) > 1.0);
    }
    #[test]
    fn stereo_balance_keeps_original_channels_at_center_and_folds_at_edges() {
        for (pan, expected) in [(0.0, [1.0, 2.0]), (-1.0, [3.0, 0.0]), (1.0, [0.0, 3.0])] {
            let actual = stereo_balance(1.0, 2.0, pan);
            assert!((actual[0] - expected[0]).abs() < 0.00001);
            assert!((actual[1] - expected[1]).abs() < 0.00001);
        }
    }

    #[test]
    fn an_existing_source_fades_out_when_its_layer_is_muted() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        let input = SamplesBuffer::new(
            NonZero::new(2).unwrap(),
            NonZero::new(48_000).unwrap(),
            vec![1.0; 100_000],
        );
        let mut source =
            StandardSource::new(input, scene.clone(), None, 20.0, 1.0, AudioLayer::World);
        assert!((source.next().unwrap() - 1.0).abs() < 0.0001);
        scene.write().unwrap().update(
            &state,
            AudioSettings {
                world_enabled: false,
                ..Default::default()
            },
        );
        let last = source.by_ref().last().unwrap();
        assert!(last.abs() < 0.0001, "{last}");
    }

    #[test]
    fn mono_pcm_expands_to_two_channels_without_losing_the_last_sample() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        let input = SamplesBuffer::new(
            NonZero::new(1).unwrap(),
            NonZero::new(48_000).unwrap(),
            vec![1.0, 0.5],
        );
        let mut source = StandardSource::new(input, scene, None, 20.0, 1.0, AudioLayer::World);
        assert_eq!(source.channels().get(), 2);
        assert_eq!(source.current_span_len(), Some(4));
        let left = source.next().unwrap();
        assert!((left - std::f32::consts::FRAC_1_SQRT_2).abs() < 0.0001);
        source.next().unwrap();
        source.next().unwrap();
        assert_eq!(source.current_span_len(), Some(1));
        let final_right = source.next().unwrap();
        assert!((final_right - std::f32::consts::FRAC_1_SQRT_2 * 0.5).abs() < 0.0001);
        assert!(source.next().is_none());
    }

    #[test]
    fn restore_invalidates_recorded_cues_without_dropping_live_voice_sources() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"users":[{"id":"peer","x":1,"y":0,"z":0,"acousticZoneId":"floor:0"}]})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        let input = SamplesBuffer::new(
            NonZero::new(2).unwrap(),
            NonZero::new(48_000).unwrap(),
            vec![1.0; 10_000],
        );
        let mut cue = StandardSource::new(
            input.clone(),
            scene.clone(),
            None,
            20.0,
            1.0,
            AudioLayer::World,
        );
        let mut voice = StandardSource::for_user(input, scene.clone(), "peer".into(), 20.0, 1.0);
        scene.write().unwrap().reset_world();
        assert!(cue.next().is_none());
        assert_eq!(voice.by_ref().take(1_000).count(), 1_000);
    }

    #[test]
    fn lowpass_reduces_high_frequency_energy_without_muting_low_tones() {
        fn energy(frequency: f32) -> f32 {
            let mut filter = Lowpass::default();
            filter.configure(800.0, 48_000.0);
            (0..4_800)
                .map(|sample| {
                    let input =
                        (2.0 * std::f32::consts::PI * frequency * sample as f32 / 48_000.0).sin();
                    filter.sample(input).powi(2)
                })
                .sum::<f32>()
                / 4_800.0
        }
        assert!(energy(200.0) > 0.4);
        assert!(energy(8_000.0) < 0.001);
    }
}
