//! Piano input state and presentation events shared by local and remote playback.

use crate::world_audio::AudioPosition;

/// One note-on with canonical server voice parameters and a stable source/key identity.
///
/// Local input uses the authenticated player ID; inbound live/playback packets retain
/// their server sender ID. Note-off uses the same sender, item and key tuple. MIDI
/// is 0..=127, envelope/brightness values are 0..=100, and emit_range is in world units.
#[derive(Clone, Debug)]
pub struct PianoNote {
    pub sender_id: String,
    pub item_id: String,
    pub key_id: String,
    pub midi: u8,
    pub instrument: String,
    pub voice_mode: String,
    pub attack: u8,
    pub decay: u8,
    pub release: u8,
    pub brightness: u8,
    pub position: AudioPosition,
    pub emit_range: f32,
}

use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Keyboard {
    keys: BTreeMap<String, u8>,
    commands: Vec<Command>,
    native_key_codes: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Command {
    code: String,
    shift: bool,
    id: String,
    label: String,
    shortcut: String,
    tooltip: String,
    #[serde(default, rename = "disabledRecordingStates")]
    disabled_recording_states: Vec<String>,
    #[serde(default, rename = "repeat")]
    repeatable: bool,
}

fn keyboard() -> &'static Keyboard {
    static KEYBOARD: OnceLock<Keyboard> = OnceLock::new();
    KEYBOARD.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../client/src/items/types/piano/keyboard.json"
        ))
        .expect("valid shared piano keyboard")
    })
}

/// Resolve the same named keys used by the browser without depending on wxWidgets.
pub fn native_code(key_code: i32, unicode: i32) -> Option<&'static str> {
    let bindings = &keyboard().native_key_codes;
    bindings
        .get(&key_code.to_string())
        .or_else(|| bindings.get(&unicode.to_string()))
        .map(String::as_str)
}

/// A piano input action from the shared browser/native key definition.
#[derive(Debug, PartialEq, Eq)]
pub enum Binding {
    Note(u8),
    Command(&'static str),
}

/// Shifted note keys are ignored; explicit shifted commands remain distinct.
pub fn binding(code: &str, shift: bool) -> Option<Binding> {
    if let Some(command) = keyboard()
        .commands
        .iter()
        .find(|entry| entry.code == code && entry.shift == shift)
    {
        return Some(Binding::Command(command.id.as_str()));
    }
    if shift {
        return None;
    }
    keyboard().keys.get(code).copied().map(Binding::Note)
}

/// Use the shared command availability hints while the server validates every action.
pub fn command_available(id: &str, recording_state: &str) -> bool {
    keyboard()
        .commands
        .iter()
        .find(|entry| entry.id == id)
        .is_some_and(|command| {
            !command
                .disabled_recording_states
                .iter()
                .any(|state| state == recording_state)
        })
}

/// Octave stepping repeats; actions that start/stop sessions wait for key release.
pub fn command_repeats(id: &str) -> bool {
    keyboard()
        .commands
        .iter()
        .find(|entry| entry.id == id)
        .is_some_and(|entry| entry.repeatable)
}

/// One palette row from the same presentation definition as the browser.
pub struct CommandDescriptor {
    pub id: String,
    pub label: String,
    pub shortcut: String,
    pub tooltip: String,
}

/// Project current command availability and the grid's configured instrument slots.
pub fn command_descriptors(
    recording_state: &str,
    instruments: &[String],
    can_edit: bool,
) -> Vec<CommandDescriptor> {
    keyboard()
        .commands
        .iter()
        .filter(|row| command_available(&row.id, recording_state))
        .filter_map(|row| {
            let mut instrument = String::new();
            let mut slot = String::new();
            if let Some(index) = row
                .id
                .strip_prefix("instrumentPreset")
                .and_then(|value| value.parse::<usize>().ok())
            {
                if !can_edit {
                    return None;
                }
                instrument = instruments.get(index.checked_sub(1)?)?.replace('_', " ");
                slot = index.to_string();
            } else if !can_edit && matches!(row.id.as_str(), "octaveDown" | "octaveUp") {
                return None;
            }
            Some(CommandDescriptor {
                id: row.id.clone(),
                label: row.label.replace("{instrument}", &instrument),
                shortcut: row.shortcut.clone(),
                tooltip: row
                    .tooltip
                    .replace("{instrument}", &instrument)
                    .replace("{slot}", &slot),
            })
        })
        .collect()
}

/// One note transition, ready for local presentation and the existing server packet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyEvent {
    pub key_id: String,
    pub midi: u8,
    pub on: bool,
}

/// Own held-key order and mono fallback; the audio engine never invents fallback notes.
#[derive(Default)]
pub struct KeyboardState {
    held: BTreeMap<String, u8>,
    order: Vec<String>,
    sounding: BTreeMap<String, u8>,
    commands: BTreeSet<String>,
}

impl KeyboardState {
    /// Ignore auto-repeat for commands until their matching key release.
    pub fn press_command(&mut self, code: &str) -> bool {
        self.commands.insert(code.into())
    }

    /// Capture MIDI at press time so an octave change cannot alter the later release.
    pub fn press(&mut self, code: &str, midi: u8, mono: bool) -> Vec<KeyEvent> {
        if self.held.contains_key(code) {
            return Vec::new();
        }
        self.held.insert(code.into(), midi);
        self.order.push(code.into());
        let mut events = Vec::new();
        if mono {
            events.extend(self.sounding.iter().map(|(key_id, midi)| KeyEvent {
                key_id: key_id.clone(),
                midi: *midi,
                on: false,
            }));
            self.sounding.clear();
        }
        self.sounding.insert(code.into(), midi);
        events.push(KeyEvent {
            key_id: code.into(),
            midi,
            on: true,
        });
        events
    }

