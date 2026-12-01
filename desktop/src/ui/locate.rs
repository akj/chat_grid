//! Play a local bearing cue and read the grid's canonical nearest-target description.
use super::App;
use crate::sound::UiCue;
use chatgrid::world_audio::AudioPosition;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Target {
    x: i32,
    y: i32,
    z: i32,
    description: String,
}

impl App {
    pub(super) fn locate_result(&mut self, packet: &Value) {
        let Some(player) = &self.state.player else {
            return;
        };
        let Ok(target) = serde_json::from_value::<Target>(packet["target"].clone()) else {
            self.say(
                if packet["kind"] == "item" {
                    "No items to locate."
                } else {
                    "No users to locate."
                },
                true,
            );
            self.ui_cue(UiCue::Cancel);
            return;
        };
        let mut position = AudioPosition::from(player);
        position.x = target.x.into();
        position.y = target.y.into();
        position.z = target.z.into();
        if self.preferences.sounds_enabled
            && let Some(audio) = &self.sounds
        {
            audio.play_locate(position);
        }
        self.say(&target.description, true);
    }
}
