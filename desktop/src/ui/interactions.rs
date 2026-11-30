//! Ordinary item UI is a projection of server-authored views and opaque actions.
use super::{App, Screen, browser, dialogs};
use serde_json::{Value, json};

#[derive(Default)]
pub(super) struct State {
    item_id: String,
    view: Value,
    pending: Option<String>,
    draft: Option<String>,
    version: Option<u64>,
    selections: std::collections::BTreeMap<String, String>,
}

impl State {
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
        let packet = json!({"type":"item_interaction","itemId":self.interaction.item_id,"requestId":request_id,"action":action,"value":value});
        if self.send(packet) {
            self.interaction.pending = Some(request_id);
            if value.is_some() {
                self.interaction.draft = value;
            }
        }
    }

    pub(super) fn interaction_back(&mut self) {
        let back = self.interaction.view["back"].clone();
        self.interaction.draft = None;
        if back.is_object() {
            self.send_interaction(back, None);
        } else {
            self.interaction = State::default();
            self.close_screen();
        }
    }

    pub(super) fn present_interaction(&mut self, packet: &Value) {
        if !self.interaction.accepts(packet) {
            return;
        }
        self.interaction.pending = None;
        if packet["close"] == true {
            self.interaction = State::default();
            self.close_screen();
            self.say(browser::text(packet, "message"), true);
            return;
        }
        if packet["ok"] != true {
            self.say(browser::text(packet, "message"), true);
            self.ui_cue(crate::sound::UiCue::Cancel);
            // Keep the original opaque submit context and draft on a conflict.
            self.show_interaction();
            return;
        }
        self.interaction.item_id = browser::text(packet, "itemId").into();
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
            self.show_interaction();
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
                },
            }),
            "confirm" => self.request_dialog(dialogs::Request::InteractionConfirm {
                title: browser::text(&view, "title").into(),
                message: browser::text(&view, "message").into(),
                action: view["submit"].clone(),
            }),
            _ => {}
        }
    }

    pub(super) fn reconcile_interaction(&mut self) {
        if self.interaction.item_id.is_empty() {
            return;
        }
        let available = self
            .state
            .items
            .get(&self.interaction.item_id)
            .is_some_and(|item| browser::available_here(&self.state, item));
        if !available {
            self.interaction = State::default();
            if matches!(self.screen, Screen::Interaction { .. }) {
                self.close_screen();
            }
            return;
        }
        let version = self.state.items[&self.interaction.item_id]["version"].as_u64();
        if version != self.interaction.version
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
