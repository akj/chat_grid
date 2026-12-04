//! Native forms only collect user input; the server validates account and world rules.
use chatgrid::session::SavedServers;
use std::{cell::RefCell, rc::Rc};
use wxdragon::prelude::*;

pub(super) struct Credentials {
    pub username: String,
    pub password: String,
    pub email: Option<String>,
}

pub(super) struct Connection {
    pub url: String,
    pub register: bool,
    pub credentials: Credentials,
}

/// Collect the grid address and account choice in one dialog.
pub(super) fn connection(
    parent: &Frame,
    servers: &SavedServers,
    reconnect_urls: &[String],
    initial_url: Option<&str>,
    register_initially: bool,
    policy: Option<(String, chatgrid::session::AuthPolicy)>,
) -> Option<Connection> {
    let dialog = Dialog::builder(parent, "Connect to ChatGrid")
        .with_size(580, 500)
        .build();
    let layout = BoxSizer::builder(Orientation::Vertical).build();
    let url_label = StaticText::builder(&dialog).with_label("Grid URL").build();
    layout.add(&url_label, 0, SizerFlag::All, 8);
    let address = ComboBox::builder(&dialog).build();
    address.set_name("Grid URL");
    for server in &servers.entries {
        address.append(&server.url);
    }
    let initial_url = initial_url
        .or_else(|| servers.entries.first().map(|entry| entry.url.as_str()))
        .unwrap_or("");
    address.set_value(initial_url);
    layout.add(&address, 0, SizerFlag::Expand | SizerFlag::All, 8);
    let username = input(&dialog, &layout, "Username", false);
    username.change_value(servers.username(initial_url).unwrap_or(""));
    let password = input(&dialog, &layout, "Password", true);
    let register = CheckBox::builder(&dialog)
        .with_label("Register a new account")
        .build();
    register.set_name("Register a new account");
    register.set_value(register_initially);
    layout.add(&register, 0, SizerFlag::All, 8);
    let confirmation_label = StaticText::builder(&dialog)
        .with_label("Confirm password")
        .build();
    layout.add(&confirmation_label, 0, SizerFlag::All, 8);
    let confirmation = TextCtrl::builder(&dialog)
        .with_style(TextCtrlStyle::Password)
        .build();
    confirmation.set_name("Confirm password");
    layout.add(&confirmation, 0, SizerFlag::Expand | SizerFlag::All, 8);
    let email_label = StaticText::builder(&dialog)
        .with_label("Email (optional)")
        .build();
    layout.add(&email_label, 0, SizerFlag::All, 8);
    let email = TextCtrl::builder(&dialog).build();
    email.set_name("Email (optional)");
    layout.add(&email, 0, SizerFlag::Expand | SizerFlag::All, 8);
    confirmation.show(register_initially);
    confirmation_label.show(register_initially);
    email.show(register_initially);
    email_label.show(register_initially);
    register.on_toggled(move |_| {
        let visible = register.get_value();
        confirmation.show(visible);
        confirmation_label.show(visible);
        email.show(visible);
        email_label.show(visible);
        dialog.layout();
        dialog.fit();
    });
    let feedback = StaticText::builder(&dialog)
        .with_label("Enter your account details, or choose Connect for a remembered sign-in.")
        .build();
    layout.add(&feedback, 0, SizerFlag::All, 8);
    let buttons = BoxSizer::builder(Orientation::Horizontal).build();
    let connect = Button::builder(&dialog)
        .with_id(ID_OK)
        .with_label("Connect")
        .build();
    let cancel = Button::builder(&dialog)
        .with_id(ID_CANCEL)
        .with_label("Cancel")
        .build();
    let changed_url = Rc::new(RefCell::new(initial_url.to_owned()));
    let known_servers = servers.clone();
    wxdragon::event::WxEvtHandler::bind_internal(
        &address,
        wxdragon::event::EventType::TEXT,
        move |event| {
            let value = address.get_value();
            if *changed_url.borrow() != value {
                *changed_url.borrow_mut() = value.clone();
                username.change_value(known_servers.username(&value).unwrap_or(""));
                password.change_value("");
                confirmation.change_value("");
                email.change_value("");
            }
            event.skip(true);
        },
    );
    let result = Rc::new(RefCell::new(None));
    let submitted = result.clone();
    let reconnect_urls = reconnect_urls.to_vec();
    let known_servers = servers.clone();
    connect.on_click(move |event| {
        event.event.skip(false);
        let url = match chatgrid::session::normalize_server_url(&address.get_value()) {
            Ok(value) => value,
            Err(message) => {
                feedback.set_label(&message);
                feedback.set_name(&message);
                address.set_focus();
                return;
            }
        };
        let name = username.get_value().trim().to_owned();
        let secret = password.get_value();
        let is_register = register.get_value();
        let saved = !is_register
            && secret.is_empty()
            && reconnect_urls.contains(&url)
            && known_servers
                .username(&url)
                .is_some_and(|saved| saved == name);
        let current_policy = policy
            .as_ref()
            .filter(|(grid, _)| grid == &url)
            .map(|(_, value)| value);
        let invalid = if !saved && name.is_empty() {
            Some("Enter a username.".to_owned())
        } else if !saved && secret.is_empty() {
            Some("Enter a password.".to_owned())
        } else if is_register && confirmation.get_value() != secret {
            Some("Passwords do not match.".to_owned())
        } else if is_register
            && current_policy.is_some_and(|p| {
                !(p.username_min_length..=p.username_max_length).contains(&name.chars().count())
            })
        {
            let p = current_policy.unwrap();
            Some(format!(
                "Username must be {} to {} characters.",
                p.username_min_length, p.username_max_length
            ))
        } else if is_register
            && current_policy.is_some_and(|p| {
                !(p.password_min_length..=p.password_max_length).contains(&secret.chars().count())
            })
        {
            let p = current_policy.unwrap();
            Some(format!(
                "Password must be {} to {} characters.",
                p.password_min_length, p.password_max_length
            ))
        } else {
            None
        };
        if let Some(message) = invalid {
            feedback.set_label(&message);
            feedback.set_name(&message);
            dialog.layout();
            dialog.fit();
            if name.is_empty() {
                username.set_focus();
            } else if secret.is_empty() {
                password.set_focus();
            } else {
                confirmation.set_focus();
            }
            return;
        }
        password.change_value("");
        confirmation.change_value("");
        *submitted.borrow_mut() = Some(Connection {
            url,
            register: is_register,
            credentials: Credentials {
                username: name,
                password: secret,
                email: is_register
                    .then(|| email.get_value().trim().to_owned())
                    .filter(|value| !value.is_empty()),
            },
        });
        dialog.end_modal(ID_OK);
    });
    cancel.on_click(move |_| dialog.end_modal(ID_CANCEL));
    buttons.add(&connect, 0, SizerFlag::All, 8);
    buttons.add(&cancel, 0, SizerFlag::All, 8);
    layout.add_sizer(&buttons, 0, SizerFlag::All, 0);
    dialog.set_sizer_and_fit(layout, true);
    connect.set_default();
    if initial_url.is_empty() {
        address.set_focus();
    } else {
        password.set_focus();
    }
    let accepted = dialog.show_modal() == ID_OK;
    dialog.destroy();
    if accepted {
        result.borrow_mut().take()
    } else {
        None
    }
}

