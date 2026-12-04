//! Deferred forms keep the application borrow out of nested native event loops.
use super::{App, forms};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};

thread_local! {
    static ACTIVE_APP: RefCell<Weak<RefCell<App>>> = const { RefCell::new(Weak::new()) };
}

pub(super) enum TextAction {
    CommandText {
        command_id: String,
        title: String,
        label: String,
        maximum: usize,
        submit_label: String,
        target_id: Option<String>,
    },
    EntityProperty {
        target: super::entity_builder::Target,
        key: String,
        numeric: bool,
    },
    DoorPlacement {
        wall_id: String,
        revision: String,
    },
    CheckpointLabel,
    NewAdminRole,
    TravelatorProperty {
        key: String,
        numeric: bool,
    },
    RegionProperty {
        id: String,
        key: String,
        numeric: bool,
    },
    BuilderProperty {
        key: String,
        numeric: bool,
    },
    Property {
        expected_version: Option<u64>,
        item_id: String,
        key: String,
        numeric: bool,
    },
    Interaction {
        action: Value,
        session_id: String,
    },
}

pub(super) enum Request {
    EntityConfirmation {
        title: String,
        message: String,
        packet: Value,
        operation: super::entity_builder::Confirmation,
    },
    InteractionConfirm {
        title: String,
        message: String,
        action: Value,
        session_id: String,
    },
    MicrophoneGain,
    Server(bool),
    ConfirmTravelatorDelete {
        label: String,
        confirmation: String,
        expected_revision: Value,
    },
    ConfirmRegionDelete {
        id: String,
        label: String,
        confirmation: String,
    },
    Settings,
    Text {
        title: String,
        label: String,
        initial: String,
        maximum: usize,
        controls: Option<chatgrid::property_controls::NumericEntry>,
        action: TextAction,
    },
    Confirm {
        title: String,
        message: String,
        packet: Value,
        close: bool,
    },
    Document {
        title: String,
        body: String,
    },
    Update(crate::updates::Release),
}

pub(super) struct Pending {
    request: Request,
    generation: u64,
    builder_category: Option<&'static str>,
}

pub(super) fn register(app: &Rc<RefCell<App>>) {
    ACTIVE_APP.with(|slot| *slot.borrow_mut() = Rc::downgrade(app));
}

impl App {
    pub(super) fn request_dialog(&mut self, request: Request) {
        if self.dialog_active {
            return;
        }
        self.dialog_active = true;
        self.walking_keys.clear();
        self.pending_dialog = Some(Pending {
            request,
            generation: self.world_generation,
            builder_category: self.screen.builder_category(),
        });
        // The closure captures no UI pointer or non-Send Rc. Resolution occurs only
        // on the registered UI thread, after the current callback has returned.
        wxdragon::call_after(Box::new(|| {
            ACTIVE_APP.with(|slot| {
                if let Some(app) = slot.borrow().upgrade() {
                    dispatch(&app);
                }
            })
        }));
    }
}

