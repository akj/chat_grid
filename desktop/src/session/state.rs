//! Retained world state changes only in response to server messages.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub id: String,
    #[serde(default)]
    pub nickname: String,
    pub x: i32,
    pub y: i32,
    pub z: i32,
    pub facing_deg: i32,
    pub acoustic_zone_id: String,
    #[serde(default)]
    pub riding_travelator_id: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthPolicy {
    pub username_min_length: usize,
    pub username_max_length: usize,
    pub password_min_length: usize,
    pub password_max_length: usize,
}

#[derive(Default, Debug)]
pub struct SessionState {
    pub readouts: BTreeMap<String, Vec<Value>>,
    pub item_action_order: Vec<String>,
    pub item_default_use: Option<String>,
    pub item_actions: BTreeMap<String, Vec<Value>>,
    pub auth_policy: Option<AuthPolicy>,
    pub player: Option<Player>,
    pub users: BTreeMap<String, Value>,
    pub items: BTreeMap<String, Value>,
    pub platforms: BTreeMap<String, Value>,
    pub structures: BTreeMap<String, Value>,
    pub door_actions: Vec<Value>,
    pub ambiances: BTreeMap<String, Value>,
    pub regions: BTreeMap<String, Value>,
    pub travelators: BTreeMap<String, Value>,
    pub welcome: Option<Value>,
    pub authenticated: bool,
    pub voice_send_allowed: bool,
    pub admin_actions: Vec<Value>,
}

impl SessionState {
    /// Spoken compass name supplied by this grid for the confirmed numeric bearing.
    pub fn facing_label(&self) -> Option<&str> {
        let heading = self.player.as_ref()?.facing_deg.to_string();
        self.welcome.as_ref()?["uiDefinitions"]["facingLabels"][heading].as_str()
    }

    /// A missing command or grant cannot open a server-backed session control.
    pub fn command_denial(&self, id: &str) -> Option<&str> {
        // The disconnected window still exposes its local playback settings and help.
        if self.welcome.is_none()
            && matches!(
                id,
                "toggleVoiceLayer"
                    | "toggleItemLayer"
                    | "toggleMediaLayer"
                    | "toggleWorldLayer"
                    | "masterVolumeUp"
                    | "masterVolumeDown"
                    | "toggleOutputMode"
                    | "toggleHrtf"
                    | "openEffectSelect"
                    | "effectValueUp"
                    | "effectValueDown"
                    | "openHelp"
                    | "escape"
                    | "chatPrev"
                    | "chatNext"
                    | "chatFirst"
                    | "chatLast"
            )
        {
            return None;
        }
        match self
            .welcome
            .as_ref()
            .map(|w| &w["uiDefinitions"]["commandAccess"][id])
        {
            Some(Value::Bool(true)) => None,
            Some(Value::String(reason)) => Some(reason),
            _ => Some("This command is unavailable on this grid."),
        }
    }

    /// Return whether the current server projection offers a builder category.
    pub fn builder_category_available(&self, category: &str) -> bool {
        self.welcome
            .as_ref()
            .and_then(|welcome| welcome["uiDefinitions"]["builderCatalog"]["root"].as_array())
            .is_some_and(|entries| entries.iter().any(|entry| entry["id"] == category))
    }