fn input(dialog: &Dialog, layout: &BoxSizer, name: &str, secret: bool) -> TextCtrl {
    let label = StaticText::builder(dialog).with_label(name).build();
    layout.add(&label, 0, SizerFlag::All, 8);
    let field = TextCtrl::builder(dialog)
        .with_style(if secret {
            TextCtrlStyle::Password
        } else {
            TextCtrlStyle::empty()
        })
        .build();
    field.set_name(name);
    layout.add(&field, 0, SizerFlag::Expand | SizerFlag::All, 8);
    field
}

pub(super) fn document(parent: &Frame, title: &str, contents: &str) {
    let dialog = Dialog::builder(parent, title).with_size(680, 560).build();
    let layout = BoxSizer::builder(Orientation::Vertical).build();
    let text = TextCtrl::builder(&dialog)
        .with_style(TextCtrlStyle::MultiLine | TextCtrlStyle::ReadOnly)
        .build();
    text.set_name(title);
    text.change_value(contents);
    text.set_insertion_point(0);
    layout.add(&text, 1, SizerFlag::Expand | SizerFlag::All, 8);
    let close = Button::builder(&dialog)
        .with_id(ID_CANCEL)
        .with_label("Close")
        .build();
    close.on_click(move |_| dialog.end_modal(ID_CANCEL));
    layout.add(&close, 0, SizerFlag::All, 8);
    dialog.set_sizer(layout, true);
    text.set_focus();
    dialog.show_modal();
    dialog.destroy();
}