fn dispatch(state: &Rc<RefCell<App>>) {
    let (pending, frame, servers, preferences, reconnect_urls, current_url, policy) = {
        let mut app = state.borrow_mut();
        let Some(pending) = app.pending_dialog.take() else {
            return;
        };
        let url = app
            .session
            .as_ref()
            .map(|session| session.server_url.clone());
        let policy = url
            .as_ref()
            .zip(app.state.auth_policy)
            .map(|(url, policy)| (url.clone(), policy));
        (
            pending,
            app.frame,
            app.servers.clone(),
            app.preferences.clone(),
            app.saved_reconnect.keys().cloned().collect::<Vec<_>>(),
            url,
            policy,
        )
    };
    // All forms run without borrowing App. Timer callbacks continue to consume
    // world packets and update audio while the user types or reads a document.
    let builder_still_open = |app: &App| {
        pending.builder_category.is_none_or(|category| {
            app.screen.builder_category() == Some(category)
                && app.state.builder_category_available(category)
        })
    };
    match pending.request {
        Request::EntityConfirmation {
            title,
            message,
            packet,
            operation,
        } => {
            let accepted = forms::confirm(&frame, &title, &message);
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if accepted && valid(&app, pending.generation) && builder_still_open(&app) {
                app.entity_confirmation(packet, operation);
            }
        }
        Request::InteractionConfirm {
            title,
            message,
            action,
            session_id,
        } => {
            let accepted = forms::confirm(&frame, &title, &message);
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if valid(&app, pending.generation) && app.interaction_is_current(&session_id) {
                if accepted {
                    app.send_interaction(action, None);
                } else {
                    app.interaction_back();
                }
            }
        }
        Request::ConfirmTravelatorDelete {
            label,
            confirmation,
            expected_revision,
        } => {
            let accepted = forms::confirm(&frame, &label, &confirmation);
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if accepted && app.world_generation == pending.generation && builder_still_open(&app) {
                app.delete_travelator(expected_revision);
            }
        }
        Request::ConfirmRegionDelete {
            id,
            label,
            confirmation,
        } => {
            let accepted = forms::confirm(&frame, &label, &confirmation);
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if accepted && valid(&app, pending.generation) && builder_still_open(&app) {
                app.delete_region(&id);
            }
        }
        Request::MicrophoneGain => {
            super::mic_gain::edit(state, pending.generation);
            state.borrow_mut().dialog_active = false;
        }
        Request::Server(register) => {
            let value = forms::connection(
                &frame,
                &servers,
                &reconnect_urls,
                current_url.as_deref(),
                register,
                policy,
            );
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if let Some(connection) = value {
                app.connect_to_with_credentials(
                    &connection.url,
                    connection.register,
                    connection.credentials,
                );
            }
        }
        Request::Settings => {
            let value = forms::settings(&frame, &preferences);
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if let Some(preferences) = value {
                app.apply_settings(preferences);
            }
        }
        Request::Text {
            title,
            label,
            initial,
            maximum,
            controls,
            action,
        } => {
            let preview = match &action {
                TextAction::Property {
                    item_id,
                    key,
                    numeric: true,
                    ..
                } => Some((item_id.clone(), key.clone())),
                _ => None,
            };
            let feedback = state.clone();
            let generation = pending.generation;
            let value = if let TextAction::CommandText { submit_label, .. } = &action {
                let validation = state.clone();
                let field_label = label.clone();
                forms::text_input(
                    &frame,
                    forms::TextInput {
                        title: &title,
                        label: &label,
                        initial: &initial,
                        max_length: maximum.saturating_mul(2),
                        submit_label,
                    },
                    |_| {},
                    move |value| {
                        if value.chars().count() <= maximum {
                            return true;
                        }
                        validation.borrow().say(
                            &format!("{field_label} must be at most {maximum} characters."),
                            true,
                        );
                        false
                    },
                )
            } else {
                forms::text(
                    &frame,
                    &title,
                    &label,
                    &initial,
                    maximum,
                    controls,
                    move |adjustment| {
                        let app = feedback.borrow();
                        if valid(&app, generation) {
                            if let Some((item_id, key)) = &preview {
                                app.preview_piano_numeric(item_id, key, &adjustment.value);
                            }
                            app.say(&super::browser::value_label(&adjustment.value), true);
                            app.ui_cue(if adjustment.hit_boundary {
                                crate::sound::UiCue::Cancel
                            } else {
                                crate::sound::UiCue::Blip
                            });
                        }
                    },
                )
            };
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if valid(&app, pending.generation) && builder_still_open(&app) {
                if let TextAction::Interaction { session_id, .. } = &action
                    && !app.interaction_is_current(session_id)
                {
                    return;
                }
                if let Some(value) = value {
                    apply_text(&mut app, action, value);
                } else if matches!(action, TextAction::Interaction { .. }) {
                    app.interaction_back();
                }
            }
        }
        Request::Confirm {
            title,
            message,
            packet,
            close,
        } => {
            let accepted = forms::confirm(&frame, &title, &message);
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if accepted
                && valid(&app, pending.generation)
                && builder_still_open(&app)
                && app.send(packet)
                && close
            {
                app.close_screen();
            }
        }
        Request::Document { title, body } => {
            forms::document(&frame, &title, &body);
            state.borrow_mut().dialog_active = false;
        }
        Request::Update(release) => {
            let accepted = forms::confirm(
                &frame,
                "ChatGrid update",
                &format!(
                    "Version {} is available. Download and install it?",
                    release.version
                ),
            );
            let mut app = state.borrow_mut();
            app.dialog_active = false;
            if accepted {
                app.install_update(release);
            }
        }
    }
}

