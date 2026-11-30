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
                if packet["type"] == kind {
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
    session.send(json!({"type":"item_update","itemId":item_id,"params":{"emitSound":"chat.ogg","emitVolume":25}})).unwrap();
    let updated = wait_for(&session, &mut state, "item_action_result");
    assert_eq!(updated["ok"], true);
    let mut audio = chatgrid::world_audio::AudioScene::default();
    audio.update(&state, chatgrid::world_audio::AudioSettings::default());
    assert_eq!(audio.mix_emitter(&format!("item:{item_id}")).gain, 0.25);
    assert_eq!(
        state.items[item_id]["params"]["emitSound"],
        "sounds/chat.ogg"
    );
    session.chat("Hello from the native client").unwrap();
    let chat = wait_for(&session, &mut state, "chat_message");
    // The welcome/join notice can precede the chat broadcast.
    if chat["message"] != "Hello from the native client" {
        let chat = wait_for(&session, &mut state, "chat_message");
        assert_eq!(chat["message"], "Hello from the native client");
    }
    let before = state.player.as_ref().unwrap().clone();
    assert!(session.move_by(0, 0, 1, &state).is_err());
    session
        .send(json!({"type":"update_position","x":before.x,"y":before.y,"z":before.z+1}))
        .unwrap();
    wait_for(&session, &mut state, "update_position");
    assert_eq!(
        state.player.as_ref().unwrap().z,
        before.z,
        "Server must reject changing floors by sending coordinates"
    );
    session.send(json!({"type":"auth_logout"})).unwrap();
    assert_eq!(
        wait_for(&session, &mut state, "auth_result")["message"],
        "Logged out."
    );
    drop(session);
    let session = Session::connect(&url).unwrap();
    let mut state = SessionState::default();
    wait_for(&session, &mut state, "auth_required");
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
