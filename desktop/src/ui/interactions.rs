//! Ordinary item UI is a projection of server-authored views and opaque actions.
use super::{App, Screen, browser, dialogs};
use serde_json::{Value, json};

#[derive(Default)]
pub(super) struct State {
    item_id: String,
    session_id: String,
    view: Value,
    pending: Option<String>,
    draft: Option<String>,
    version: Option<u64>,
    selections: std::collections::BTreeMap<String, String>,
}

impl State {
    fn accepts_close(&self, packet: &Value) -> bool {
        !self.session_id.is_empty()
            && packet["kind"] == "interaction"
            && packet["itemId"] == self.item_id
            && packet["sessionId"] == self.session_id
    }

    fn accepts(&self, packet: &Value) -> bool {
        packet["requestId"].as_str().is_none_or(|request| {
            self.item_id == browser::text(packet, "itemId")
                && self.pending.as_deref() == Some(request)
        })
    }
}

impl App {
    pub(super) fn send_interaction(&mut self, action: Value, value: Option<String>) {
        if self.interaction.item_id.is_empty() || self.interaction.pending.is_some() {
            return;
        }
        let request_id = self.next_request_id("interaction");
        let packet = json!({"type":"item_interaction","itemId":self.interaction.item_id,"requestId":request_id,"action":action,"value":value,"sessionId":self.interaction.session_id});
        if self.send(packet) {
            self.interaction.pending = Some(request_id);
            if value.is_some() {
                self.interaction.draft = value;
            }
        }
    }

    pub(super) fn interaction_back(&mut self) {
        if self.interaction.item_id.is_empty() {
            return;
        }
        let back = self.interaction.view["back"].clone();
        self.interaction.draft = None;
        if back.is_object() {
            self.send_interaction(back, None);
        } else {
            self.close_interaction(true);
        }
    }

    pub(super) fn interaction_is_current(&self, session_id: &str) -> bool {
        !self.interaction.item_id.is_empty() && self.interaction.session_id == session_id
    }

    fn close_interaction(&mut self, notify: bool) {
        if notify && !self.interaction.session_id.is_empty() {
            self.send(json!({"type":"item_session_exit","itemId":self.interaction.item_id,"sessionId":self.interaction.session_id}));
        }
        self.interaction = State::default();
        if matches!(self.screen, Screen::Interaction { .. }) {
            self.close_screen();
        }
    }

    pub(super) fn present_interaction(&mut self, packet: &Value) {
        if packet["type"] == "item_session_closed" {
            if self.interaction.accepts_close(packet) {
                self.close_interaction(false);
                if let Some(reason) = packet["reason"]
                    .as_str()
                    .filter(|reason| !reason.is_empty())
                {
                    self.say(reason, true);
                }
            }
            return;
        }
        if !self.interaction.accepts(packet) {
            return;
        }
        self.interaction.pending = None;
        if packet["close"] == true {
            self.close_interaction(false);
            self.say(browser::text(packet, "message"), true);
            return;
        }
        let may_present = self.interaction.item_id.is_empty()
            || matches!(self.screen, Screen::Grid | Screen::Interaction { .. });
        if packet["ok"] != true {
            self.say(browser::text(packet, "message"), true);
            self.ui_cue(crate::sound::UiCue::Cancel);
            // Keep the original opaque submit context and draft on a conflict.
            if may_present {
                self.show_interaction();
            }
            return;
        }
        self.interaction.item_id = browser::text(packet, "itemId").into();
        self.interaction.session_id = browser::text(packet, "sessionId").into();
        self.interaction.draft = None;
        self.interaction.version = self
            .state
            .items
            .get(&self.interaction.item_id)
            .and_then(|item| item["version"].as_u64());
        if packet["view"].is_object() {
            if let Screen::Interaction { view } = &self.screen
                && let Some(selected) = self.menu.selected()
            {
                self.interaction
                    .selections
                    .insert(browser::text(view, "id").into(), selected);
            }
            self.interaction.view = packet["view"].clone();
            if may_present {
                self.show_interaction();
            }
        }
        let message = browser::text(packet, "message");
        if !message.is_empty() {
            self.say(message, true);
        }
    }

    fn show_interaction(&mut self) {
        let view = self.interaction.view.clone();
        match browser::text(&view, "kind") {
            "list" => {
                let selected = self
                    .interaction
                    .selections
                    .get(browser::text(&view, "id"))
                    .cloned();
                self.open_screen_at(
                    Screen::Interaction { view: view.clone() },
                    selected.map_or(quiet_list::Select::Start, quiet_list::Select::Key),
                );
                if view["rows"].as_array().is_some_and(Vec::is_empty) {
                    self.say(browser::text(&view, "message"), true);
                }
            }
            "text" => self.request_dialog(dialogs::Request::Text {
                title: browser::text(&view, "title").into(),
                label: browser::text(&view, "label").into(),
                initial: self
                    .interaction
                    .draft
                    .clone()
                    .unwrap_or_else(|| browser::text(&view, "value").into()),
                maximum: view["maxLength"].as_u64().unwrap_or(1000) as usize,
                controls: None,
                action: dialogs::TextAction::Interaction {
                    action: view["submit"].clone(),
                    session_id: self.interaction.session_id.clone(),
                },
            }),
            "confirm" => self.request_dialog(dialogs::Request::InteractionConfirm {
                title: browser::text(&view, "title").into(),
                message: browser::text(&view, "message").into(),
                action: view["submit"].clone(),
                session_id: self.interaction.session_id.clone(),
            }),
            _ => {}
        }
    }

    pub(super) fn reconcile_interaction(&mut self) {
        if self.interaction.item_id.is_empty() {
            return;
        }
        let Some(item) = self.state.items.get(&self.interaction.item_id) else {
            return;
        };
        let version = item["version"].as_u64();
        if matches!(self.screen, Screen::Interaction { .. })
            && version != self.interaction.version
            && self.interaction.pending.is_none()
            && self.interaction.view["kind"] == "list"
            && self.interaction.view["refresh"].is_object()
        {
            self.interaction.version = version;
            self.send_interaction(self.interaction.view["refresh"].clone(), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_addressed_open_session_can_close() {
        let state = State {
            item_id: "board".into(),
            session_id: "fresh".into(),
            ..Default::default()
        };
        assert!(
            state
                .accepts_close(&json!({"kind":"interaction","itemId":"board","sessionId":"fresh"}))
        );
        assert!(
            !state.accepts_close(&json!({"kind":"interaction","itemId":"board","sessionId":"old"}))
        );
        assert!(
            !state.accepts_close(&json!({"kind":"piano","itemId":"board","sessionId":"fresh"}))
        );
    }
    #[test]
    fn correlates_opaque_actions_and_ignores_old_item_results() {
        let state = State {
            item_id: "second-kind".into(),
            pending: Some("current".into()),
            ..Default::default()
        };
        assert!(state.accepts(&json!({"itemId":"second-kind","requestId":"current"})));
        assert!(!state.accepts(&json!({"itemId":"board","requestId":"current"})));
        assert!(!state.accepts(&json!({"itemId":"second-kind","requestId":"old"})));
        assert!(state.accepts(&json!({"itemId":"another-kind"})));
    }
}