    /// Release exactly this key and, in mono mode, retrigger the newest still-held key.
    pub fn release(&mut self, code: &str, mono: bool) -> Vec<KeyEvent> {
        self.commands.remove(code);
        self.held.remove(code);
        self.order.retain(|key| key != code);
        let Some(midi) = self.sounding.remove(code) else {
            return Vec::new();
        };
        let mut events = vec![KeyEvent {
            key_id: code.into(),
            midi,
            on: false,
        }];
        if mono
            && let Some(key) = self.order.last()
            && let Some(midi) = self.held.get(key)
        {
            self.sounding.insert(key.clone(), *midi);
            events.push(KeyEvent {
                key_id: key.clone(),
                midi: *midi,
                on: true,
            });
        }
        events
    }

    /// Focus loss, mode exit and reset release every sounding key exactly once.
    pub fn release_all(&mut self) -> Vec<KeyEvent> {
        let events = self
            .sounding
            .iter()
            .map(|(key_id, midi)| KeyEvent {
                key_id: key_id.clone(),
                midi: *midi,
                on: false,
            })
            .collect();
        self.held.clear();
        self.order.clear();
        self.sounding.clear();
        self.commands.clear();
        events
    }
}

impl PianoNote {
    /// Read canonical voice parameters from an item or inbound note packet.
    pub fn from_values(
        sender_id: &str,
        item_id: &str,
        key_id: &str,
        midi: u8,
        values: &serde_json::Value,
        position: AudioPosition,
    ) -> Option<Self> {
        if midi > 127 || sender_id.is_empty() || item_id.is_empty() || key_id.is_empty() {
            return None;
        }
        let percent = |key: &str| {
            values[key]
                .as_u64()
                .filter(|value| *value <= 100)
                .map(|value| value as u8)
        };
        let range = values["emitRange"]
            .as_f64()
            .filter(|range| range.is_finite() && *range > 0.0)?;
        Some(Self {
            sender_id: sender_id.into(),
            item_id: item_id.into(),
            key_id: key_id.into(),
            midi,
            instrument: values["instrument"].as_str()?.into(),
            voice_mode: values["voiceMode"].as_str()?.into(),
            attack: percent("attack")?,
            decay: percent("decay")?,
            release: percent("release")?,
            brightness: percent("brightness")?,
            position,
            emit_range: range as f32,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_notes_commands_and_shift_rules_match_the_browser() {
        assert_eq!(binding("KeyA", false), Some(Binding::Note(60)));
        assert_eq!(binding("BracketRight", false), Some(Binding::Note(78)));
        assert_eq!(binding("KeyA", true), None);
        assert_eq!(
            binding("KeyZ", false),
            Some(Binding::Command("toggleRecord"))
        );
        assert_eq!(binding("Slash", true), Some(Binding::Command("openHelp")));
        assert_eq!(
            binding("Digit0", false),
            Some(Binding::Command("instrumentPreset10"))
        );
        assert_eq!(native_code(59, 59), Some("Semicolon"));
        assert!(!command_available("playDemo", "recording"));
        assert!(!command_available("playbackRecording", "paused"));
        assert!(command_available("playDemo", "idle"));
        assert!(command_available("toggleRecord", "recording"));
    }

    #[test]
    fn shared_command_rows_follow_recording_and_editing_availability() {
        let instruments = vec!["piano".to_owned(), "electric_piano".to_owned()];
        let blocked = command_descriptors("paused", &instruments, false);
        assert!(blocked.iter().any(|row| row.id == "toggleRecord"));
        assert!(!blocked.iter().any(|row| matches!(
            row.id.as_str(),
            "playDemo" | "playbackRecording" | "octaveUp"
        ) || row.id.starts_with("instrumentPreset")));
        let editable = command_descriptors("idle", &instruments, true);
        let preset = editable
            .iter()
            .find(|row| row.id == "instrumentPreset2")
            .unwrap();
        assert_eq!(preset.label, "Switch to electric piano preset");
        assert_eq!(preset.shortcut, "2");
        assert!(!preset.tooltip.is_empty());
    }

    #[test]
    fn mono_fallback_retriggers_only_the_newest_held_note_and_preserves_its_midi() {
        let mut state = KeyboardState::default();
        assert!(state.press("KeyA", 48, true)[0].on);
        let notes = state.press("KeyS", 62, true);
        assert_eq!(
            notes.iter().map(|event| event.on).collect::<Vec<_>>(),
            [false, true]
        );
        assert!(state.press("KeyS", 62, true).is_empty());
        let fallback = state.release("KeyS", true);
        assert_eq!(
            fallback[1],
            KeyEvent {
                key_id: "KeyA".into(),
                midi: 48,
                on: true
            }
        );
        assert_eq!(
            state.release_all(),
            vec![KeyEvent {
                key_id: "KeyA".into(),
                midi: 48,
                on: false
            }]
        );
        assert!(state.release_all().is_empty());
    }

    #[test]
    fn poly_chords_and_command_repeat_have_independent_lifetimes() {
        let mut state = KeyboardState::default();
        assert!(state.press_command("KeyZ"));
        assert!(!state.press_command("KeyZ"));
        state.release("KeyZ", false);
        assert!(state.press_command("KeyZ"));
        state.press("KeyA", 60, false);
        state.press("KeyS", 62, false);
        assert_eq!(state.release("KeyA", false).len(), 1);
        assert_eq!(state.release_all()[0].midi, 62);
    }
}