pub(super) fn settings(parent: &Frame, current: &super::Preferences) -> Option<super::Preferences> {
    let dialog = Dialog::builder(parent, "Settings")
        .with_size(480, 260)
        .build();
    let layout = BoxSizer::builder(Orientation::Vertical).build();
    let input_choices = chatgrid::audio_devices::choices(
        chatgrid::audio_devices::Flow::Input,
        current.input_device.as_deref(),
    );
    let output_choices = chatgrid::audio_devices::choices(
        chatgrid::audio_devices::Flow::Output,
        current.output_device.as_deref(),
    );
    let input_label = StaticText::builder(&dialog)
        .with_label("Microphone")
        .build();
    layout.add(&input_label, 0, SizerFlag::All, 8);
    let input_device = Choice::builder(&dialog).build();
    input_device.set_name("Microphone");
    for choice in &input_choices {
        input_device.append(&choice.label);
    }
    input_device.set_selection(
        input_choices
            .iter()
            .position(|choice| choice.id == current.input_device)
            .unwrap_or(0) as u32,
    );
    layout.add(&input_device, 0, SizerFlag::Expand | SizerFlag::All, 8);
    let output_label = StaticText::builder(&dialog)
        .with_label("Playback device")
        .build();
    layout.add(&output_label, 0, SizerFlag::All, 8);
    let output_device = Choice::builder(&dialog).build();
    output_device.set_name("Playback device");
    for choice in &output_choices {
        output_device.append(&choice.label);
    }
    output_device.set_selection(
        output_choices
            .iter()
            .position(|choice| choice.id == current.output_device)
            .unwrap_or(0) as u32,
    );
    layout.add(&output_device, 0, SizerFlag::Expand | SizerFlag::All, 8);
    let speech = CheckBox::builder(&dialog)
        .with_label("Speak world events with screen reader")
        .build();
    speech.set_value(current.speech_enabled);
    layout.add(&speech, 0, SizerFlag::All, 8);
    let sounds = CheckBox::builder(&dialog)
        .with_label("Play interface sounds")
        .build();
    sounds.set_value(current.sounds_enabled);
    layout.add(&sounds, 0, SizerFlag::All, 8);
    let volume_label = StaticText::builder(&dialog)
        .with_label("Master volume")
        .build();
    layout.add(&volume_label, 0, SizerFlag::All, 8);
    let volume = Slider::builder(&dialog)
        .with_min_value(0)
        .with_max_value(100)
        .with_value((current.master_gain * 100.0).round() as i32)
        .build();
    volume.set_name("Master volume");
    layout.add(&volume, 0, SizerFlag::Expand | SizerFlag::All, 8);
    let buttons = BoxSizer::builder(Orientation::Horizontal).build();
    let save = Button::builder(&dialog)
        .with_id(ID_OK)
        .with_label("Save")
        .build();
    let cancel = Button::builder(&dialog)
        .with_id(ID_CANCEL)
        .with_label("Cancel")
        .build();
    save.on_click(move |_| dialog.end_modal(ID_OK));
    cancel.on_click(move |_| dialog.end_modal(ID_CANCEL));
    buttons.add(&save, 0, SizerFlag::All, 8);
    buttons.add(&cancel, 0, SizerFlag::All, 8);
    layout.add_sizer(&buttons, 0, SizerFlag::All, 0);
    dialog.set_sizer_and_fit(layout, true);
    speech.set_focus();
    let result = (dialog.show_modal() == ID_OK).then(|| super::Preferences {
        effect_levels: current.effect_levels.clone(),
        input_device: input_device
            .get_selection()
            .and_then(|index| input_choices.get(index as usize))
            .and_then(|choice| choice.id.clone()),
        output_device: output_device
            .get_selection()
            .and_then(|index| output_choices.get(index as usize))
            .and_then(|choice| choice.id.clone()),
        listen: current.listen.clone(),
        microphone_gain: current.microphone_gain,
        hrtf: current.hrtf,
        mono: current.mono,
        speech_enabled: speech.get_value(),
        sounds_enabled: sounds.get_value(),
        world_enabled: current.world_enabled,
        item_enabled: current.item_enabled,
        media_enabled: current.media_enabled,
        voice_enabled: current.voice_enabled,
        master_gain: volume.get_value() as f32 / 100.0,
    });
    dialog.destroy();
    result
}

