//! Apply local audio settings only after native forms have released their event loop.
use super::{App, Preferences};

impl App {
    pub(super) fn apply_settings(&mut self, mut preferences: Preferences) {
        // Calibration can finish while Settings is open; its live gain is authoritative.
        preferences.microphone_gain = self.preferences.microphone_gain;
        let prepared = (|| {
            let output =
                if self.sounds.as_ref().is_some_and(|sounds| {
                    sounds.output_matches(preferences.output_device.as_deref())
                }) {
                    None
                } else {
                    Some(crate::sound::OutputCandidate::prepare(
                        preferences.output_device.as_deref(),
                    )?)
                };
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
