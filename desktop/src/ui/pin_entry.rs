//! Private PIN configuration stays inline and emits tones rather than digit counts.
use super::{App, browser::Screen, entity_builder::Target};
use chatgrid::door_input::{DoorEffect, PinPolicy};
use std::time::{Duration, Instant};
use wxdragon::prelude::{WXK_BACK, WXK_ESCAPE};

#[derive(Default)]
pub(super) struct Entry {
    context: Option<(Target, bool)>,
    first: Option<String>,
    digits: String,
    wait: Option<Instant>,
    submitted: bool,
    policy: Option<PinPolicy>,
}
#[derive(Default)]
struct Output {
    audio: Vec<DoorEffect>,
    submit: Option<(Target, String)>,
    cancel: Option<(Target, bool)>,
}
impl Entry {
    fn start(&mut self, target: Target, properties: bool, policy: PinPolicy) -> Output {
        *self = Self::default();
        self.context = Some((target, properties));
        let prompt = policy.setup_prompt.clone();
        self.policy = Some(policy);
        Output {
            audio: vec![DoorEffect::BeginAudio, DoorEffect::Speak(prompt)],
            ..Output::default()
        }
    }
    fn active(&self) -> bool {
        self.context.is_some()
    }
    fn cancel(&mut self) -> Option<(Target, bool)> {
        let context = self.context.take();
        *self = Self::default();
        context
    }
    fn key(&mut self, code: i32, letter: char, now: Instant) -> Option<Output> {
        if !self.active() {
            return None;
        }
        let mut output = Output::default();
        if code == WXK_ESCAPE {
            output.cancel = self.cancel();
            output.audio.push(DoorEffect::StopAudio);
            return Some(output);
        }
        if self.wait.is_some() || self.submitted {
            return Some(output);
        }
        if code == WXK_BACK {
            self.digits.pop();
        } else if letter.is_ascii_digit()
            && self.digits.len() < self.policy.as_ref().unwrap().length
        {
            self.digits.push(letter);
            output.audio.push(DoorEffect::Sample("keypad.ogg"));
            if self.digits.len() == self.policy.as_ref().unwrap().length {
                self.wait = Some(now + Duration::from_millis(300));
                output.audio.push(DoorEffect::Pause);
            }
        }
        Some(output)
    }
    fn tick(&mut self, now: Instant, audio_finished: bool) -> Output {
        if self.wait.is_none_or(|ready| now < ready) || !audio_finished {
            return Output::default();
        }
        self.wait = None;
        if let Some(first) = self.first.take() {
            if first == self.digits {
                self.digits.clear();
                self.submitted = true;
                Output {
                    submit: self
                        .context
                        .as_ref()
                        .map(|(target, _)| (target.clone(), first)),
                    ..Output::default()
                }
            } else {
                self.digits.clear();
                Output {
                    audio: vec![
                        DoorEffect::Sample("keypad_bad.ogg"),
                        DoorEffect::Speak(self.policy.as_ref().unwrap().mismatch_message.clone()),
                    ],
                    ..Output::default()
                }
            }
        } else {
            self.first = Some(std::mem::take(&mut self.digits));
            Output {
                audio: vec![DoorEffect::Speak(
                    self.policy.as_ref().unwrap().confirmation_prompt.clone(),
                )],
                ..Output::default()
            }
        }
    }
}
impl App {
    pub(super) fn start_builder_pin(&mut self, target: Target, properties: bool) {
        let policy = self.entity_builder.projection["fields"]
            .as_array()
            .and_then(|fields| fields.iter().find(|field| field["id"] == "pin"))
            .and_then(|field| serde_json::from_value::<PinPolicy>(field["pinPolicy"].clone()).ok())
            .filter(|policy| policy.length > 0);
        let Some(policy) = policy else {
            self.say("This grid did not provide PIN controls.", true);
            return;
        };
        self.cancel_door_context();
        let output = self.entity_builder.pin.start(target, properties, policy);
        self.close_screen();
        self.apply_pin_output(output);
    }
    fn apply_pin_output(&mut self, output: Output) {
        self.apply_door_effects(output.audio);
        if let Some((target, pin)) = output.submit {
            self.send_entity_pin(target, pin);
        }
        if let Some((target, properties)) = output.cancel {
            self.open_screen_key(Screen::WorldObject { target, properties }, "pin");
        }
    }
    pub(super) fn builder_pin_key(&mut self, code: i32, letter: char) -> bool {
        let Some(output) = self.entity_builder.pin.key(code, letter, Instant::now()) else {
            return false;
        };
        self.apply_pin_output(output);
        true
    }
    pub(super) fn tick_builder_pin(&mut self) {
        if self
            .entity_builder
            .pin
            .context
            .as_ref()
            .is_some_and(|(target, _)| !self.entity_target_available(target))
        {
            self.cancel_builder_pin();
            return;
        }
        let finished = self.keypad_audio.as_ref().is_none_or(|queue| queue.empty());
        let output = self.entity_builder.pin.tick(Instant::now(), finished);
        self.apply_pin_output(output);
    }
    pub(super) fn cancel_builder_pin(&mut self) {
        if self.entity_builder.pin.cancel().is_some() {
            self.apply_door_effects(vec![DoorEffect::StopAudio]);
        }
    }
    pub(super) fn finish_builder_pin(&mut self, ok: bool) {
        if let Some((target, properties)) = self.entity_builder.pin.cancel() {
            self.apply_door_effects(vec![DoorEffect::Sample(if ok {
                "keypad_good.ogg"
            } else {
                "keypad_bad.ogg"
            })]);
            self.open_screen_key(Screen::WorldObject { target, properties }, "pin");
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn entry() -> Entry {
        let mut entry = Entry::default();
        entry.start(
            Target {
                kind: super::super::entity_builder::Kind::Door,
                id: "door".into(),
                parent: Some("wall".into()),
            },
            false,
            serde_json::from_str(include_str!("../../../server/app/door_policy.json")).unwrap(),
        );
        entry
    }
    fn digits(entry: &mut Entry, value: &str, now: Instant) -> Vec<DoorEffect> {
        value
            .chars()
            .flat_map(|letter| {
                entry
                    .key(i32::from(letter as u8), letter, now)
                    .unwrap()
                    .audio
            })
            .collect()
    }
    #[test]
    fn a_grid_policy_controls_pin_length_and_confirmation_prompt() {
        let mut entry = entry();
        let policy = entry.policy.as_mut().unwrap();
        policy.length = 6;
        policy.confirmation_prompt = "Confirm the grid code.".into();
        let now = Instant::now();
        assert!(!digits(&mut entry, "1234", now).contains(&DoorEffect::Pause));
        assert!(digits(&mut entry, "56", now).contains(&DoorEffect::Pause));
        assert_eq!(
            entry.tick(now + Duration::from_secs(1), true).audio,
            vec![DoorEffect::Speak("Confirm the grid code.".into())]
        );
    }
    #[test]
    fn configuration_beeps_and_waits_for_the_queue_after_digit_four() {
        let mut entry = entry();
        let now = Instant::now();
        let effects = digits(&mut entry, "0042", now);
        assert_eq!(
            effects
                .iter()
                .filter(|effect| matches!(effect, DoorEffect::Sample("keypad.ogg")))
                .count(),
            4
        );
        assert!(matches!(effects.last(), Some(DoorEffect::Pause)));
        assert!(
            entry
                .tick(now + Duration::from_millis(299), true)
                .audio
                .is_empty()
        );
        assert!(
            entry
                .tick(now + Duration::from_millis(301), false)
                .audio
                .is_empty()
        );
        let output = entry.tick(now + Duration::from_millis(301), true);
        assert!(
            matches!(output.audio.as_slice(),[DoorEffect::Speak(message)] if message=="Confirm the new four-digit PIN.")
        );
        assert!(output.submit.is_none());
    }
    #[test]
    fn mismatched_confirmation_clears_both_private_buffers() {
        let mut entry = entry();
        let now = Instant::now();
        digits(&mut entry, "0042", now);
        entry.tick(now + Duration::from_secs(1), true);
        digits(&mut entry, "0043", now);
        let output = entry.tick(now + Duration::from_secs(1), true);
        assert!(output.submit.is_none());
        assert!(entry.first.is_none());
        assert!(entry.digits.is_empty());
        assert!(matches!(
            output.audio.first(),
            Some(DoorEffect::Sample("keypad_bad.ogg"))
        ));
    }
    #[test]
    fn confirmed_pin_is_submitted_once_then_discarded_on_cancel() {
        let mut entry = entry();
        let now = Instant::now();
        digits(&mut entry, "0042", now);
        entry.tick(now + Duration::from_secs(1), true);
        digits(&mut entry, "0042", now);
        let output = entry.tick(now + Duration::from_secs(1), true);
        assert_eq!(output.submit.unwrap().1, "0042");
        assert!(entry.first.is_none());
        assert!(entry.digits.is_empty());
        assert!(
            entry
                .tick(now + Duration::from_secs(2), true)
                .submit
                .is_none()
        );
        assert!(entry.key(WXK_ESCAPE, '\0', now).unwrap().cancel.is_some());
        assert!(!entry.active());
    }
}