fn valid(app: &App, generation: u64) -> bool {
    if app.world_generation == generation {
        true
    } else {
        app.say(
            "The grid changed while this form was open. Open it again to continue.",
            true,
        );
        false
    }
}

fn apply_text(app: &mut App, action: TextAction, value: String) {
    match action {
        TextAction::CommandText {
            command_id,
            title,
            label,
            maximum,
            submit_label,
            target_id,
        } => {
            let result = if let Some(session) = &app.session {
                if command_id == "editNickname" {
                    session
                        .send(json!({"type":"update_nickname", "nickname":value}))
                        .map(|()| None)
                } else {
                    let result = if let Some(target_id) = target_id.as_deref() {
                        session.chat_to(&value, target_id)
                    } else if command_id == "openPrivateChat" {
                        session.private_chat(&value)
                    } else {
                        session.chat(&value)
                    };
                    result.map(Some)
                }
            } else {
                Err("Connect to a grid first.".to_owned())
            };
            let failed = result.is_err();
            let is_chat = command_id != "editNickname";
            if is_chat || failed {
                app.command_text_retry = Some(super::commands::RetryText {
                    action: TextAction::CommandText {
                        command_id,
                        title,
                        label,
                        maximum,
                        submit_label,
                        target_id,
                    },
                    draft: value.clone(),
                    generation: app.world_generation,
                    failed,
                });
            }
            match result {
                Ok(Some(request_id)) => app.chat_composer.submitted(request_id, value),
                Ok(None) => {}
                Err(error) => {
                    app.say(&error, true);
                    app.retry_command_text();
                }
            }
        }
        TextAction::CheckpointLabel => app.capture_checkpoint(value),
        TextAction::BuilderProperty { key, numeric } => {
            app.remember_builder_draft(&key, &value);
            let value = match parse_property_text(&value, numeric) {
                Ok(value) => value,
                Err(error) => {
                    app.say(error, true);
                    return;
                }
            };
            app.set_builder_property(&key, value);
        }
        TextAction::EntityProperty {
            target,
            key,
            numeric,
        } => app.entity_text(target, &key, value, numeric),
        TextAction::DoorPlacement { wall_id, revision } => {
            app.create_entity_door(wall_id, revision, value)
        }
        TextAction::TravelatorProperty { key, numeric } => {
            app.travelator_text(&key, value, numeric);
        }
        TextAction::RegionProperty { id, key, numeric } => {
            let parsed = match parse_property_text(&value, numeric) {
                Ok(value) => value,
                Err(error) => {
                    app.say(error, true);
                    return;
                }
            };
            app.set_region_property(&id, &key, parsed, value);
        }
        TextAction::NewAdminRole => app.create_admin_role(value),
        TextAction::Property {
            expected_version,
            item_id,
            key,
            numeric,
        } => {
            app.property_drafts.insert(
                (item_id.clone(), key.clone()),
                super::item_fields::Draft {
                    text: value.clone(),
                    version: expected_version,
                },
            );
            let value = match parse_property_text(&value, numeric) {
                Ok(value) => value,
                Err(error) => {
                    app.say(error, true);
                    return;
                }
            };
            app.queue_property_at_version(&item_id, &key, value, expected_version);
        }
        TextAction::Interaction { action, session_id } => {
            if app.interaction_is_current(&session_id) {
                app.send_interaction(action, Some(value));
            }
        }
    }
}

pub(super) fn parse_property_text(value: &str, numeric: bool) -> Result<Value, &'static str> {
    if !numeric {
        return Ok(json!(value));
    }
    let number = value.trim().parse::<f64>().map_err(|_| "Enter a number.")?;
    if !number.is_finite() {
        return Err("Enter a finite number.");
    }
    Ok(super::browser::number_value(number))
}
