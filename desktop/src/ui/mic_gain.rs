//! Live input gain editing on the shared capture path.
use super::{App, forms};
use serde_json::json;
use std::{cell::RefCell, rc::Rc};

fn metadata() -> serde_json::Value {
    json!({"valueType":"number","range":{"min":0.5,"max":4.0,"step":0.05}})
}

fn submitted(text: &str) -> Option<f32> {
    let value = text.trim().parse::<f64>().ok()?;
    if !(0.5..=4.0).contains(&value) {
        return None;
    }
    chatgrid::property_controls::normalize_numeric(&json!(value), &metadata())?
        .as_f64()
        .map(|n| n as f32)
}

pub(super) fn edit(state: &Rc<RefCell<App>>, generation: u64) {
    let (frame, initial, was_monitoring) = {
        let mut app = state.borrow_mut();
        if !app.can_send_voice() || app.world_generation != generation {
            return;
        }
        let was_monitoring = app.monitor.is_some();
        if !was_monitoring {
            let monitor = app
                .sounds
                .as_ref()
                .ok_or_else(|| "Audio output unavailable.".to_owned())
                .and_then(|sounds| {
                    crate::input_audio::Monitor::start(
                        app.input.clone(),
                        sounds.mixer(),
                        app.preferences.master_gain,
                    )
                });
            match monitor {
                Ok(monitor) => app.monitor = Some(monitor),
                Err(reason) => app.say(&reason, true),
            }
        }
        (app.frame, app.input.gain(), was_monitoring)
    };
    let preview = state.clone();
    let ready = state.clone();
    let submit = state.clone();
    let value = forms::text_input(
        &frame,
        forms::TextInput {
            title: "Microphone gain",
            label: "Gain",
            initial: &initial.to_string(),
            max_length: 8,
            submit_label: "Save",
        },
        move |field| {
            let controls =
                chatgrid::property_controls::NumericEntry::from_field(&metadata(), json!(initial))
                    .unwrap();
            forms::numeric_keys(
                field,
                controls,
                move || {
                    let app = ready.borrow();
                    (app.world_generation == generation && app.can_send_voice())
                        .then(|| json!(app.input.gain()))
                },
                move |adjustment| {
                    let app = preview.borrow();
                    if app.world_generation != generation || !app.can_send_voice() {
                        return;
                    }
                    if let Some(gain) = adjustment.value.as_f64() {
                        app.input.set_gain(gain as f32);
                        app.say(&(gain as f32).to_string(), true);
                        app.ui_cue(if adjustment.hit_boundary {
                            crate::sound::UiCue::Cancel
                        } else {
                            crate::sound::UiCue::Blip
                        });
                    }
                },
            );
        },
        move |value| {
            if submitted(value).is_some() {
                return true;
            }
            submit
                .borrow()
                .say("Volume must be between 0.5 and 4.", true);
            false
        },
    );
    let mut app = state.borrow_mut();
    if !was_monitoring {
        app.monitor = None;
    }
    if app.world_generation != generation || !app.can_send_voice() {
        app.input.set_gain(app.preferences.microphone_gain);
        return;
    }
    if let Some(gain) = value.as_deref().and_then(submitted) {
        app.input.set_gain(gain);
        app.preferences.microphone_gain = gain;
        if let Err(error) = app.preferences.save() {
            app.say(&error, true);
        } else {
            app.say(&gain.to_string(), true);
        }
    } else {
        app.input.set_gain(initial);
        app.say("Cancelled.", true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gain_step_page_limits_and_typed_values() {
        let adjusted = |value: f64, key| {
            chatgrid::property_controls::adjust_numeric_text(
                &value.to_string(),
                &metadata(),
                &json!(1),
                key,
            )
            .and_then(|adjustment| adjustment.value.as_f64())
            .map(|value| value as f32)
        };
        assert_eq!(
            adjusted(1.0, chatgrid::property_controls::PropertyKey::Right),
            Some(1.05)
        );
        assert_eq!(
            adjusted(1.0, chatgrid::property_controls::PropertyKey::PageUp),
            Some(1.5)
        );
        assert_eq!(
            adjusted(0.55, chatgrid::property_controls::PropertyKey::PageDown),
            Some(0.5)
        );
        assert_eq!(
            adjusted(3.95, chatgrid::property_controls::PropertyKey::PageUp),
            Some(4.0)
        );
        assert_eq!(submitted(" 1.03 "), Some(1.05));
        for value in ["", "NaN", "inf", "2x", "0.4", "4.5"] {
            assert_eq!(submitted(value), None);
        }
    }
}
