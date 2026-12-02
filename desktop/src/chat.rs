//! Correlate server delivery acknowledgements with the native compose draft.

use serde_json::Value;
use std::time::{Duration, Instant};

pub struct ChatDeliveryPolicy {
    acknowledgement_timeout: Duration,
    acknowledgement_timeout_message: String,
}

pub fn delivery_policy(state: &crate::session::SessionState) -> Option<ChatDeliveryPolicy> {
    let policy = &state.welcome.as_ref()?["worldConfig"]["chatDeliveryPolicy"];
    let timeout_ms = policy["acknowledgementTimeoutMs"].as_u64()?;
    let timeout_message = policy["acknowledgementTimeoutMessage"].as_str()?;
    ((1..=i32::MAX as u64).contains(&timeout_ms) && !timeout_message.is_empty()).then(|| {
        ChatDeliveryPolicy {
            acknowledgement_timeout: Duration::from_millis(timeout_ms),
            acknowledgement_timeout_message: timeout_message.to_owned(),
        }
    })
}

/// Give UTF-16 controls room for every server-accepted Unicode code point.
pub fn text_control_limit(state: &crate::session::SessionState, field: &str) -> usize {
    state
        .welcome
        .as_ref()
        .and_then(|welcome| welcome["worldConfig"]["textPolicy"][field].as_u64())
        .and_then(|limit| usize::try_from(limit).ok())
        .unwrap_or(0)
        .saturating_mul(2)
}

#[derive(Debug, PartialEq, Eq)]
pub enum ChatAcknowledgement {
    Ignored,
    Confirmed,
    Failed(String),
}

#[derive(Default)]
pub struct ChatComposer {
    pending: Option<Pending>,
    policy: Option<ChatDeliveryPolicy>,
}

struct Pending {
    request_id: String,
    draft: String,
    submitted_at: Instant,
}

impl ChatComposer {
    pub fn set_policy(&mut self, policy: Option<ChatDeliveryPolicy>) {
        self.policy = policy;
    }

    pub fn reset(&mut self) {
        self.pending = None;
    }

    /// Suppress repeated Enter while the same draft is awaiting its server result.
    pub fn is_pending(&self, draft: &str) -> bool {
        self.pending
            .as_ref()
            .is_some_and(|pending| pending.draft == draft)
    }

    pub fn submitted(&mut self, request_id: String, draft: String) {
        self.pending = Some(Pending {
            request_id,
            draft,
            submitted_at: Instant::now(),
        });
    }

    pub fn acknowledge(&mut self, packet: &Value, current_draft: &str) -> ChatAcknowledgement {
        if packet["type"] != "chat_submit_result"
            || !self
                .pending
                .as_ref()
                .is_some_and(|pending| packet["requestId"].as_str() == Some(&pending.request_id))
        {
            return ChatAcknowledgement::Ignored;
        }
        let pending = self.pending.take().expect("Matching request exists");
        if pending.draft != current_draft {
            return ChatAcknowledgement::Ignored;
        }
        if packet["ok"] == true {
            ChatAcknowledgement::Confirmed
        } else {
            ChatAcknowledgement::Failed(
                packet["message"]
                    .as_str()
                    .unwrap_or("The grid could not send your message.")
                    .to_owned(),
            )
        }
    }

    pub fn expire(&mut self, current_draft: &str) -> Option<String> {
        self.expire_at(Instant::now(), current_draft)
    }

    fn expire_at(&mut self, now: Instant, current_draft: &str) -> Option<String> {
        let policy = self.policy.as_ref()?;
        if now.duration_since(self.pending.as_ref()?.submitted_at) < policy.acknowledgement_timeout
        {
            return None;
        }
        let pending = self.pending.take()?;
        (pending.draft == current_draft).then(|| policy.acknowledgement_timeout_message.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn server_limits_leave_room_for_supplementary_characters_in_native_controls() {
        let state = crate::session::SessionState {
            welcome: Some(json!({"worldConfig":{"textPolicy":{
                "nicknameMaxLength":32,"nicknameInputMaxLength":4096,
                "messageMaxLength":500,"composeMaxLength":4096
            }}})),
            ..Default::default()
        };
        assert_eq!(text_control_limit(&state, "nicknameMaxLength"), 64);
        assert_eq!(text_control_limit(&state, "nicknameInputMaxLength"), 8192);
        assert_eq!(text_control_limit(&state, "messageMaxLength"), 1000);
        assert_eq!(text_control_limit(&state, "composeMaxLength"), 8192);
    }

    #[test]
    fn confirms_only_matching_current_draft_once() {
        let mut composer = ChatComposer::default();
        composer.submitted("one".into(), "hello".into());
        assert!(composer.is_pending("hello"));
        assert_eq!(
            composer.acknowledge(
                &json!({"type":"chat_submit_result","requestId":"old","ok":true}),
                "hello"
            ),
            ChatAcknowledgement::Ignored
        );
        let result = json!({"type":"chat_submit_result","requestId":"one","ok":true});
        assert_eq!(
            composer.acknowledge(&result, "hello"),
            ChatAcknowledgement::Confirmed
        );
        assert_eq!(
            composer.acknowledge(&result, "hello"),
            ChatAcknowledgement::Ignored
        );
    }

    #[test]
    fn errors_and_changed_drafts_are_preserved() {
        let mut composer = ChatComposer::default();
        composer.submitted("one".into(), "'Alex hello".into());
        let result = json!({"type":"chat_submit_result","requestId":"one","ok":false,"message":"That user is not online."});
        assert_eq!(
            composer.acknowledge(&result, "'Alex hello"),
            ChatAcknowledgement::Failed("That user is not online.".into())
        );
        composer.submitted("two".into(), "hello".into());
        assert_eq!(
            composer.acknowledge(
                &json!({"type":"chat_submit_result","requestId":"two","ok":true}),
                "edited"
            ),
            ChatAcknowledgement::Ignored
        );
    }

    #[test]
    fn timeout_and_disconnect_do_not_confirm_delivery() {
        let mut composer = ChatComposer::default();
        let state = crate::session::SessionState {
            welcome: Some(json!({"worldConfig":{"chatDeliveryPolicy":{
                "acknowledgementTimeoutMs":1250,
                "acknowledgementTimeoutMessage":"Custom delivery wait message."
            }}})),
            ..Default::default()
        };
        composer.set_policy(delivery_policy(&state));
        composer.submitted("one".into(), "hello".into());
        assert!(composer.expire("hello").is_none());
        assert!(
            composer
                .expire_at(Instant::now() + Duration::from_millis(1250), "hello")
                .is_some_and(|message| message == "Custom delivery wait message.")
        );
        assert!(!composer.is_pending("hello"));
        composer.submitted("two".into(), "hello".into());
        composer.reset();
        assert_eq!(
            composer.acknowledge(
                &json!({"type":"chat_submit_result","requestId":"two","ok":true}),
                "hello"
            ),
            ChatAcknowledgement::Ignored
        );
    }
}
