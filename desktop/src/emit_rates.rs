//! Item-file playback rate and pitch behavior share the browser's presentation curve.
use serde::Deserialize;
use serde_json::Value;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct EmitRates {
    pub rate: f64,
    pub preserve_pitch: bool,
}
impl Default for EmitRates {
    fn default() -> Self {
        Self {
            rate: 1.0,
            preserve_pitch: true,
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Curve {
    control_min: f64,
    control_neutral: f64,
    control_max: f64,
    rate_min: f64,
    rate_neutral: f64,
    rate_max: f64,
    playback_min: f64,
    playback_max: f64,
    preserve_pitch_epsilon: f64,
}
fn curve() -> &'static Curve {
    static CURVE: OnceLock<Curve> = OnceLock::new();
    CURVE.get_or_init(|| {
        serde_json::from_str(include_str!("../../client/src/audio/emit-rates.json"))
            .expect("checked-in emit rate curve")
    })
}
fn number(value: &Value) -> Option<f64> {
    let number = match value {
        Value::Bool(value) => Some(if *value { 1.0 } else { 0.0 }),
        Value::String(value) if value.trim().is_empty() => Some(0.0),
        Value::String(value) => value.trim().parse().ok(),
        _ => value.as_f64(),
    };
    number.filter(|value| value.is_finite())
}

fn rate(value: f64) -> f64 {
    let c = curve();
    let value = value.clamp(c.control_min, c.control_max);
    if value <= c.control_neutral {
        c.rate_min
            + (value - c.control_min) / (c.control_neutral - c.control_min)
                * (c.rate_neutral - c.rate_min)
    } else {
        c.rate_neutral
            + (value - c.control_neutral) / (c.control_max - c.control_neutral)
                * (c.rate_max - c.rate_neutral)
    }
}
impl EmitRates {
    pub fn from_item(params: &Value, defaults: &Value) -> Self {
        let control = |key: &str| {
            let value = if !params[key].is_null() {
                &params[key]
            } else {
                &defaults[key]
            };
            number(value).unwrap_or(curve().control_neutral)
        };
        let speed = rate(control("emitSoundSpeed"));
        let tempo = rate(control("emitSoundTempo"));
        Self {
            rate: (speed * tempo).clamp(curve().playback_min, curve().playback_max),
            preserve_pitch: (speed - curve().rate_neutral).abs() < curve().preserve_pitch_epsilon,
        }
    }
    pub fn pitch(self) -> f64 {
        if self.preserve_pitch { 1.0 } else { self.rate }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn defaults_fallback_clamps_and_pitch_gate_match_the_shared_curve() {
        assert_eq!(
            EmitRates::from_item(&Value::Null, &Value::Null),
            EmitRates::default()
        );
        assert_eq!(
            EmitRates::from_item(&json!({"emitSoundTempo":100}), &Value::Null),
            EmitRates {
                rate: 2.0,
                preserve_pitch: true
            }
        );
        assert_eq!(
            EmitRates::from_item(&json!({"emitSoundSpeed":100}), &Value::Null),
            EmitRates {
                rate: 2.0,
                preserve_pitch: false
            }
        );
        assert_eq!(
            EmitRates::from_item(
                &json!({"emitSoundSpeed":-10,"emitSoundTempo":-1}),
                &Value::Null
            )
            .rate,
            0.25
        );
        assert_eq!(
            EmitRates::from_item(
                &json!({"emitSoundSpeed":1000,"emitSoundTempo":1000}),
                &Value::Null
            )
            .rate,
            4.0
        );
        assert_eq!(
            EmitRates::from_item(
                &json!({"emitSoundTempo":null}),
                &json!({"emitSoundTempo":100})
            )
            .rate,
            2.0
        );
    }
}
