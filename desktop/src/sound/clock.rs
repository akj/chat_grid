use super::{SoundPlayer, decode_sample};
use crate::audio_render::StandardSource;
use crate::world_audio::{AudioLayer, AudioPosition, SharedAudioScene};
use rodio::Source;
use serde_json::Value;

impl SoundPlayer {
    pub fn play_clock(&self, packet: &Value) {
        if self.output.borrow().available()
            && let Some(phrase) = clock_phrase(packet, self.scene())
        {
            self.mixer().add(phrase);
        }
    }
}

fn clock_phrase(packet: &Value, scene: SharedAudioScene) -> Option<impl Source + use<>> {
    let position = AudioPosition::from_packet(packet)?;
    let range = packet["range"]
        .as_f64()
        .unwrap_or(scene.read().ok()?.hearing_radius());
    let generation = scene.read().ok()?.world_generation();
    let words = packet["sounds"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .filter(|path| path.starts_with("/sounds/clock/"))
        .filter_map(|path| decode_sample(path).ok())
        .filter(|clip| clip.channels().get() <= 2)
        .map(|clip| {
            StandardSource::new(
                clip,
                scene.clone(),
                Some(position.clone()),
                range,
                1.0,
                AudioLayer::World,
            )
        })
        .collect::<Vec<_>>();
    let audible = move || {
        scene.read().is_ok_and(|scene| {
            scene.world_generation() == generation
                && scene.mix(&position, range, 1.0, AudioLayer::World).gain > 0.0
        })
    };
    Some(rodio::source::from_iter(
        words.into_iter().take_while(move |_| audible()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::SessionState;
    use crate::world_audio::AudioSettings;
    use serde_json::json;

    fn scene() -> SharedAudioScene {
        let mut state = SessionState::default();
        state
            .apply(&json!({"type":"welcome","player":{"id":"me","facingDeg":0,"acousticZoneId":"floor:0","x":0,"y":0,"z":0},"users":[]}))
            .unwrap();
        let scene = SharedAudioScene::default();
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        scene
    }

    fn packet(words: &[&str]) -> Value {
        let sounds: Vec<_> = words
            .iter()
            .map(|word| format!("/sounds/clock/el640/{word}.ogg"))
            .collect();
        json!({"type":"item_clock_announce","x":0,"y":0,"z":0,"acousticZoneId":"floor:0","range":10,"sounds": sounds})
    }

    #[test]
    fn clock_sequences_preserve_alarm_and_hour_markers_and_word_order() {
        let scene = scene();
        for words in [
            ["announcement", "its", "1", "o", "5", "PM", "alarm"].as_slice(),
            &["hour1", "its", "12", "AM", "hour2"],
        ] {
            let actual: Vec<_> = clock_phrase(&packet(words), scene.clone())
                .unwrap()
                .collect();
            let expected: Vec<_> = words
                .iter()
                .flat_map(|word| {
                    let samples: Vec<_> = clock_phrase(&packet(&[word]), scene.clone())
                        .unwrap()
                        .collect();
                    assert!(samples.iter().any(|sample| sample.abs() > 0.001), "{word}");
                    samples
                })
                .collect();
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn out_of_range_or_restored_clocks_do_not_queue_later_words() {
        let scene = scene();
        let mut event = packet(&["its", "1", "PM"]);
        event["z"] = json!(11);
        assert!(
            clock_phrase(&event, scene.clone())
                .unwrap()
                .next()
                .is_none()
        );
        event["z"] = json!(0);
        let mut source = clock_phrase(&event, scene.clone()).unwrap();
        assert!(source.next().is_some());
        scene.write().unwrap().reset_world();
        assert!(source.take(1024).count() < 1024);
    }
}
