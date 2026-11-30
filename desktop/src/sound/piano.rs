//! Polyphonic piano and percussion voices mixed into the spatial item layer.
mod drum;
mod tone;
use self::{drum::Drum, tone::Tone};
use crate::{audio_render::StandardSource, piano::PianoNote, world_audio::SharedAudioScene};
use rodio::{Source, mixer::Mixer};
use std::{
    num::{NonZeroU16, NonZeroU32},
    sync::{
        Arc, Weak,
        atomic::{AtomicU8, Ordering},
    },
    time::Duration,
};

const HELD: u8 = 0;
const RELEASE: u8 = 1;
const STOP: u8 = 2;
const MAX_VOICES: usize = 128;
// The web property editor releases its local audition after 320 ms.
const PREVIEW_FRAMES: u64 = 320 * tone::RATE as u64 / 1000;

enum Instrument {
    Melodic(Tone),
    Percussion(Drum),
}
struct Voice {
    instrument: Instrument,
    gate: Arc<AtomicU8>,
    frames: u64,
    release_frame: Option<u64>,
}
impl Voice {
    fn new(note: &PianoNote) -> Option<Self> {
        let instrument = if note.instrument == "drum_kit" {
            Instrument::Percussion(Drum::new(note))
        } else {
            Instrument::Melodic(Tone::new(note)?)
        };
        Some(Self {
            instrument,
            gate: Arc::new(AtomicU8::new(HELD)),
            frames: 0,
            release_frame: None,
        })
    }
}
impl Iterator for Voice {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.release_frame == Some(self.frames) {
            self.gate.fetch_max(RELEASE, Ordering::Relaxed);
        }
        let gate = self.gate.load(Ordering::Relaxed);
        if gate == STOP {
            return None;
        }
        let t = self.frames as f32 / tone::RATE;
        self.frames += 1;
        match &mut self.instrument {
            Instrument::Melodic(tone) => tone.sample(t, gate == RELEASE),
            Instrument::Percussion(drum) => drum.sample(t),
        }
    }
}
impl Source for Voice {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> NonZeroU16 {
        NonZeroU16::MIN
    }
    fn sample_rate(&self) -> NonZeroU32 {
        NonZeroU32::new(tone::RATE as u32).unwrap()
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

struct Slot {
    sender: String,
    item: String,
    key: String,
    gate: Weak<AtomicU8>,
}
#[derive(Default)]
pub(super) struct Playback {
    voices: Vec<Slot>,
}
impl Playback {
    pub(super) fn note_on(&mut self, note: &PianoNote, mixer: Mixer, scene: SharedAudioScene) {
        self.play(note, mixer, scene, None);
    }
    pub(super) fn preview(&mut self, note: &PianoNote, mixer: Mixer, scene: SharedAudioScene) {
        self.play(note, mixer, scene, Some(PREVIEW_FRAMES));
    }
    fn play(
        &mut self,
        note: &PianoNote,
        mixer: Mixer,
        scene: SharedAudioScene,
        release_frame: Option<u64>,
    ) {
        let Some(mut voice) = Voice::new(note) else {
            return;
        };
        voice.release_frame = release_frame;
        self.voices.retain(|slot| slot.gate.strong_count() > 0);
        for slot in &self.voices {
            if slot.sender == note.sender_id
                && slot.item == note.item_id
                && (slot.key == note.key_id || note.voice_mode == "mono")
                && let Some(gate) = slot.gate.upgrade()
            {
                gate.fetch_max(RELEASE, Ordering::Relaxed);
            }
        }
        if self.voices.len() >= MAX_VOICES {
            let index = self
                .voices
                .iter()
                .position(|slot| {
                    slot.gate
                        .upgrade()
                        .is_none_or(|g| g.load(Ordering::Relaxed) != HELD)
                })
                .unwrap_or(0);
            if let Some(gate) = self.voices.remove(index).gate.upgrade() {
                gate.store(STOP, Ordering::Relaxed);
            }
        }
        self.voices.push(Slot {
            sender: note.sender_id.clone(),
            item: note.item_id.clone(),
            key: note.key_id.clone(),
            gate: Arc::downgrade(&voice.gate),
        });
        mixer.add(StandardSource::for_piano(
            voice,
            scene,
            note.item_id.clone(),
            note.position.clone(),
            note.emit_range.into(),
        ));
    }
    pub(super) fn note_off(&self, sender: &str, item: &str, key: &str) {
        for slot in &self.voices {
            if slot.sender == sender
                && slot.item == item
                && slot.key == key
                && let Some(gate) = slot.gate.upgrade()
            {
                gate.fetch_max(RELEASE, Ordering::Relaxed);
            }
        }
    }
    pub(super) fn stop_source(&self, sender: &str, item: &str) {
        for slot in &self.voices {
            if slot.sender == sender
                && slot.item == item
                && let Some(gate) = slot.gate.upgrade()
            {
                gate.store(STOP, Ordering::Relaxed);
            }
        }
    }
    pub(super) fn reset(&mut self) {
        for slot in self.voices.drain(..) {
            if let Some(gate) = slot.gate.upgrade() {
                gate.store(STOP, Ordering::Relaxed);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world_audio::AudioPosition;
    use std::collections::BTreeSet;

    fn note(instrument: &str) -> PianoNote {
        PianoNote {
            sender_id: "a".into(),
            item_id: "keys".into(),
            key_id: "KeyA".into(),
            midi: 69,
            instrument: instrument.into(),
            voice_mode: "poly".into(),
            attack: 1,
            decay: 45,
            release: 1,
            brightness: 55,
            position: AudioPosition {
                x: 0.0,
                y: 0.0,
                z: 0.0,
                acoustic_zone_id: "floor:0".into(),
            },
            emit_range: 20.0,
        }
    }
    #[test]
    fn audition_releases_on_the_web_timeout_and_finishes_its_envelope() {
        let mut voice = Voice::new(&note("organ")).unwrap();
        voice.release_frame = Some(PREVIEW_FRAMES);
        assert_eq!(voice.by_ref().take(PREVIEW_FRAMES as usize).count(), 15360);
        assert_eq!(voice.gate.load(Ordering::Relaxed), HELD);
        assert!(voice.next().is_some());
        assert_eq!(voice.gate.load(Ordering::Relaxed), RELEASE);
        assert!((1000..8000).contains(&voice.take(48_000).count()));
    }

    #[test]
    fn melodic_presets_sound_distinct_and_release() {
        let mut signatures = BTreeSet::new();
        for instrument in [
            "piano",
            "electric_piano",
            "guitar",
            "organ",
            "bass",
            "violin",
            "synth_lead",
            "brass",
            "nintendo",
        ] {
            let mut voice = Voice::new(&note(instrument)).unwrap();
            let samples: Vec<_> = voice.by_ref().take(4800).collect();
            assert!(samples.iter().all(|v| v.is_finite()));
            assert!(samples.iter().any(|v| v.abs() > 0.01), "{instrument}");
            signatures.insert(samples[2000].to_bits());
            voice.gate.store(RELEASE, Ordering::Relaxed);
            let tail = voice.take(48_000).count();
            assert!((1000..8000).contains(&tail), "{instrument}: {tail}");
        }
        assert_eq!(signatures.len(), 9);
    }

    #[test]
    fn drum_kit_has_fourteen_distinct_finite_hits() {
        let mut signatures = BTreeSet::new();
        for midi in 56..70 {
            let mut n = note("drum_kit");
            n.midi = midi;
            let samples: Vec<_> = Voice::new(&n).unwrap().take(96_000).collect();
            assert!(samples.len() < 96_000 && samples.iter().all(|s| s.is_finite()));
            assert!(samples.iter().any(|s| s.abs() > 0.001));
            signatures.insert(samples[250].to_bits());
        }
        assert_eq!(signatures.len(), 14);
    }

    #[test]
    fn mono_replacement_stop_and_reset_are_scoped() {
        let mut playback = Playback::default();
        let (mixer, _output) =
            rodio::mixer::mixer(2.try_into().unwrap(), 48000.try_into().unwrap());
        let scene = SharedAudioScene::default();
        let mut n = note("organ");
        n.voice_mode = "mono".into();
        playback.note_on(&n, mixer.clone(), scene.clone());
        n.sender_id = "b".into();
        playback.note_on(&n, mixer.clone(), scene.clone());
        n.sender_id = "a".into();
        n.key_id = "KeyS".into();
        playback.note_on(&n, mixer, scene);
        let gates: Vec<_> = playback
            .voices
            .iter()
            .map(|s| s.gate.upgrade().unwrap())
            .collect();
        assert_eq!(gates[0].load(Ordering::Relaxed), RELEASE);
        assert_eq!(gates[1].load(Ordering::Relaxed), HELD);
        playback.note_off("a", "keys", "KeyS");
        assert_eq!(gates[2].load(Ordering::Relaxed), RELEASE);
        playback.stop_source("a", "keys");
        assert_eq!(gates[2].load(Ordering::Relaxed), STOP);
        assert_eq!(gates[1].load(Ordering::Relaxed), HELD);
        playback.reset();
        assert_eq!(gates[1].load(Ordering::Relaxed), STOP);
    }

    #[test]
    fn a_held_note_follows_its_carrier_across_the_listener_and_out_of_range() {
        use crate::session::SessionState;
        use crate::world_audio::AudioSettings;
        use serde_json::json;
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"items":[{"id":"keys","type":"piano","x":0,"y":0,"z":0,"carrierId":"other"}]})).unwrap();
        let scene = SharedAudioScene::default();
        let mut move_carrier = |x: i32, z: i32| {
            state.users.insert(
                "other".into(),
                json!({"id":"other","x":x,"y":0,"z":z,"acousticZoneId":format!("floor:{z}")}),
            );
            scene.write().unwrap().update(
                &state,
                AudioSettings {
                    hrtf: false,
                    ..Default::default()
                },
            );
        };
        move_carrier(8, 0);
        let n = note("organ");
        let mut pcm = StandardSource::for_piano(
            Voice::new(&n).unwrap(),
            scene.clone(),
            n.item_id.clone(),
            n.position.clone(),
            20.0,
        );
        let mut energy = || {
            // Skip the positional gain/pan transition, then measure both channels.
            pcm.by_ref().take(16000).for_each(drop);
            let mut channels = [0.0f32; 2];
            for (i, sample) in pcm.by_ref().take(4800).enumerate() {
                channels[i % 2] += sample * sample;
            }
            channels
        };
        let [l, r] = energy();
        assert!(r > l * 2.0 && r > 0.001, "east: {l}, {r}");
        move_carrier(-8, 0);
        let [l, r] = energy();
        assert!(l > r * 2.0 && l > 0.001, "west: {l}, {r}");
        move_carrier(0, 25);
        // The global spatial layer fades an existing voice over 200 ms.
        // Allow several time constants before measuring steady-state silence.
        for _ in 0..3 {
            energy();
        }
        let [l, r] = energy();
        assert!(l + r < 0.00001, "above range: {l}, {r}");
        state.items.remove("keys");
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        assert!(
            pcm.take(300).count() < 300,
            "a removed instrument must end its held voice"
        );
    }
}
