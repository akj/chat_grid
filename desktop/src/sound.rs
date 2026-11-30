mod clock;
mod effect_stream;
mod events;
mod loops;
mod output;
mod piano;
pub use output::OutputCandidate;
mod radios;

use crate::audio_render::StandardSource;
use crate::media::AssetCache;
use crate::session::{HttpContext, SessionState};
use crate::world_audio::{
    AudioLayer, AudioScene, AudioSettings, HEARING_RADIUS, SharedAudioScene, WorldSoundCue,
};
use rodio::buffer::SamplesBuffer;
use rodio::{Decoder, Source};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    io::Cursor,
    sync::{Arc, RwLock},
};

include!(concat!(env!("OUT_DIR"), "/sounds.rs"));

fn asset(name: &str) -> Option<&'static [u8]> {
    let name = name
        .strip_prefix("/sounds/")
        .or_else(|| name.strip_prefix("sounds/"))
        .unwrap_or(name);
    let index = SOUNDS.binary_search_by_key(&name, |(key, _)| key).ok()?;
    Some(SOUNDS[index].1)
}

fn decode_sample(name: &str) -> Result<Decoder<Cursor<&'static [u8]>>, String> {
    let bytes = asset(name).ok_or_else(|| format!("Unknown bundled sound: {name}"))?;
    Decoder::new(Cursor::new(bytes)).map_err(|error| error.to_string())
}

#[derive(Clone)]
enum SoundData {
    Bundled(&'static [u8]),
    Cached(Arc<[u8]>),
}
impl From<&'static [u8]> for SoundData {
    fn from(bytes: &'static [u8]) -> Self {
        Self::Bundled(bytes)
    }
}
impl AsRef<[u8]> for SoundData {
    fn as_ref(&self) -> &[u8] {
        match self {
            Self::Bundled(bytes) => bytes,
            Self::Cached(bytes) => bytes,
        }
    }
}

#[derive(Clone, Copy)]
pub enum UiCue {
    Blip,
    Cancel,
    EffectLevel { at_default: bool },
}

pub struct SoundPlayer {
    output: RefCell<output::Output>,
    scene: SharedAudioScene,
    events: RefCell<events::Events>,
    emitters: RefCell<loops::EmitterPlayback>,
    piano: RefCell<piano::Playback>,
    assets: RefCell<AssetCache>,
    auth_scope: Cell<Option<(u64, u64)>>,
    radios: RefCell<radios::RadioPlayback>,
}

impl SoundPlayer {
    pub fn new() -> Result<Self, String> {
        Self::with_output(None)
    }

    pub fn with_output(preferred: Option<&str>) -> Result<Self, String> {
        Ok(Self::with_engine(output::Output::new(preferred)?))
    }

    pub fn play(&self, name: &str, gain: f32) -> Result<(), String> {
        if !self.output.borrow().available() {
            return Ok(());
        }
        let decoder = decode_sample(name)?;
        self.mixer().add(decoder.amplify(gain.clamp(0.0, 1.0)));
        Ok(())
    }

    /// One UI queue keeps sequential beeps and pauses independent of world sources.
    pub fn ui_queue(&self) -> rodio::Player {
        rodio::Player::connect_new(&self.mixer())
    }

    pub fn append_ui_sample(&self, queue: &rodio::Player, name: &str) -> Result<(), String> {
        let source = decode_sample(name)?;
        queue.append(source);
        Ok(())
    }

    pub fn append_ui_pause(&self, queue: &rodio::Player, duration: std::time::Duration) {
        queue.append(
            rodio::source::Zero::new(output::CHANNELS, output::SAMPLE_RATE).take_duration(duration),
        );
    }

    pub fn mixer(&self) -> rodio::mixer::Mixer {
        self.output.borrow().mixer.clone()
    }

