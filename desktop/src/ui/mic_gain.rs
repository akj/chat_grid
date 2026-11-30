//! Live input gain editing on the shared capture path.
use super::{App, browser, forms};
use serde_json::json;
use std::{cell::RefCell, rc::Rc};
use wxdragon::prelude::*;

fn adjusted(value: f64, delta: i32) -> Option<f32> {
    let metadata = json!({"valueType":"number","range":{"min":0.5,"max":4.0,"step":0.05}});
    browser::adjust(&json!(value), &metadata, delta)?
        .as_f64()
        .map(|n| n as f32)
}

fn submitted(text: &str) -> Option<f32> {
    let value = text.trim().parse::<f64>().ok()?;
    if !(0.5..=4.0).contains(&value) {
        return None;
    }
    adjusted(value, 0)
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
    let submit = state.clone();
    let value = forms::text_input(
        &frame,
        "Microphone gain",
        "Gain",
        &initial.to_string(),
        8,
        move |field| {
            field.on_key_down(move |event| {
                let WindowEventData::Keyboard(key) = &event else {
                    return;
                };
                let delta = match key.get_key_code() {
                    Some(WXK_UP) => 1,
                    Some(WXK_DOWN) => -1,
                    Some(WXK_PAGEUP) => 10,
                    Some(WXK_PAGEDOWN) => -10,
                    _ => {
                        event.skip(true);
                        return;
                    }
                };
                let app = preview.borrow();
                if app.world_generation != generation || !app.can_send_voice() {
                    return;
                }
                let current = field
                    .get_value()
                    .trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .unwrap_or(f64::from(app.input.gain()));
                if let Some(gain) = adjusted(current, delta) {
                    app.input.set_gain(gain);
                    let label = gain.to_string();
                    field.change_value(&label);
                    field.set_selection(0, -1);
                    app.say(&label, true);
                }
            });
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
        assert_eq!(adjusted(1.0, 1), Some(1.05));
        assert_eq!(adjusted(1.0, 10), Some(1.5));
        assert_eq!(adjusted(0.55, -10), Some(0.5));
        assert_eq!(adjusted(3.95, 10), Some(4.0));
        assert_eq!(submitted(" 1.03 "), Some(1.05));
        for value in ["", "NaN", "inf", "2x", "0.4", "4.5"] {
            assert_eq!(submitted(value), None);
        }
    }
}
