//! Apply shared server teleport phases to native audio and input presentation.

use super::*;
use chatgrid::teleport::TeleportAction;
use chatgrid::world_audio::{AudioPosition, FOOTSTEP_GAIN, WorldSoundCue, grid_hearing_radius};

impl App {
    pub(super) fn reset_teleport(&mut self) {
        self.teleport.reset();
        self.teleport_loop = None;
        if let Some(sounds) = &self.sounds {
            let scene = sounds.scene();
            if let Ok(mut scene) = scene.write() {
                scene.reset_presentation();
            }
        }
    }

    pub(super) fn handle_teleport(&mut self, packet: &Value) {
        let listener = self.state.player.as_ref().map(AudioPosition::from);
        match self.teleport.handle(packet, listener.as_ref()) {
            TeleportAction::Started { fade } => {
                self.release_piano_keys();
                self.walking_keys.clear();
                self.teleport_loop = self
                    .sounds
                    .as_ref()
                    .and_then(|sounds| sounds.loop_ui("teleport_start.ogg", 0.1).ok());
                if let Some(sounds) = &self.sounds {
                    let scene = sounds.scene();
                    if let Ok(mut scene) = scene.write() {
                        scene.reset_presentation();
                        if let Some(duration) = fade {
                            scene.set_transition_gain(0.0, duration);
                        }
                    }
                }
                self.tick_teleport();
            }
            TeleportAction::Arrived { fade } => {
                if let Some(sounds) = &self.sounds {
                    let scene = sounds.scene();
                    if let Ok(mut scene) = scene.write() {
                        scene.set_presentation_listener(None);
                        if let Some(duration) = fade {
                            scene.set_transition_gain(0.0, Duration::ZERO);
                            scene.set_transition_gain(1.0, duration);
                        }
                    }
                }
            }
            TeleportAction::Completed { message } => {
                self.reset_teleport();
                if self.preferences.sounds_enabled
                    && let Some(sounds) = &self.sounds
                {
                    let _ = sounds.play_world(&WorldSoundCue {
                        item_id: None,
                        sound: "/sounds/teleport.ogg".into(),
                        source: None,
                        gain: FOOTSTEP_GAIN,
                        range: grid_hearing_radius(&self.state),
                        layer: AudioLayer::Feedback,
                        preserve_stereo_at_source: true,
                    });
                }
                if let Some(message) = message {
                    self.say(&message, false);
                }
            }
            TeleportAction::Cancelled { message } => {
                self.reset_teleport();
                self.say(message.as_deref().unwrap_or("Teleport cancelled."), false);
            }
            TeleportAction::Ignored => {}
        }
    }

    pub(super) fn tick_teleport(&self) {
        if !self.teleport.is_active() {
            return;
        }
        if let Some(loop_player) = &self.teleport_loop {
            loop_player.set_volume(if self.preferences.sounds_enabled {
                1.0
            } else {
                0.0
            });
        }
        if let Some(sounds) = &self.sounds {
            let scene = sounds.scene();
            if let Ok(mut scene) = scene.write() {
                scene.set_presentation_listener(self.teleport.listener());
            }
        }
    }
}
