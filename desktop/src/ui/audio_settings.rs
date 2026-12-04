//! Apply local audio settings only after native forms have released their event loop.
use super::{App, Preferences};

impl App {
    pub(super) fn apply_settings(&mut self, mut preferences: Preferences) {
        // Calibration can finish while Settings is open; its live gain is authoritative.
        preserve_live_settings(&mut preferences, &self.preferences);
        let prepared = (|| {
            let output = prepare_output(
                self.sounds.as_ref(),
                self.preferences.output_device.as_deref(),
                preferences.output_device.as_deref(),
            )?;
            let input = self
                .input
                .prepare_device(preferences.input_device.as_deref())?;
            Ok::<_, String>((input, output))
        })();
        let (input, output) = match prepared {
            Ok(prepared) => prepared,
            Err(error) => {
                self.say(&format!("Could not change audio devices. {error}"), true);
                return;
            }
        };
        let input_changed = input.changed;
        let fallback = input.fallback || output.as_ref().is_some_and(|output| output.fallback);
        let _input_handoff = match self.input.apply_device(input) {
            Ok(handoff) => handoff,
            Err(error) => {
                self.say(&error, true);
                return;
            }
        };
        if let Some(output) = output {
            if let Some(sounds) = &self.sounds {
                sounds.apply_output(output);
            } else {
                self.sounds = Some(crate::sound::SoundPlayer::from_output(output));
            }
        }
        if input_changed {
            self.calibration = None;
            if self.monitor.take().is_some()
                && let Some(sounds) = &self.sounds
            {
                match crate::input_audio::Monitor::start(
                    self.input.clone(),
                    sounds.mixer(),
                    preferences.master_gain,
                ) {
                    Ok(monitor) => self.monitor = Some(monitor),
                    Err(error) => self.say(
                        &format!("Microphone loopback could not restart. {error}"),
                        true,
                    ),
                }
            }
        }
        self.preferences = preferences;
        if fallback {
            self.say(
                "Selected audio device is unavailable. Using system default.",
                true,
            );
        }
        self.update_audio_scene();
        if let Err(error) = self.preferences.save() {
            self.say(&format!("Could not save settings. {error}"), true);
        }
    }
}

// These fields are managed outside Settings and can change while its form is open.
fn preserve_live_settings(draft: &mut Preferences, current: &Preferences) {
    draft.microphone_gain = current.microphone_gain;
    draft.hrtf = current.hrtf;
    draft.mono = current.mono;
    draft.world_enabled = current.world_enabled;
    draft.item_enabled = current.item_enabled;
    draft.media_enabled = current.media_enabled;
    draft.voice_enabled = current.voice_enabled;
    draft.listen = current.listen.clone();
    draft.effect_levels.clone_from(&current.effect_levels);
}

// An unavailable unchanged output must not prevent saving independent local preferences.
fn prepare_output(
    sounds: Option<&crate::sound::SoundPlayer>,
    previous: Option<&str>,
    requested: Option<&str>,
) -> Result<Option<crate::sound::OutputCandidate>, String> {
    if sounds.map_or_else(
        || previous == requested,
        |sounds| sounds.output_matches(requested),
    ) {
        Ok(None)
    } else {
        crate::sound::OutputCandidate::prepare(requested).map(Some)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_save_preserves_live_capture_and_personal_listening_changes() {
        let mut current = Preferences::default();
        let mut draft = current.clone();
        draft.master_gain = 0.2;
        current.microphone_gain = 2.0;
        current.hrtf = true;
        current.world_enabled = false;
        current.media_enabled = false;
        let peer = serde_json::json!({"id":"peer","userId":"42","nickname":"Alice"});
        current.listen.adjust(&peer, 1);
        current.listen.toggle("grid", "listener", &peer);
        preserve_live_settings(&mut draft, &current);
        assert_eq!(draft.master_gain, 0.2);
        assert_eq!(draft.microphone_gain, 2.0);
        assert!(draft.hrtf);
        assert!(!draft.world_enabled);
        assert!(!draft.media_enabled);
        assert_eq!(draft.listen.gain(&peer), 1.05);
        assert!(draft.listen.muted("grid", "listener", &peer));
    }

    #[test]
    fn unchanged_output_allows_local_settings_without_any_playback_device() {
        assert!(prepare_output(None, None, None).unwrap().is_none());
        // A retained disconnected endpoint is also unchanged; never open hardware here.
        let missing = Some("missing-playback-device-for-test");
        assert!(prepare_output(None, missing, missing).unwrap().is_none());
    }
}
