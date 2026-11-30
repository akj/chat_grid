use super::*;
use crate::session::{HttpContext, Player};
use crate::world_audio::{AudioLayer, AudioSettings};
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::Mutex,
};

// Concurrency is real, but worker-budget tests must not consume each other's slots.
static TEST: Mutex<()> = Mutex::new(());
struct Grid {
    base: String,
    paths: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}
impl Grid {
    fn new(bytes: &'static [u8], delay: Duration) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}/grid/", listener.local_addr().unwrap());
        let paths = Arc::new(Mutex::new(Vec::new()));
        let received = paths.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let worker = std::thread::spawn(move || {
            while !stopped.load(Ordering::Acquire) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                };
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    if stream.read(&mut byte).unwrap_or(0) != 1 {
                        break;
                    }
                    header.push(byte[0]);
                }
                let header = String::from_utf8(header).unwrap();
                let path = header.split_whitespace().nth(1).unwrap_or("").to_owned();
                received.lock().unwrap().push(path.clone());
                let response = if path.ends_with("auth/session/set") {
                    b"HTTP/1.1 200 OK\r\nSet-Cookie: grid_session=secret-session; Path=/grid/; HttpOnly\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
                } else {
                    std::thread::sleep(delay);
                    let mut response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        bytes.len()
                    )
                    .into_bytes();
                    response.extend_from_slice(bytes);
                    response
                };
                let _ = stream.write_all(&response);
            }
        });
        Self {
            base,
            paths,
            stop,
            worker: Some(worker),
        }
    }
    fn context(&self) -> HttpContext {
        let context = HttpContext::new(&self.base).unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"secret-session"}));
        context
    }
    fn files(&self) -> usize {
        self.paths
            .lock()
            .unwrap()
            .iter()
            .filter(|path| !path.ends_with("auth/session/set"))
            .count()
    }
}
impl Drop for Grid {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.worker.take().unwrap().join().unwrap();
    }
}
fn state() -> SessionState {
    let mut state = SessionState {
        player: Some(Player {
            id: "self".into(),
            acoustic_zone_id: "floor:0".into(),
            ..Player::default()
        }),
        ..SessionState::default()
    };
    state.items.insert(
        "sign".into(),
        json!({"id":"sign","type":"widget","x":0,"y":0,"z":0,"params":{}}),
    );
    state
}
fn cue() -> WorldSoundCue {
    WorldSoundCue {
        item_id: Some("sign".into()),
        sound: "/sounds/custom/use.ogg".into(),
        source: Some(AudioPosition {
            x: 0.0,
            y: 0.0,
            z: 0.0,
            acoustic_zone_id: "floor:0".into(),
        }),
        preserve_stereo_at_source: true,
        gain: 1.0,
        range: 20.0,
        layer: AudioLayer::World,
    }
}
fn wait_clip(events: &mut Events, cache: &mut AssetCache, name: &str) -> Clip {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(clip) = events.prepare(name, cache, true).unwrap() {
            return clip;
        }
        assert!(Instant::now() < deadline, "custom cue did not prepare");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn all_nine_custom_footsteps_prepare_without_another_world_packet() {
    let _lock = TEST.lock().unwrap();
    let grid = Grid::new(asset("whiteboard.ogg").unwrap(), Duration::ZERO);
    let mut cache = AssetCache::default();
    cache.set_context(Some(grid.context()));
    let urls: Vec<_> = (1..=9)
        .map(|i| format!("/sounds/steps/new-grid/step-{i}.ogg"))
        .collect();
    let mut state = state();
    state.platforms.insert("new".into(), json!({"id":"new","startX":0,"endX":10,"startY":0,"endY":10,"z":0,"footstepSet":"new-grid"}));
    state.welcome = Some(json!({"worldConfig":{"footstepSets":[{"id":"new-grid","urls":urls}]}}));
    let mut events = Events::default();
    events.update_warm(&state, &cache);
    let deadline = Instant::now() + Duration::from_secs(3);
    while events.clips.len() < 9 {
        events.pump(&mut cache);
        assert!(
            Instant::now() < deadline,
            "remaining warmup: {}",
            events.queue.len()
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(grid.files(), 9);
    assert!(events.queue.is_empty());
    assert!(
        events.clips.values().all(|cached| cached
            .clip
            .0
            .clone()
            .any(|sample| sample.abs() > 0.001))
    );
}

#[test]
fn cold_use_plays_promptly_cache_hit_is_immediate_and_scope_switch_reloads() {
    let _lock = TEST.lock().unwrap();
    let first = Grid::new(asset("whiteboard.ogg").unwrap(), Duration::from_millis(40));
    let second = Grid::new(asset("chat.ogg").unwrap(), Duration::ZERO);
    let mut cache = AssetCache::default();
    cache.set_context(Some(first.context()));
    let mut events = Events::default();
    let mut scene = AudioScene::default();
    scene.update(&state(), AudioSettings::default());
    let cue = cue();
    let started = Instant::now();
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_none()
    );
    events.defer(&cue, &scene);
    let mut played = vec![];
    while played.is_empty() && started.elapsed() < Duration::from_secs(1) {
        std::thread::sleep(Duration::from_millis(20));
        played = events.ready_events(&scene, &mut cache);
    }
    let cold = started.elapsed();
    assert_eq!(played.len(), 1);
    assert!(cold >= Duration::from_millis(40));
    let old_len = events.cached(&cue.sound).unwrap().0.len();
    let hit = Instant::now();
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_some()
    );
    eprintln!(
        "native delayed HTTP first-use={cold:?}, cache-hit={:?}",
        hit.elapsed()
    );
    assert_eq!(first.files(), 1);
    assert!(events.ready_events(&scene, &mut cache).is_empty());
    cache.set_context(Some(second.context()));
    assert!(
        events
            .prepare(&cue.sound, &mut cache, true)
            .unwrap()
            .is_none()
    );
    assert!(events.clips.is_empty());
    assert_ne!(
        wait_clip(&mut events, &mut cache, &cue.sound).0.len(),
        old_len
    );
    assert_eq!(second.files(), 1);
    cache.set_context(None);
    events.pump(&mut cache);
    assert!(events.clips.is_empty());
    assert!(events.pending.is_empty());
}

#[test]
fn pending_use_drops_on_expiry_world_restore_removal_and_layer_mute() {
    let _lock = TEST.lock().unwrap();
    let mut events = Events::default();
    let mut cache = AssetCache::default();
    let mut state = state();
    let mut scene = AudioScene::default();
    scene.update(&state, AudioSettings::default());
    let cue = cue();
    // A normal position/property update does not change this logical item lifetime.
    let generation = scene.item_generation("sign").unwrap();
    state.items.get_mut("sign").unwrap()["title"] = json!("new title");
    scene.update(&state, AudioSettings::default());
    assert_eq!(scene.item_generation("sign"), Some(generation));
    for reason in 0..4 {
        scene.update(&state, AudioSettings::default());
        events.defer(&cue, &scene);
        assert_eq!(events.pending.len(), 1);
        match reason {
            0 => {
                events.pending.front_mut().unwrap().started -=
                    USE_MAX_AGE + Duration::from_millis(1)
            }
            1 => scene.reset_world(),
            2 => {
                let item = state.items.remove("sign").unwrap();
                scene.update(&state, AudioSettings::default());
                state.items.insert("sign".into(), item);
                scene.update(&state, AudioSettings::default());
            }
            _ => scene.update(
                &state,
                AudioSettings {
                    world_enabled: false,
                    ..AudioSettings::default()
                },
            ),
        }
        assert!(events.ready_events(&scene, &mut cache).is_empty());
        assert!(events.pending.is_empty());
    }
    let mut anonymous = cue;
    anonymous.item_id = None;
    events.defer(&anonymous, &scene);
    assert!(events.pending.is_empty());
}

#[test]
fn unbounded_recordings_cannot_expand_past_the_finite_event_budget() {
    let source = rodio::source::Zero::new(1.try_into().unwrap(), 48000.try_into().unwrap());
    assert!(decode_source(source, &AtomicBool::new(false)).is_err());
}