    pub fn apply(&mut self, packet: &Value) -> Result<(), String> {
        match packet["type"]
            .as_str()
            .ok_or("Server message has no type.")?
        {
            "welcome" | "world_restored" => {
                self.readouts.clear();
                self.item_action_order.clear();
                self.item_default_use = None;
                let welcome = packet["type"] == "welcome";
                if welcome {
                    let player: Player = serde_json::from_value(packet["player"].clone())
                        .map_err(|_| "Server sent an invalid player.")?;
                    self.player = Some(player);
                }
                for (name, map) in [
                    ("users", &mut self.users),
                    ("items", &mut self.items),
                    ("platforms", &mut self.platforms),
                    ("structures", &mut self.structures),
                    ("ambiances", &mut self.ambiances),
                    ("regions", &mut self.regions),
                    ("travelators", &mut self.travelators),
                ] {
                    if name == "users" && !welcome {
                        continue;
                    }
                    map.clear();
                    if let Some(values) = packet[name].as_array() {
                        for value in values {
                            upsert(map, value)?;
                        }
                    }
                }
                if welcome {
                    self.door_actions = packet["doorActions"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
                    self.authenticated = packet["auth"]["authenticated"].as_bool().unwrap_or(true);
                    self.voice_send_allowed =
                        self.authenticated && packet["auth"]["voiceSendAllowed"] == true;
                    self.welcome = Some(packet.clone());
                }
            }
            "auth_required" | "session_replaced" => {
                *self = Self::default();
                self.auth_policy = serde_json::from_value(packet["authPolicy"].clone()).ok();
            }
            "auth_result" => {
                self.authenticated = packet["ok"].as_bool().unwrap_or(false);
                self.voice_send_allowed = self.authenticated && packet["voiceSendAllowed"] == true;
                self.admin_actions = if self.authenticated {
                    packet["adminMenuActions"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
            }
            "door_actions" => {
                self.door_actions = packet["targets"].as_array().cloned().unwrap_or_default();
            }
            "auth_permissions" => {
                if let Some(welcome) = self.welcome.as_mut() {
                    welcome["uiDefinitions"]["commandAccess"] = packet["commandAccess"].clone();
                    welcome["uiDefinitions"]["checkpointUi"] = packet["checkpointUi"].clone();
                }
                if packet["userActions"].is_array()
                    && let Some(welcome) = self.welcome.as_mut()
                {
                    welcome["uiDefinitions"]["userActions"] = packet["userActions"].clone();
                }
                if packet["builderMenu"].is_array()
                    && let Some(welcome) = self.welcome.as_mut()
                {
                    welcome["uiDefinitions"]["builderCatalog"]["root"] =
                        packet["builderMenu"].clone();
                }
                self.voice_send_allowed = self.authenticated && packet["voiceSendAllowed"] == true;
                self.admin_actions = if self.authenticated {
                    packet["adminMenuActions"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
            }
            "command_access" => {
                if let Some(welcome) = self.welcome.as_mut() {
                    welcome["uiDefinitions"]["commandAccess"] = packet["commandAccess"].clone();
                }
            }
            "checkpoint_result" => {
                if packet["checkpointUi"].is_object()
                    && let Some(welcome) = self.welcome.as_mut()
                {
                    welcome["uiDefinitions"]["checkpointUi"] = packet["checkpointUi"].clone();
                }
            }
            "update_position" | "teleport_complete" => {
                let id = packet["id"].as_str().ok_or("Position has no player ID.")?;
                if self.player.as_ref().is_some_and(|player| player.id == id) {
                    let mut position: Player = serde_json::from_value(packet.clone())
                        .map_err(|_| "Server sent an invalid position.")?;
                    position.nickname = self.player.as_ref().unwrap().nickname.clone();
                    self.player = Some(position);
                } else {
                    let user = self
                        .users
                        .entry(id.to_owned())
                        .or_insert_with(|| serde_json::json!({ "id": id, "nickname": "user..." }));
                    if let Some(fields) = packet.as_object() {
                        for (key, value) in fields {
                            if key != "type" {
                                user[key] = value.clone();
                            }
                        }
                    }
                }
            }
            "nickname_result" => {
                if let (Some(player), Some(name)) =
                    (&mut self.player, packet["effectiveNickname"].as_str())
                {
                    name.clone_into(&mut player.nickname);
                }
            }
            "update_nickname" => {
                let id = packet["id"].as_str().ok_or("Nickname has no player ID.")?;
                if let Some(player) = &mut self.player
                    && player.id == id
                {
                    player.nickname = packet["nickname"]
                        .as_str()
                        .unwrap_or(&player.nickname)
                        .to_owned();
                }
                if let Some(user) = self.users.get_mut(id) {
                    user["nickname"] = packet["nickname"].clone();
                }
            }
            "user_left" => {
                if let Some(id) = packet["id"].as_str() {
                    self.users.remove(id);
                }
            }
            "item_upsert" => upsert(&mut self.items, &packet["item"])?,
            "platform_upsert" => upsert(&mut self.platforms, &packet["platform"])?,
            "structure_upsert" => upsert(&mut self.structures, &packet["structure"])?,
            "ambiance_upsert" => upsert(&mut self.ambiances, &packet["ambiance"])?,
            "region_upsert" => upsert(&mut self.regions, &packet["region"])?,
            "travelator_upsert" => upsert(&mut self.travelators, &packet["travelator"])?,
            "item_remove" => remove(&mut self.items, packet, "itemId"),
            "platform_remove" => remove(&mut self.platforms, packet, "platformId"),
            "structure_remove" => remove(&mut self.structures, packet, "structureId"),
            "ambiance_remove" => remove(&mut self.ambiances, packet, "ambianceId"),
            "region_remove" => remove(&mut self.regions, packet, "regionId"),
            "travelator_remove" => remove(&mut self.travelators, packet, "travelatorId"),
            _ => {}
        }
        Ok(())
    }
}

fn upsert(map: &mut BTreeMap<String, Value>, value: &Value) -> Result<(), String> {
    let id = value["id"].as_str().ok_or("Server entity has no ID.")?;
    map.insert(id.to_owned(), value.clone());
    Ok(())
}

fn remove(map: &mut BTreeMap<String, Value>, packet: &Value, field: &str) {
    if let Some(id) = packet[field].as_str() {
        map.remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn heading_uses_the_label_for_the_confirmed_bearing() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":90,"acousticZoneId":"floor:0"},"uiDefinitions":{"facingLabels":{"90":"sunrise"}}})).unwrap();
        assert_eq!(state.facing_label(), Some("sunrise"));
        state.apply(&json!({"type":"update_position","id":"self","x":0,"y":0,"z":0,"facingDeg":135,"acousticZoneId":"floor:0"})).unwrap();
        assert_eq!(state.facing_label(), None);
    }

    #[test]
    fn command_grants_follow_welcome_quota_and_permission_updates() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../client/src/input/commandAccess.fixture.json"
        ))
        .unwrap();
        let mut state = SessionState::default();
        assert_eq!(state.command_denial("toggleItemLayer"), None);
        assert!(state.command_denial("addItem").is_some());
        state
            .apply(&json!({"type":"welcome",
            "player":{"id":"me","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},
            "uiDefinitions":{"commandAccess":cases["granted"]}}))
            .unwrap();
        assert_eq!(state.command_denial("addItem"), None);
        for (kind, case) in [
            ("command_access", "atQuota"),
            ("auth_permissions", "revoked"),
        ] {
            state
                .apply(&json!({"type":kind,"permissions":[],"commandAccess":cases[case]}))
                .unwrap();
            assert_eq!(
                state.command_denial("addItem"),
                cases[case]["addItem"].as_str()
            );
            assert_eq!(state.command_denial("turnLeft"), None);
            assert!(state.command_denial("missing").is_some());
        }
    }

    #[test]
    fn builder_categories_follow_projected_root_across_auth_updates() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../client/src/input/builderAccess.fixture.json"
        ))
        .unwrap();
        let mut state = SessionState::default();
        state
            .apply(&json!({
                "type": "welcome",
                "player": {"id":"me","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},
                "auth": {"authenticated":true,"permissions":["world.structure.edit"]},
                "uiDefinitions": {"builderCatalog": {"root": cases["platformOnly"]}}
            }))
            .unwrap();
        assert!(state.builder_category_available("platform"));
        assert!(!state.builder_category_available("wall"));
        assert_eq!(
            state.welcome.as_ref().unwrap()["uiDefinitions"]["builderCatalog"]["root"],
            cases["platformOnly"]
        );

        state
            .apply(&json!({
                "type":"auth_permissions",
                "permissions":[],
                "builderMenu":cases["structure"],
                "commandAccess":{}
            }))
            .unwrap();
        assert!(!state.builder_category_available("platform"));
        assert!(state.builder_category_available("wall"));
        assert_eq!(
            state.welcome.as_ref().unwrap()["uiDefinitions"]["builderCatalog"]["root"],
            cases["structure"]
        );

        state
            .apply(&json!({
                "type":"auth_permissions",
                "permissions":["world.structure.edit","world.platform.edit"],
                "builderMenu":cases["revoked"],
                "commandAccess":{}
            }))
            .unwrap();
        assert!(!state.builder_category_available("platform"));
        assert!(!state.builder_category_available("wall"));
        assert_eq!(
            state.welcome.as_ref().unwrap()["uiDefinitions"]["builderCatalog"]["root"],
            cases["revoked"]
        );
    }

    #[test]
    fn replacement_clears_identity_permissions_and_every_world_projection() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"auth":{"authenticated":true,"voiceSendAllowed":true},"users":[{"id":"peer"}],"items":[{"id":"item"}],"platforms":[{"id":"platform"}],"structures":[{"id":"wall"}],"ambiances":[{"id":"ambiance"}],"regions":[{"id":"region"}],"travelators":[{"id":"belt"}]})).unwrap();
        state
            .apply(&json!({"type":"session_replaced","message":"Signed out."}))
            .unwrap();
        assert!(!state.authenticated);
        assert!(state.player.is_none());
        assert!(!state.voice_send_allowed);
        assert!(state.admin_actions.is_empty());
        assert!(state.welcome.is_none());
        for map in [
            &state.users,
            &state.items,
            &state.platforms,
            &state.structures,
            &state.ambiances,
            &state.regions,
            &state.travelators,
        ] {
            assert!(map.is_empty());
        }
    }

    #[test]
    fn authored_world_restore_preserves_peer_identity_and_voice_positions() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"users":[{"id":"peer","nickname":"Friend","x":3,"y":4,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}],"items":[{"id":"old"}]})).unwrap();
        state.apply(&json!({"type":"world_restored","items":[{"id":"new"}],"platforms":[],"structures":[],"regions":[],"ambiances":[],"travelators":[]})).unwrap();
        assert_eq!(state.users["peer"]["nickname"], "Friend");
        assert_eq!(state.users["peer"]["x"], 3);
        assert_eq!(state.player.as_ref().unwrap().id, "self");
        assert!(!state.items.contains_key("old"));
        assert!(state.items.contains_key("new"));
        state.apply(&json!({"type":"auth_required"})).unwrap();
        assert!(state.users.is_empty());
    }

    #[test]
    fn presence_keeps_server_boarding_state_and_defaults_to_not_riding() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":1,"y":2,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}})).unwrap();
        assert!(
            state
                .player
                .as_ref()
                .unwrap()
                .riding_travelator_id
                .is_none()
        );
        state.apply(&json!({"type":"update_position","id":"self","x":2,"y":2,"z":0,"facingDeg":0,"acousticZoneId":"floor:0","ridingTravelatorId":"belt"})).unwrap();
        assert_eq!(
            state
                .player
                .as_ref()
                .unwrap()
                .riding_travelator_id
                .as_deref(),
            Some("belt")
        );
        state.apply(&json!({"type":"update_position","id":"self","x":3,"y":2,"z":0,"facingDeg":0,"acousticZoneId":"floor:0","ridingTravelatorId":null})).unwrap();
        assert!(
            state
                .player
                .as_ref()
                .unwrap()
                .riding_travelator_id
                .is_none()
        );
    }

    #[test]
    fn snapshots_and_corrections_replace_authoritative_state() {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","nickname":"You","x":1,"y":2,"z":40,"facingDeg":90,"acousticZoneId":"floor:40"}, "items":[{"id":"old"}]})).unwrap();
        state.apply(&json!({"type":"update_position","id":"self","x":5,"y":2,"z":0,"facingDeg":45,"acousticZoneId":"floor:0"})).unwrap();
        let player = state.player.as_ref().unwrap();
        assert_eq!((player.x, player.z, player.facing_deg), (5, 0, 45));
        assert_eq!(player.nickname, "You");
        state
            .apply(&json!({"type":"item_remove","itemId":"old"}))
            .unwrap();
        assert!(state.items.is_empty());
        state.apply(&json!({"type":"auth_required"})).unwrap();
        assert!(state.player.is_none());
    }
}
