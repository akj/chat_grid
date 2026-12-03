//! Correlated item action projections supplied by the grid.
use super::{App, ItemPurpose, Screen, browser};
use quiet_list::Select;
use serde_json::{Value, json};

pub(super) enum Intent {
    Map { x: i32, y: i32, z: i32 },
    Menu(String),
    Select(ItemPurpose),
    Perform(String, ItemPurpose),
    Activate(String, String),
    RefreshEditor(String),
}

pub(super) struct Request {
    id: String,
    screen: Screen,
    generation: u64,
    intent: Intent,
}

pub(super) fn permits(
    state: &chatgrid::session::SessionState,
    item: &Value,
    purpose: ItemPurpose,
) -> bool {
    let actions = state.item_actions.get(browser::text(item, "id"));
    actions.is_some_and(|actions| {
        actions
            .iter()
            .any(|action| matches_purpose(browser::text(action, "id"), purpose))
    })
}

fn matches_purpose(action: &str, purpose: ItemPurpose) -> bool {
    match purpose {
        ItemPurpose::Edit => action == "edit",
        ItemPurpose::Pickup => matches!(action, "pickup" | "drop"),
        ItemPurpose::Use => action == "use",
        ItemPurpose::SecondaryUse => action == "secondary_use",
        ItemPurpose::Manage => matches!(action, "delete" | "duplicate" | "transfer" | "hand"),
        ItemPurpose::Inspect => action == "inspect",
    }
}

impl App {
    pub(super) fn request_map_items(&mut self, x: i32, y: i32, z: i32) {
        let id = self.next_request_id("map-items");
        if self.send(json!({"type":"item_actions","requestId":id,"position":[x,y,z]})) {
            self.item_action_request = Some(Request {
                id,
                screen: self.screen.clone(),
                generation: self.world_generation,
                intent: Intent::Map { x, y, z },
            });
        }
    }
    pub(super) fn request_item_actions(
        &mut self,
        item_id: Option<&str>,
        nearby: bool,
        intent: Intent,
    ) {
        let id = self.next_request_id("item-actions");
        if self.send(json!({"type":"item_actions","requestId":id,"itemId":item_id,"nearby":nearby}))
        {
            self.item_action_request = Some(Request {
                id,
                screen: self.screen.clone(),
                generation: self.world_generation,
                intent,
            });
        }
    }

    pub(super) fn item_actions_result(&mut self, packet: &Value) {
        if !self
            .item_action_request
            .as_ref()
            .is_some_and(|request| packet["requestId"] == request.id)
        {
            return;
        }
        let request = self.item_action_request.take().unwrap();
        if request.screen != self.screen || request.generation != self.world_generation {
            return;
        }
        let Some(items) = packet["items"].as_object() else {
            return;
        };
        self.state.item_action_order = packet["itemOrder"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        self.state.item_actions.clear();
        self.state.item_default_use = packet["defaultUseItemId"].as_str().map(str::to_owned);
        for (id, actions) in items {
            if let Some(actions) = actions.as_array() {
                self.state.item_actions.insert(id.clone(), actions.clone());
            }
        }
        match request.intent {
            Intent::Map { x, y, z } => {
                let screen = Screen::MapItems { x, y, z };
                let rows = self.navigation_rows(&screen);
                match rows.as_slice() {
                    [] => {}
                    [row] => self.open_screen(Screen::ItemActions {
                        item_id: row.id.clone(),
                    }),
                    _ => self.open_screen(screen),
                }
            }
            Intent::RefreshEditor(item_id) => {
                if !self
                    .state
                    .items
                    .get(&item_id)
                    .is_some_and(|item| permits(&self.state, item, ItemPurpose::Edit))
                {
                    self.close_screen();
                    self.say("Item editing is no longer available.", true);
                }
            }
            Intent::Menu(item_id) => {
                self.open_screen_at(Screen::ItemActions { item_id }, Select::Start)
            }
            Intent::Select(purpose) => self.select_here_loaded(purpose),
            Intent::Perform(item_id, purpose) => {
                if self
                    .state
                    .items
                    .get(&item_id)
                    .is_some_and(|item| permits(&self.state, item, purpose))
                {
                    self.perform_allowed_item(&item_id, purpose);
                } else {
                    self.say("This item action is no longer available.", true);
                }
            }
            Intent::Activate(item_id, action) => {
                if self
                    .state
                    .item_actions
                    .get(&item_id)
                    .is_some_and(|actions| actions.iter().any(|entry| entry["id"] == action))
                {
                    self.activate_menu_row(action);
                } else {
                    self.say("This item action is no longer available.", true);
                    self.refresh_screen();
                }
            }
        }
    }
}