pub(super) fn text(
    parent: &Frame,
    title: &str,
    label: &str,
    initial: &str,
    max_length: usize,
    controls: Option<chatgrid::property_controls::NumericEntry>,
    adjusted: impl Fn(&chatgrid::property_controls::Adjustment) + 'static,
) -> Option<String> {
    text_input(
        parent,
        TextInput {
            title,
            label,
            initial,
            max_length,
            submit_label: "Save",
        },
        move |field| {
            if let Some(controls) = controls {
                let fallback = controls.fallback.clone();
                numeric_keys(field, controls, move || Some(fallback.clone()), adjusted);
            }
        },
        |_| true,
    )
}

/// Bind numeric entry once; caller retains validation and optional live tuning.
pub(super) fn numeric_keys(
    field: TextCtrl,
    controls: chatgrid::property_controls::NumericEntry,
    fallback: impl Fn() -> Option<serde_json::Value> + 'static,
    adjusted: impl Fn(&chatgrid::property_controls::Adjustment) + 'static,
) {
    field.on_key_down(move |event| {
        let WindowEventData::Keyboard(key) = &event else {
            return;
        };
        let Some(key) = key
            .get_key_code()
            .and_then(chatgrid::property_controls::PropertyKey::from_numeric_wx)
        else {
            event.skip(true);
            return;
        };
        event.skip(false);
        let Some(fallback) = fallback() else {
            return;
        };
        if let Some(change) = chatgrid::property_controls::adjust_numeric_text(
            &field.get_value(),
            &controls.metadata,
            &fallback,
            key,
        ) {
            field.change_value(&change.value.to_string());
            field.set_insertion_point_end();
            adjusted(&change);
        }
    });
}

pub(super) struct TextInput<'a> {
    pub title: &'a str,
    pub label: &'a str,
    pub initial: &'a str,
    pub max_length: usize,
    pub submit_label: &'a str,
}

pub(super) fn text_input(
    parent: &Frame,
    input_spec: TextInput<'_>,
    configure: impl FnOnce(TextCtrl),
    validate: impl Fn(&str) -> bool + 'static,
) -> Option<String> {
    let TextInput {
        title,
        label,
        initial,
        max_length,
        submit_label,
    } = input_spec;
    let dialog = Dialog::builder(parent, title).with_size(520, 220).build();
    let layout = BoxSizer::builder(Orientation::Vertical).build();
    let field = input(&dialog, &layout, label, false);
    field.change_value(initial);
    field.set_max_length(max_length);
    let buttons = BoxSizer::builder(Orientation::Horizontal).build();
    // A stock OK button can close the dialog through wx's default handler
    // even when validation keeps the field active.
    let save = Button::builder(&dialog).with_label(submit_label).build();
    let cancel = Button::builder(&dialog)
        .with_id(ID_CANCEL)
        .with_label("Cancel")
        .build();
    save.on_click(move |_| {
        if validate(&field.get_value()) {
            dialog.end_modal(ID_OK);
        } else {
            field.set_focus();
            field.set_selection(0, -1);
        }
    });
    cancel.on_click(move |_| dialog.end_modal(ID_CANCEL));
    buttons.add(&save, 0, SizerFlag::All, 8);
    buttons.add(&cancel, 0, SizerFlag::All, 8);
    layout.add_sizer(&buttons, 0, SizerFlag::All, 0);
    dialog.set_sizer_and_fit(layout, true);
    save.set_default();
    configure(field);
    field.set_focus();
    field.set_selection(0, -1);
    let result = (dialog.show_modal() == ID_OK).then(|| field.get_value());
    dialog.destroy();
    result
}

pub(super) fn confirm(parent: &Frame, title: &str, message: &str) -> bool {
    // The native question icon can also play the Windows question sound.
    let icon = if super::silent_ui_test() {
        MessageDialogStyle::IconNone
    } else {
        MessageDialogStyle::IconQuestion
    };
    let dialog = MessageDialog::builder(parent, message, title)
        .with_style(MessageDialogStyle::YesNo | MessageDialogStyle::NoDefault | icon)
        .build();
    let accepted = dialog.show_modal() == ID_YES;
    dialog.destroy();
    accepted
}
