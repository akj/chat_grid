//! Door input presentation follows server operation and keypad-session results.
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinPolicy {
    pub length: usize,
    pub setup_prompt: String,
    pub confirmation_prompt: String,
    pub mismatch_message: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DoorTarget {
    pub structure_id: String,
    pub door_id: String,
    pub revision: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum DoorEffect {
    Send(Value),
    Speak(String),
    FocusGrid,
    BeginAudio,
    StopAudio,
    Sample(&'static str),
    Pause,
}

#[derive(Clone, Debug)]
struct Pending {
    target: DoorTarget,
    request_id: String,
}

#[derive(Clone, Debug)]
struct Keypad {
    target: DoorTarget,
    session_id: String,
    digits: usize,
    length: usize,
}

#[derive(Default, Debug)]
enum State {
    #[default]
    Idle,
    Pending(Pending),
    Keypad(Keypad),
}

#[derive(Default, Debug)]
pub struct DoorInput {
    state: State,
    sequence: u64,
}

impl DoorInput {
    fn request_id(&mut self) -> String {
        self.sequence = self.sequence.wrapping_add(1);
        format!("native-door-{}", self.sequence)
    }

    /// The Enter intent leaves open/close, side protection and lock policy on the server.
    pub fn interact(&mut self, target: DoorTarget, manual_lock: bool) -> Vec<DoorEffect> {
        let mut effects = self.cancel();
        let request_id = self.request_id();
        effects.push(DoorEffect::Send(json!({
            "type":"door_action", "action":"interact", "structureId":target.structure_id,
            "doorId":target.door_id, "revision":target.revision,
            "manualLock":manual_lock, "requestId":request_id,
        })));
        self.state = State::Pending(Pending { target, request_id });
        effects
    }

    pub fn is_active(&self) -> bool {
        matches!(self.state, State::Keypad(_))
    }
    pub fn is_pending(&self) -> bool {
        matches!(self.state, State::Pending(_))
    }

    /// Digits are transmitted once and never retained as a local PIN string.
    pub fn key(&mut self, key: &str) -> Option<Vec<DoorEffect>> {
        if key == "Escape" && !matches!(self.state, State::Idle) {
            return Some(self.cancel());
        }
        let State::Keypad(keypad) = &mut self.state else {
            return None;
        };
        let digit = key.as_bytes();
        if digit.len() != 1 || !digit[0].is_ascii_digit() || keypad.digits >= keypad.length {
            return Some(vec![]);
        }
        keypad.digits += 1;
        let mut effects = vec![DoorEffect::Sample("keypad.ogg")];
        if keypad.digits == keypad.length {
            effects.push(DoorEffect::Pause);
        }
        let mut packet = json!({"type":"door_action","action":"keypad_digit","structureId":keypad.target.structure_id,"doorId":keypad.target.door_id,"keypadSessionId":keypad.session_id,"digit":key});
        packet["requestId"] = json!(self.request_id());
        effects.push(DoorEffect::Send(packet));
        Some(effects)
    }

    /// Escape can cancel an accepted keypad or an interaction still awaiting its reply.
    pub fn cancel(&mut self) -> Vec<DoorEffect> {
        let state = std::mem::take(&mut self.state);
        let (target, session_id, interaction_request_id) = match state {
            State::Idle => return vec![],
            State::Pending(pending) => (pending.target, None, Some(pending.request_id)),
            State::Keypad(keypad) => (keypad.target, Some(keypad.session_id), None),
        };
        let mut packet = json!({"type":"door_action","action":"keypad_cancel","structureId":target.structure_id,"doorId":target.door_id,"requestId":self.request_id()});
        if let Some(session_id) = session_id {
            packet["keypadSessionId"] = json!(session_id);
        }
        if let Some(request_id) = interaction_request_id {
            packet["interactionRequestId"] = json!(request_id);
        }
        vec![DoorEffect::Send(packet), DoorEffect::StopAudio]
    }

    /// Disconnect discards input without sending cancellation onto another connection.
    pub fn reset(&mut self) -> Vec<DoorEffect> {
        self.state = State::Idle;
        vec![DoorEffect::StopAudio]
    }

    /// Session IDs isolate final PIN results and timeouts from a newer interaction.
    pub fn result(&mut self, packet: &Value) -> Option<Vec<DoorEffect>> {
        if packet["type"] != "door_action_result" {
            return None;
        }
        let action = packet["action"].as_str().unwrap_or_default();
        if matches!(action, "add" | "update" | "remove") {
            return None;
        }
        let same_door = |target: &DoorTarget| {
            packet["structureId"] == target.structure_id && packet["doorId"] == target.door_id
        };
        if action == "keypad_digit" || action == "keypad_cancel" {
            let matches = matches!(&self.state,State::Keypad(keypad) if same_door(&keypad.target)&&packet["keypadSessionId"]==keypad.session_id);
            if !matches {
                return Some(vec![]);
            }
            if action == "keypad_digit" {
                if packet["keypadActive"] == true {
                    return Some(vec![]);
                }
                self.state = State::Idle;
                return Some(vec![DoorEffect::Sample(if packet["ok"] == true {
                    "keypad_good.ogg"
                } else {
                    "keypad_bad.ogg"
                })]);
            }
            self.state = State::Idle;
            return Some(vec![
                DoorEffect::StopAudio,
                DoorEffect::Speak(message(packet)),
                DoorEffect::FocusGrid,
            ]);
        }
        let matches = matches!(&self.state,State::Pending(pending) if same_door(&pending.target)&&packet["requestId"]==pending.request_id);
        if !matches {
            return Some(vec![]);
        }
        let State::Pending(pending) = std::mem::take(&mut self.state) else {
            unreachable!()
        };
        if packet["ok"] == true && packet["keypadActive"] == true {
            let Some(session_id) = packet["keypadSessionId"]
                .as_str()
                .filter(|id| !id.is_empty())
            else {
                return Some(vec![DoorEffect::Speak(
                    "The grid did not provide a keypad session.".into(),
                )]);
            };
            let Some(length) = packet["keypadPolicy"]["length"]
                .as_u64()
                .filter(|length| *length > 0)
            else {
                return Some(vec![DoorEffect::Speak(
                    "The grid did not provide keypad controls.".into(),
                )]);
            };
            self.state = State::Keypad(Keypad {
                target: pending.target,
                session_id: session_id.into(),
                digits: 0,
                length: length as usize,
            });
            return Some(vec![
                DoorEffect::BeginAudio,
                DoorEffect::FocusGrid,
                DoorEffect::Speak(message(packet)),
            ]);
        }
        Some(vec![DoorEffect::Speak(message(packet))])
    }
}

fn message(packet: &Value) -> String {
    packet["message"].as_str().unwrap_or_default().to_owned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn escape_before_the_reply_cancels_only_its_opening_request() {
        let mut input = super::DoorInput::default();
        let opening = request(&input.interact(target(), false));
        let cancelled = request(&input.key("Escape").unwrap());
        assert_eq!(cancelled["interactionRequestId"], opening["requestId"]);
        assert!(cancelled.get("keypadSessionId").is_none());
    }
    use super::*;
    fn target() -> DoorTarget {
        DoorTarget {
            structure_id: "wall".into(),
            door_id: "door".into(),
            revision: 4,
        }
    }
    fn request(effects: &[DoorEffect]) -> Value {
        effects
            .iter()
            .rev()
            .find_map(|effect| {
                if let DoorEffect::Send(packet) = effect {
                    Some(packet.clone())
                } else {
                    None
                }
            })
            .unwrap()
    }
    fn begin(input: &mut DoorInput) -> String {
        let packet = request(&input.interact(target(), false));
        input.result(&json!({"type":"door_action_result","action":"open","ok":true,"structureId":"wall","doorId":"door","requestId":packet["requestId"],"keypadActive":true,"keypadPolicy":{"length":4},"keypadSessionId":"session","message":"Enter four-digit PIN."}));
        "session".into()
    }
    #[test]
    fn digits_are_beep_only_and_fourth_digit_queues_the_pause_before_delivery() {
        let mut input = DoorInput::default();
        begin(&mut input);
        for key in ["0", "0", "4"] {
            let effects = input.key(key).unwrap();
            assert!(matches!(effects[0], DoorEffect::Sample("keypad.ogg")));
            assert!(!effects.contains(&DoorEffect::Pause));
            assert!(
                !effects
                    .iter()
                    .any(|effect| matches!(effect, DoorEffect::Speak(_)))
            );
        }
        let effects = input.key("2").unwrap();
        assert_eq!(effects[1], DoorEffect::Pause);
        assert_eq!(request(&effects)["keypadSessionId"], "session");
        assert!(input.key("5").unwrap().is_empty());
        let result=input.result(&json!({"type":"door_action_result","action":"keypad_digit","ok":true,"structureId":"wall","doorId":"door","keypadSessionId":"session","keypadActive":false,"message":"Unlocked."})).unwrap();
        assert_eq!(result, vec![DoorEffect::Sample("keypad_good.ogg")]);
        assert!(!input.is_active());
    }
    #[test]
    fn old_request_and_session_results_do_not_change_new_input() {
        let mut input = DoorInput::default();
        let old = request(&input.interact(target(), false));
        let new = request(&input.interact(target(), false));
        assert_ne!(old["requestId"], new["requestId"]);
        assert!(input.result(&json!({"type":"door_action_result","action":"open","ok":true,"structureId":"wall","doorId":"door","requestId":old["requestId"],"keypadActive":true,"keypadPolicy":{"length":4},"keypadSessionId":"old"})).unwrap().is_empty());
        assert!(input.is_pending());
        begin(&mut input);
        let old_timeout = json!({"type":"door_action_result","action":"keypad_cancel","ok":false,"structureId":"wall","doorId":"door","keypadSessionId":"old"});
        assert!(input.result(&old_timeout).unwrap().is_empty());
        assert!(input.is_active());
    }
    #[test]
    fn escape_cancels_with_the_canonical_session_and_clears_local_input() {
        let mut input = DoorInput::default();
        begin(&mut input);
        let effects = input.key("Escape").unwrap();
        let packet = request(&effects);
        assert_eq!(packet["action"], "keypad_cancel");
        assert_eq!(packet["keypadSessionId"], "session");
        assert!(!input.is_active());
        assert_eq!(input.key("1"), None);
    }
    #[test]
    fn manually_toggling_a_lock_remains_a_server_intent() {
        let mut input = DoorInput::default();
        let packet = request(&input.interact(target(), true));
        assert_eq!(packet["action"], "interact");
        assert_eq!(packet["manualLock"], true);
    }
}
