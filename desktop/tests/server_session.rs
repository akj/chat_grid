//! Run through scripts/test_session.py against an isolated real Python signaling service.

use chatgrid::session::{Session, SessionEvent, SessionState};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

fn wait_for(session: &Session, state: &mut SessionState, kind: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match session.try_recv() {
            Some(SessionEvent::Packet(packet)) => {
                state.apply(&packet).unwrap();
                let own_position = kind != "update_position"
                    || packet["id"].as_str()
                        == state.player.as_ref().map(|player| player.id.as_str());
                if packet["type"] == kind && own_position {
                    return packet;
                }
            }
            Some(SessionEvent::Disconnected(message)) => panic!("Unexpected disconnect: {message}"),
            _ => {}
        }
        assert!(Instant::now() < deadline, "Timed out waiting for {kind}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_registration_login_movement_and_chat() {
    let url = std::env::var("CHGRID_TEST_SERVER").expect("CHGRID_TEST_SERVER");
    let session = Session::connect(&url).unwrap();
    let mut state = SessionState::default();
    wait_for(&session, &mut state, "auth_required");
    session
        .register("native_test", "Native-Test-Password", None)
        .unwrap();
    let result = wait_for(&session, &mut state, "auth_result");
    assert_eq!(result["ok"], true, "Registration failed");
    wait_for(&session, &mut state, "welcome");
    session.send(json!({"type":"welcome_ready"})).unwrap();
    let initial = state.player.as_ref().unwrap().clone();
    session
        .send(json!({"type":"ping","clientSentAt":12345}))
        .unwrap();
    assert_eq!(
        wait_for(&session, &mut state, "pong")["clientSentAt"],
        12345
    );
    session.move_by(1, 0, 0, &state).unwrap();
    wait_for(&session, &mut state, "update_position");
    assert_eq!(state.player.as_ref().unwrap().x, initial.x + 1);
    assert_eq!(state.player.as_ref().unwrap().z, initial.z);
    // Queue two intents before reading either acknowledgment. A budget rejection
    // must preserve the canonical origin for the next walking step.
    let tick_ms = state.welcome.as_ref().unwrap()["worldConfig"]["movementTickMs"]
        .as_u64()
        .unwrap();
    std::thread::sleep(Duration::from_millis(tick_ms + 20));
    session.move_by(1, 0, 0, &state).unwrap();
    session.move_by(1, 0, 0, &state).unwrap();
    assert_eq!(state.player.as_ref().unwrap().x, initial.x + 1);
    wait_for(&session, &mut state, "update_position");
    assert_eq!(state.player.as_ref().unwrap().x, initial.x + 2);
    wait_for(&session, &mut state, "update_position");
    let after_burst = state.player.as_ref().unwrap().x;
    // The fixed rate window may roll over between processing the two requests.
    assert!((initial.x + 2..=initial.x + 3).contains(&after_burst));
    std::thread::sleep(Duration::from_millis(tick_ms + 20));
    session.move_by(1, 0, 0, &state).unwrap();
    wait_for(&session, &mut state, "update_position");
    assert_eq!(state.player.as_ref().unwrap().x, after_burst + 1);
    session.turn("right").unwrap();
    wait_for(&session, &mut state, "update_position");
    assert_eq!(
        state.player.as_ref().unwrap().facing_deg,
        (initial.facing_deg + 45) % 360
    );
    session
        .send(json!({"type":"item_add","itemType":"widget"}))
        .unwrap();
    let created = wait_for(&session, &mut state, "item_action_result");
    assert_eq!(created["ok"], true);
    let item_id = created["itemId"].as_str().unwrap();
    for (field, value) in [("emitSound", json!("chat.ogg")), ("emitVolume", json!(25))] {
        session.send(json!({"type":"item_update","itemId":item_id,"fieldEdit":{
            "field":field,"operation":"set","value":value,"expectedVersion":state.items[item_id]["version"]
        }})).unwrap();
        let updated = wait_for(&session, &mut state, "item_action_result");
        assert_eq!(updated["ok"], true, "{updated}");
    }
    let mut audio = chatgrid::world_audio::AudioScene::default();
    audio.update(&state, chatgrid::world_audio::AudioSettings::default());
    assert_eq!(audio.mix_emitter(&format!("item:{item_id}")).gain, 0.25);
    assert_eq!(
        state.items[item_id]["params"]["emitSound"],
        "sounds/chat.ogg"
    );
    let chat_request = session.chat("Hello from the native client").unwrap();
    loop {
        let chat = wait_for(&session, &mut state, "chat_message");
        if chat["senderId"] == initial.id && chat["message"] == "Hello from the native client" {
            break;
        }
    }
    let acknowledgement = wait_for(&session, &mut state, "chat_submit_result");
    assert_eq!(acknowledgement["requestId"], chat_request);
    assert_eq!(acknowledgement["ok"], true);
    let before = state.player.as_ref().unwrap().clone();
    assert!(session.move_by(0, 0, 1, &state).is_err());
    session
        .send(json!({"type":"update_position","x":before.x,"y":before.y,"z":before.z+1}))
        .unwrap();
    // The invalid absolute packet has no reply. The next accepted turn reports the live pose.
    session.turn("right").unwrap();
    let pose = wait_for(&session, &mut state, "update_position");
    assert_eq!(pose["facingDeg"], (before.facing_deg + 45) % 360);
    assert_eq!(
        state.player.as_ref().unwrap().z,
        before.z,
        "Server must reject changing floors by sending coordinates"
    );
    let token = result["sessionToken"].as_str().unwrap();
    {
        let (observer, mut presence) = register(&url, "reconnect_observer");
        // The observer's ready packet must be processed before it can witness departure.
        observer
            .send(json!({"type":"ping","clientSentAt":98765}))
            .unwrap();
        assert_eq!(
            wait_for(&observer, &mut presence, "pong")["clientSentAt"],
            98765
        );
        session.disconnect();
        drop(session);
        // Closing the local socket can precede the server retiring its presence.
        while wait_for(&observer, &mut presence, "user_left")["id"] != initial.id {}
    }
    let session = Session::connect(&url).unwrap();
    let mut state = SessionState::default();
    wait_for(&session, &mut state, "auth_required");
    session
        .send(json!({"type":"auth_resume","sessionToken":token}))
        .unwrap();
    assert_eq!(wait_for(&session, &mut state, "auth_result")["ok"], true);
    wait_for(&session, &mut state, "welcome");
    session.send(json!({"type":"welcome_ready"})).unwrap();
    assert_eq!(state.player.as_ref().unwrap().nickname, before.nickname);
    session.send(json!({"type":"auth_logout"})).unwrap();
    assert_eq!(
        wait_for(&session, &mut state, "auth_result")["message"],
        "Logged out."
    );
    drop(session);
    let session = Session::connect(&url).unwrap();
    let mut state = SessionState::default();
    wait_for(&session, &mut state, "auth_required");
    session
        .send(json!({"type":"auth_resume","sessionToken":token}))
        .unwrap();
    assert_eq!(wait_for(&session, &mut state, "auth_result")["ok"], false);
    session.login("native_test", "wrong-password").unwrap();
    let denied = wait_for(&session, &mut state, "auth_result");
    assert_eq!(denied["ok"], false);
    assert!(!state.authenticated);
    session
        .login("native_test", "Native-Test-Password")
        .unwrap();
    assert_eq!(wait_for(&session, &mut state, "auth_result")["ok"], true);
    wait_for(&session, &mut state, "welcome");
    assert!(state.authenticated);
    session.disconnect();
}

fn register(url: &str, username: &str) -> (Session, SessionState) {
    let (session, state, _) = register_with_reconnect(url, username);
    (session, state)
}

fn register_with_reconnect(url: &str, username: &str) -> (Session, SessionState, String) {
    let session = Session::connect(url).unwrap();
    let mut state = SessionState::default();
    wait_for(&session, &mut state, "auth_required");
    session
        .register(username, "Native-Test-Password", None)
        .unwrap();
    let result = wait_for(&session, &mut state, "auth_result");
    assert_eq!(result["ok"], true);
    let reconnect_token = result["reconnectToken"]
        .as_str()
        .expect("registration must return a reconnect token")
        .to_owned();
    wait_for(&session, &mut state, "welcome");
    session.send(json!({"type":"welcome_ready"})).unwrap();
    (session, state, reconnect_token)
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn reconnect_tokens_allow_manual_takeover_across_independent_devices() {
    let url = std::env::var("CHGRID_TEST_SERVER").unwrap();
    let (first, mut first_state, first_token) = register_with_reconnect(&url, "manual_takeover");

    let second = Session::connect(&url).unwrap();
    let mut second_state = SessionState::default();
    wait_for(&second, &mut second_state, "auth_required");
    second
        .login("manual_takeover", "Native-Test-Password")
        .unwrap();
    let second_result = wait_for(&second, &mut second_state, "auth_result");
    assert_eq!(second_result["ok"], true);
    let second_token = second_result["reconnectToken"]
        .as_str()
        .expect("password login must return a reconnect token")
        .to_owned();
    assert_ne!(first_token, second_token);
    wait_for(&second, &mut second_state, "welcome");
    second.send(json!({"type":"welcome_ready"})).unwrap();
    assert_eq!(
        wait_for(&first, &mut first_state, "session_replaced")["message"],
        "You were signed out because this account logged in elsewhere."
    );

    // The displaced device can use its own reconnect credential to take the
    // account back, replacing the independently authenticated second device.
    let takeover = Session::connect(&url).unwrap();
    let mut takeover_state = SessionState::default();
    wait_for(&takeover, &mut takeover_state, "auth_required");
    takeover.reconnect(&first_token).unwrap();
    assert_eq!(
        wait_for(&takeover, &mut takeover_state, "auth_result")["ok"],
        true
    );
    wait_for(&takeover, &mut takeover_state, "welcome");
    takeover.send(json!({"type":"welcome_ready"})).unwrap();
    assert_eq!(
        wait_for(&second, &mut second_state, "session_replaced")["message"],
        "You were signed out because this account logged in elsewhere."
    );

    // The second device's independent reconnect credential remains usable for
    // the same manual takeover flow and replaces the first device in turn.
    let second_takeover = Session::connect(&url).unwrap();
    let mut second_takeover_state = SessionState::default();
    wait_for(
        &second_takeover,
        &mut second_takeover_state,
        "auth_required",
    );
    second_takeover.reconnect(&second_token).unwrap();
    assert_eq!(
        wait_for(&second_takeover, &mut second_takeover_state, "auth_result")["ok"],
        true
    );
    wait_for(&second_takeover, &mut second_takeover_state, "welcome");
    second_takeover
        .send(json!({"type":"welcome_ready"}))
        .unwrap();
    assert_eq!(
        wait_for(&takeover, &mut takeover_state, "session_replaced")["message"],
        "You were signed out because this account logged in elsewhere."
    );
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn password_login_replaces_only_the_previous_account_session() {
    let url = std::env::var("CHGRID_TEST_SERVER").unwrap();
    let (neighbor, mut neighbor_state) = register(&url, "session_neighbor");
    let old = Session::connect(&url).unwrap();
    let mut old_state = SessionState::default();
    wait_for(&old, &mut old_state, "auth_required");
    old.register("session_owner", "Native-Test-Password", None)
        .unwrap();
    let registered = wait_for(&old, &mut old_state, "auth_result");
    let old_token = registered["sessionToken"].as_str().unwrap();
    wait_for(&old, &mut old_state, "welcome");
    old.send(json!({"type":"welcome_ready"})).unwrap();

    let winner = Session::connect(&url).unwrap();
    let mut winner_state = SessionState::default();
    wait_for(&winner, &mut winner_state, "auth_required");
    winner
        .login("session_owner", "Native-Test-Password")
        .unwrap();
    let login = wait_for(&winner, &mut winner_state, "auth_result");
    let current_token = login["sessionToken"].as_str().unwrap();
    assert_ne!(old_token, current_token);
    wait_for(&winner, &mut winner_state, "welcome");
    winner.send(json!({"type":"welcome_ready"})).unwrap();
    assert_eq!(
        wait_for(&old, &mut old_state, "session_replaced")["message"],
        "You were signed out because this account logged in elsewhere."
    );

    // Neither an evicted device nor another tab sharing the winner's cookie
    // can take the active session through automatic resume.
    for token in [old_token, current_token] {
        let passive = Session::connect(&url).unwrap();
        let mut state = SessionState::default();
        wait_for(&passive, &mut state, "auth_required");
        passive
            .send(json!({"type":"auth_resume","sessionToken":token}))
            .unwrap();
        assert_eq!(wait_for(&passive, &mut state, "auth_result")["ok"], false);
    }
    // A chat round trip proves both remaining accounts are still in the world.
    winner.chat("Still here after reconnect").unwrap();
    loop {
        let chat = wait_for(&neighbor, &mut neighbor_state, "chat_message");
        if chat["message"] == "Still here after reconnect" {
            assert_eq!(chat["senderId"], winner_state.player.as_ref().unwrap().id);
            break;
        }
    }
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_private_aliases_and_failed_drafts() {
    use chatgrid::chat::{ChatAcknowledgement, ChatComposer};
    let url = std::env::var("CHGRID_TEST_SERVER").unwrap();
    let (sender, mut state) = register(&url, "native_sender");
    let (recipient, mut recipient_state) = register(&url, "native_recipient");
    recipient
        .send(json!({"type":"update_nickname","nickname":"Native Recipient"}))
        .unwrap();
    assert_eq!(
        wait_for(&recipient, &mut recipient_state, "nickname_result")["accepted"],
        true
    );
    for text in [
        "/msg \"Native Recipient\" first secret",
        "'\"Native Recipient\" second secret",
        "/MSG \"native recipient\" /me literal",
    ] {
        let request_id = sender.chat(text).unwrap();
        let incoming = wait_for(&recipient, &mut recipient_state, "private_message");
        assert_eq!(incoming["direction"], "incoming");
        let outgoing = wait_for(&sender, &mut state, "private_message");
        assert_eq!(outgoing["direction"], "outgoing");
        assert_eq!(incoming["message"], outgoing["message"]);
        let result = wait_for(&sender, &mut state, "chat_submit_result");
        assert_eq!(result["requestId"], request_id);
        assert_eq!(result["ok"], true);
        assert_eq!(result["private"], true);
    }
    let draft = "/msg \"unclosed secret";
    let request_id = sender.chat(draft).unwrap();
    let mut composer = ChatComposer::default();
    composer.submitted(request_id, draft.into());
    let result = wait_for(&sender, &mut state, "chat_submit_result");
    assert!(matches!(
        composer.acknowledge(&result, draft),
        ChatAcknowledgement::Failed(_)
    ));
    let request_id = sender
        .chat_to(
            "/msg literal text",
            &recipient_state.player.as_ref().unwrap().id,
        )
        .unwrap();
    assert_eq!(
        wait_for(&recipient, &mut recipient_state, "private_message")["message"],
        "/msg literal text"
    );
    wait_for(&sender, &mut state, "private_message");
    assert_eq!(
        wait_for(&sender, &mut state, "chat_submit_result")["requestId"],
        request_id
    );
    sender.disconnect();
    recipient.disconnect();
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_public_slash_commands_share_the_server_path() {
    let url = std::env::var("CHGRID_TEST_SERVER").unwrap();
    let (session, mut state) = register(&url, "native_commands");
    for command in ["/me waves", "/up", "/version", "/reboot", "/unknown"] {
        let request_id = session.chat(command).unwrap();
        let result = wait_for(&session, &mut state, "chat_submit_result");
        assert_eq!(result["requestId"], request_id);
        assert_eq!(result["ok"], true);
        assert_eq!(result["private"], false);
        assert_eq!(result["action"], command == "/me waves");
    }
    session.disconnect();
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_target_travel_is_server_phased() {
    use chatgrid::teleport::{TeleportAction, TeleportPresentation};
    use chatgrid::world_audio::AudioPosition;
    let url = std::env::var("CHGRID_TEST_SERVER").unwrap();
    let (target, mut target_state) = register(&url, "native_travel_target");
    for _ in 0..3 {
        std::thread::sleep(Duration::from_millis(220));
        target.move_by(1, 0, 0, &target_state).unwrap();
        wait_for(&target, &mut target_state, "update_position");
    }
    let (actor, mut state) = register(&url, "native_travel_actor");
    let initial = state.player.as_ref().unwrap().clone();
    actor.send(json!({"type":"teleport_to","targetKind":"item","targetId":"missing-item","requestId":"missing"})).unwrap();
    let unavailable = wait_for(&actor, &mut state, "teleport_target_result");
    assert_eq!(unavailable["ok"], false);
    assert_eq!(unavailable["requestId"], "missing");
    assert_eq!(unavailable["message"], "Item not found.");

    let destination = target_state.player.as_ref().unwrap().clone();
    actor
        .send(json!({"type":"update_nickname","nickname":destination.nickname}))
        .unwrap();
    let rejected = wait_for(&actor, &mut state, "nickname_result");
    assert_eq!(rejected["accepted"], false);
    assert_eq!(rejected["reason"], "Nickname already in use.");
    assert_eq!(state.player.as_ref().unwrap().nickname, initial.nickname);
    actor.send(json!({"type":"teleport_to", "targetKind":"user", "targetId":destination.id, "requestId":"native-trip"})).unwrap();
    let start = wait_for(&actor, &mut state, "teleport_transition");
    assert_eq!(start["phase"], "start");
    assert_eq!(start["style"], "travel");
    assert_eq!(state.player.as_ref().unwrap().x, initial.x);
    let mut presentation = TeleportPresentation::default();
    let listener = AudioPosition::from(&initial);
    assert!(matches!(
        presentation.handle(&start, Some(&listener)),
        TeleportAction::Started { fade: None }
    ));
    assert!(presentation.is_active());
    assert!(presentation.listener().is_some());
    let arrive = wait_for(&actor, &mut state, "teleport_transition");
    assert_eq!(arrive["phase"], "arrive");
    assert!(matches!(
        presentation.handle(&arrive, Some(&listener)),
        TeleportAction::Arrived { fade: None }
    ));
    assert!(presentation.listener().is_none());
    let complete = wait_for(&actor, &mut state, "teleport_transition");
    assert_eq!(complete["phase"], "complete");
    assert!(matches!(
        presentation.handle(&complete, Some(&listener)),
        TeleportAction::Completed { .. }
    ));
    assert!(!presentation.is_active());
    assert_eq!(state.player.as_ref().unwrap().x, destination.x);
    assert_eq!(state.player.as_ref().unwrap().z, destination.z);
    assert_eq!(state.player.as_ref().unwrap().id, initial.id);
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_travelator_moves_without_client_ticks_and_allows_walking_off() {
    let url = std::env::var("CHGRID_TEST_SERVER").unwrap();
    let (session, mut state) = register(&url, "native_conveyor");
    session.move_by(0, 1, 0, &state).unwrap();
    wait_for(&session, &mut state, "update_position");
    assert_eq!(
        (
            state.player.as_ref().unwrap().x,
            state.player.as_ref().unwrap().y
        ),
        (0, 1)
    );
    assert!(
        state
            .player
            .as_ref()
            .unwrap()
            .riding_travelator_id
            .is_none()
    );
    std::thread::sleep(Duration::from_millis(220));
    session.move_by(1, 0, 0, &state).unwrap();
    wait_for(&session, &mut state, "update_position");
    assert_eq!(
        state
            .player
            .as_ref()
            .unwrap()
            .riding_travelator_id
            .as_deref(),
        Some("smoke-belt")
    );
    let carried = wait_for(&session, &mut state, "update_position");
    assert_eq!(carried["travelatorId"], "smoke-belt");
    assert!(state.player.as_ref().unwrap().x >= 2);
    std::thread::sleep(Duration::from_millis(120));
    session.move_by(0, 1, 0, &state).unwrap();
    while state.player.as_ref().unwrap().y != 2 {
        wait_for(&session, &mut state, "update_position");
    }
    assert!(
        state
            .player
            .as_ref()
            .unwrap()
            .riding_travelator_id
            .is_none()
    );
    let stopped_x = state.player.as_ref().unwrap().x;
    std::thread::sleep(Duration::from_millis(220));
    session
        .send(json!({"type":"ping","clientSentAt":42}))
        .unwrap();
    wait_for(&session, &mut state, "pong");
    assert_eq!(state.player.as_ref().unwrap().x, stopped_x);
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_clock_use_delivers_the_same_spatial_phrase_to_nearby_users() {
    let url = std::env::var("CHGRID_TEST_SERVER").expect("CHGRID_TEST_SERVER");
    let (actor, mut state) = register(&url, "clock_owner");
    let (peer, mut peer_state) = register(&url, "clock_listener");
    actor
        .send(json!({"type":"item_add","itemType":"clock"}))
        .unwrap();
    let result = wait_for(&actor, &mut state, "item_action_result");
    assert_eq!(result["ok"], true);
    let item = result["itemId"].as_str().unwrap();
    actor
        .send(json!({"type":"item_use","itemId":item}))
        .unwrap();
    let phrase = wait_for(&actor, &mut state, "item_clock_announce");
    assert_eq!(
        phrase,
        wait_for(&peer, &mut peer_state, "item_clock_announce")
    );
    assert_eq!(phrase["itemId"], item);
    assert_eq!(phrase["sounds"][0], "/sounds/clock/el640/its.ogg");
    assert!(phrase["range"].as_f64().unwrap() > 0.0);
    let player = state.player.as_ref().unwrap();
    assert_eq!(
        (
            phrase["x"].as_i64(),
            phrase["y"].as_i64(),
            phrase["z"].as_i64()
        ),
        (
            Some(i64::from(player.x)),
            Some(i64::from(player.y)),
            Some(i64::from(player.z))
        )
    );
    assert_eq!(phrase["acousticZoneId"], player.acoustic_zone_id);
}

#[test]
#[ignore = "requires isolated server from scripts/test_session.py"]
fn real_server_piano_notes_recording_demo_and_cleanup_reach_both_clients() {
    let url = std::env::var("CHGRID_TEST_SERVER").expect("CHGRID_TEST_SERVER");
    let (actor, mut state) = register(&url, "native_pianist");
    let (peer, mut peer_state) = register(&url, "native_piano_listener");
    actor
        .send(json!({"type":"item_add","itemType":"piano"}))
        .unwrap();
    let result = wait_for(&actor, &mut state, "item_action_result");
    assert_eq!(result["ok"], true);
    let item = result["itemId"].as_str().unwrap().to_owned();
    actor
        .send(json!({"type":"item_use","itemId":item}))
        .unwrap();
    let entered = wait_for(&actor, &mut state, "item_piano_status");
    assert_eq!(entered["event"], "use_mode_entered");
    let session_id = entered["sessionId"].as_str().unwrap().to_owned();
    actor
        .send(json!({"type":"item_piano_recording","sessionId":session_id,"itemId":item,"action":"toggle_record"}))
        .unwrap();
    assert_eq!(
        wait_for(&actor, &mut state, "item_piano_status")["recordingState"],
        "recording"
    );
    // Drain the recording result before testing the server's rejected demo control.
    loop {
        let result = wait_for(&actor, &mut state, "item_action_result");
        if result["message"] == "Recording started." {
            break;
        }
    }
    actor
        .send(json!({"type":"item_piano_recording","sessionId":session_id,"itemId":item,"action":"demo"}))
        .unwrap();
    assert_eq!(
        wait_for(&actor, &mut state, "item_action_result")["ok"],
        false
    );
    actor
        .send(json!({"type":"item_piano_note","sessionId":session_id,"itemId":item,"keyId":"KeyA","midi":60,"on":true}))
        .unwrap();
    let live = wait_for(&peer, &mut peer_state, "item_piano_note");
    assert_eq!(live["senderId"], state.player.as_ref().unwrap().id);
    assert_eq!(live["midi"], 60);
    assert_eq!(live["on"], true);
    actor
        .send(json!({"type":"item_piano_note","sessionId":session_id,"itemId":item,"keyId":"KeyA","midi":60,"on":false}))
        .unwrap();
    assert_eq!(
        wait_for(&peer, &mut peer_state, "item_piano_note")["on"],
        false
    );
    actor
        .send(json!({"type":"item_piano_recording","sessionId":session_id,"itemId":item,"action":"stop_record"}))
        .unwrap();
    assert_eq!(
        wait_for(&actor, &mut state, "item_piano_status")["recordingState"],
        "idle"
    );
    let saved_song = state.items[&item]["params"]["songId"].clone();
    actor
        .send(json!({"type":"item_piano_recording","sessionId":session_id,"itemId":item,"action":"playback"}))
        .unwrap();
    let saved = wait_for_piano_note(&actor, &mut state, None, true);
    let saved_source = saved["senderId"].as_str().unwrap().to_owned();
    wait_for_piano_note(&actor, &mut state, Some(&saved_source), false);
    actor
        .send(json!({"type":"item_piano_recording","sessionId":session_id,"itemId":item,"action":"demo"}))
        .unwrap();
    let demo = wait_for_piano_note(&actor, &mut state, None, true);
    let demo_source = demo["senderId"].as_str().unwrap().to_owned();
    assert_ne!(saved_source, demo_source);
    wait_for_piano_note(&peer, &mut peer_state, Some(&demo_source), true);
    assert_eq!(state.items[&item]["params"]["songId"], saved_song);
    actor
        .send(json!({"type":"item_piano_recording","sessionId":session_id,"itemId":item,"action":"stop_demo"}))
        .unwrap();
    wait_for_piano_note(&actor, &mut state, Some(&demo_source), false);
    wait_for_piano_note(&peer, &mut peer_state, Some(&demo_source), false);
    // A confirmed walking step no longer prevents releasing this actor's old note.
    actor
        .send(json!({"type":"item_piano_note","sessionId":session_id,"itemId":item,"keyId":"KeyA","midi":60,"on":true}))
        .unwrap();
    wait_for_piano_note(
        &peer,
        &mut peer_state,
        Some(&state.player.as_ref().unwrap().id),
        true,
    );
    actor.move_by(1, 0, 0, &state).unwrap();
    wait_for(&actor, &mut state, "update_position");
    actor
        .send(json!({"type":"item_piano_note","sessionId":session_id,"itemId":item,"keyId":"KeyA","midi":60,"on":false}))
        .unwrap();
    wait_for_piano_note(
        &peer,
        &mut peer_state,
        Some(&state.player.as_ref().unwrap().id),
        false,
    );
    actor.disconnect();
    peer.disconnect();
}

fn wait_for_piano_note(
    session: &Session,
    state: &mut SessionState,
    sender: Option<&str>,
    on: bool,
) -> Value {
    loop {
        let note = wait_for(session, state, "item_piano_note");
        if note["on"] == on && sender.is_none_or(|sender| note["senderId"] == sender) {
            return note;
        }
    }
}