    pub fn from_output(candidate: OutputCandidate) -> Self {
        Self::with_engine(output::Output::from_candidate(candidate))
    }
    fn with_engine(output: output::Output) -> Self {
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        let emitters = RefCell::new(loops::EmitterPlayback::new(
            output.mixer.clone(),
            scene.clone(),
        ));
        let radios = RefCell::new(radios::RadioPlayback::new(
            output.mixer.clone(),
            scene.clone(),
        ));
        Self {
            radios,
            assets: RefCell::new(AssetCache::default()),
            auth_scope: Cell::new(None),
            output: RefCell::new(output),
            scene,
            events: RefCell::new(events::Events::default()),
            emitters,
            piano: Default::default(),
        }
    }
    pub fn output_matches(&self, preferred: Option<&str>) -> bool {
        self.output.borrow().matches(preferred)
    }

    pub fn apply_output(&self, candidate: OutputCandidate) {
        self.output.borrow_mut().apply(candidate);
    }
    pub fn set_mono(&self, mono: bool) {
        self.output.borrow().set_mono(mono);
    }
    pub fn recover_output(&self) {
        self.output.borrow_mut().recover();
    }

    pub fn play_ui_cue(&self, cue: UiCue, master: f32) {
        if !self.output.borrow().available() {
            return;
        }
        use rodio::source::{SawtoothWave, SineWave, TriangleWave};
        let (wave, duration, gain): (Box<dyn Source + Send>, f32, f32) = match cue {
            UiCue::Blip => (Box::new(TriangleWave::new(660.0)), 0.05, 0.35),
            UiCue::Cancel => (Box::new(SawtoothWave::new(440.0)), 0.1, 0.3),
            UiCue::EffectLevel { at_default } => (
                Box::new(SineWave::new(if at_default { 659.25 } else { 440.0 })),
                0.1,
                0.35,
            ),
        };
        let rate = wave.sample_rate();
        let count = (rate.get() as f32 * duration) as usize;
        let samples: Vec<f32> = wave
            .take(count)
            .enumerate()
            .map(|(i, sample)| {
                sample * gain * (0.001 / gain).powf(i as f32 / count as f32) * master
            })
            .collect();
        self.mixer()
            .add(SamplesBuffer::new(1.try_into().unwrap(), rate, samples));
    }

    pub fn play_locate(&self, position: crate::world_audio::AudioPosition) {
        use crate::world_audio::{AudioLayer, HEARING_RADIUS};
        let wave = rodio::source::SineWave::new(880.0);
        let rate = wave.sample_rate();
        let count = rate.get() as usize / 5;
        let samples: Vec<_> = wave
            .take(count)
            .enumerate()
            .map(|(i, sample)| sample * 0.002_f32.powf(i as f32 / count as f32))
            .collect();
        let tone = SamplesBuffer::new(1.try_into().unwrap(), rate, samples);
        self.mixer().add(StandardSource::new(
            tone,
            self.scene(),
            Some(position),
            HEARING_RADIUS,
            0.5,
            AudioLayer::World,
        ));
    }

    /// Return a stoppable handle for interface loops that bypass world fades.
    pub fn loop_ui(&self, name: &str, gain: f32) -> Result<rodio::Player, String> {
        if !self.output.borrow().available() {
            return Err("Playback output is unavailable.".into());
        }
        let bytes = asset(name).ok_or_else(|| format!("Unknown bundled sound: {name}"))?;
        let decoder = Decoder::new(Cursor::new(bytes)).map_err(|error| error.to_string())?;
        if decoder.channels().get() > 2 {
            return Err("Interface recordings must be mono or stereo.".into());
        }
        let gain = gain.clamp(0.0, 1.0)
            * if decoder.channels().get() == 1 {
                std::f32::consts::SQRT_2
            } else {
                1.0
            };
        let source = StandardSource::new(
            decoder.repeat_infinite(),
            self.scene(),
            None,
            HEARING_RADIUS,
            gain,
            AudioLayer::Feedback,
        );
        let player = rodio::Player::connect_new(&self.mixer());
        player.append(source);
        Ok(player)
    }

    pub fn scene(&self) -> SharedAudioScene {
        Arc::clone(&self.scene)
    }

    pub fn set_http_context(&self, context: Option<HttpContext>) {
        self.radios.borrow_mut().set_context(context.clone());
        self.assets.borrow_mut().set_context(context);
        self.sync_auth_scope();
    }

    fn sync_auth_scope(&self) {
        let scope = self.assets.borrow().live_scope();
        if self.auth_scope.replace(scope) != scope {
            self.events.borrow_mut().bind_scope(scope);
            self.piano.borrow_mut().reset();
            self.emitters.borrow_mut().reset();
            if let Ok(mut scene) = self.scene.write() {
                scene.reset_world();
            }
        }
    }

    pub fn update_world(
        &self,
        state: &SessionState,
        volumes: BTreeMap<String, f32>,
        settings: AudioSettings,
    ) {
        self.set_mono(settings.mono);
        if let Ok(mut scene) = self.scene.write() {
            scene.update(state, settings);
            scene.set_voice_gains(volumes);
        }
        self.events
            .borrow_mut()
            .update_warm(state, &self.assets.borrow());
        self.tick_world();
    }

    pub fn tick_world(&self) {
        self.sync_auth_scope();
        let ready = self
            .scene
            .read()
            .ok()
            .map(|scene| {
                self.events
                    .borrow_mut()
                    .ready_events(&scene, &mut self.assets.borrow_mut())
            })
            .unwrap_or_default();
        for event in ready {
            self.sync_auth_scope();
            if self.auth_scope.get() == event.scope {
                let _ = self.play_world(&event.cue);
            }
        }
        self.emitters
            .borrow_mut()
            .sync(&mut self.assets.borrow_mut());
        self.radios.borrow_mut().sync();
    }

    pub fn reset_world(&self) {
        self.events.borrow_mut().reset_world();
        self.piano.borrow_mut().reset();
        self.emitters.borrow_mut().reset();
        self.radios.borrow_mut().reset();
        if let Ok(mut scene) = self.scene.write() {
            scene.reset_world();
        }
    }

    pub fn piano_note_on(&self, note: &crate::piano::PianoNote) {
        self.piano
            .borrow_mut()
            .note_on(note, self.mixer(), self.scene());
    }

    pub fn piano_note_off(&self, sender: &str, item: &str, key: &str) {
        self.piano.borrow().note_off(sender, item, key);
    }

    /// Play a local, self-releasing property audition in the item's sound layer.
    pub fn piano_preview(&self, note: &crate::piano::PianoNote) {
        self.piano
            .borrow_mut()
            .preview(note, self.mixer(), self.scene());
    }

    pub fn piano_stop_source(&self, sender: &str, item: &str) {
        self.piano.borrow().stop_source(sender, item);
    }

    pub fn play_world(&self, cue: &WorldSoundCue) -> Result<(), String> {
        if !self.output.borrow().available() {
            return Ok(());
        }
        self.sync_auth_scope();
        if asset(&cue.sound).is_none()
            && self
                .scene
                .read()
                .ok()
                .is_none_or(|scene| scene.cue_mix(cue).gain <= 0.0)
        {
            return Ok(());
        }
        let clip = self.events.borrow_mut().prepare(
            &cue.sound,
            &mut self.assets.borrow_mut(),
            cue.item_id.is_some(),
        )?;
        let Some((clip, mono)) = clip else {
            if let Ok(scene) = self.scene.read() {
                self.events.borrow_mut().defer(cue, &scene);
            }
            return Ok(());
        };
        let gain = if mono && cue.source.is_none() {
            cue.gain * std::f32::consts::SQRT_2
        } else {
            cue.gain
        };
        let source = StandardSource::new(
            clip,
            self.scene(),
            cue.source.clone(),
            cue.range,
            gain,
            cue.layer,
        );
        self.mixer().add(
            source.preserve_stereo_at_source(cue.source.is_none() || cue.preserve_stereo_at_source),
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_web_cues_decode_without_a_playback_device() {
        assert_eq!(asset("chat.ogg"), asset("/sounds/chat.ogg"));
        assert_eq!(asset("chat.ogg"), asset("sounds/chat.ogg"));
        assert!(asset("../chat.ogg").is_none());
        for (name, bytes) in SOUNDS {
            assert!(
                Decoder::new(Cursor::new(*bytes)).unwrap().next().is_some(),
                "{name}"
            );
        }
    }
}
