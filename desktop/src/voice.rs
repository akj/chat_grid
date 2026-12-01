//! One LiveKit room per signed-in grid connection. Microphone capture is opt-in.
mod microphone;
mod playback;
#[cfg(test)]
mod tests;

use chatgrid::world_audio::{AudioLayer, SharedAudioScene};
use livekit::prelude::*;
use microphone::Microphone;
use rodio::mixer::Mixer;
use std::{
    collections::HashMap,
    sync::{Arc, Weak, mpsc},
    time::{Duration, Instant},
};
use tokio::{sync::watch, task::JoinSet};
use url::Url;

pub struct Voice {
    microphone: Arc<watch::Sender<bool>>,
    events: mpsc::Receiver<String>,
}

struct Devices {
    mixer: Mixer,
    scene: SharedAudioScene,
    input: crate::input_audio::InputAudio,
}

impl Voice {
    pub fn connect(
        url: &str,
        token: &str,
        mixer: Mixer,
        scene: SharedAudioScene,
        input: crate::input_audio::InputAudio,
    ) -> Result<Self, String> {
        let endpoint = Url::parse(url).map_err(|_| "Invalid voice server URL.")?;
        let local = matches!(
            endpoint.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        );
        if !(endpoint.scheme() == "wss" || (endpoint.scheme() == "ws" && local)) {
            return Err("A secure voice connection is required.".into());
        }
        let (microphone, controls) = watch::channel(false);
        let microphone = Arc::new(microphone);
        let handle = Arc::downgrade(&microphone);
        let (events_tx, events) = mpsc::channel();
        let token = token.to_owned();
        std::thread::Builder::new()
            .name("chatgrid-voice".into())
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build();
                match runtime {
                    Ok(rt) => rt.block_on(run(
                        endpoint,
                        token,
                        Devices {
                            mixer,
                            scene,
                            input,
                        },
                        controls,
                        handle,
                        events_tx,
                    )),
                    Err(_) => {
                        let _ = events_tx.send("Voice could not start.".into());
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { microphone, events })
    }

    pub fn toggle_microphone(&self) {
        self.microphone.send_modify(|enabled| *enabled = !*enabled);
    }

    pub fn mute(&self) {
        self.microphone.send_replace(false);
    }

    pub fn disconnected(&self) -> bool {
        self.microphone.is_closed()
    }

    pub fn messages(&self) -> impl Iterator<Item = String> + '_ {
        self.events.try_iter()
    }
}

async fn run(
    endpoint: Url,
    token: String,
    devices: Devices,
    mut controls: watch::Receiver<bool>,
    handle: Weak<watch::Sender<bool>>,
    events_tx: mpsc::Sender<String>,
) {
    let Devices {
        mixer,
        scene,
        input,
    } = devices;
    let mut options = RoomOptions::default();
    options.auto_subscribe = false;
    let connect = Room::connect(endpoint.as_str(), &token, options);
    tokio::pin!(connect);
    let (room, mut events) = loop {
        tokio::select! {
            result = &mut connect => match result {
                Ok(connected) => break connected,
                Err(_) => { let _ = events_tx.send("Could not connect to voice.".into()); return; }
            },
            change = controls.changed() => if change.is_err() { return; }
        }
    };
    #[cfg(test)]
    let _ = events_tx.send("Test room joined.".into());
    let mut mic: Option<Microphone> = None;
    let mut next_check = tokio::time::interval(Duration::from_millis(50));
    let mut leaving = HashMap::new();
    let mut tracks = JoinSet::new();
    let mut handles = HashMap::new();
    let mut mic_enabled = false;
    let mut last_recovery = None;
    loop {
        tokio::select! {
            change = controls.changed() => if change.is_err() { break; },
            _ = next_check.tick() => {
                refresh_subscriptions(&room, &scene, &mut leaving);
            },
            Some(_) = tracks.join_next(), if !tracks.is_empty() => {},
            event = events.recv() => match event {
                Some(RoomEvent::TrackSubscribed { track: RemoteTrack::Audio(track), participant, publication, .. }) => {
                    let task = tracks.spawn(playback::receive(track, participant.identity().to_string(), mixer.clone(), scene.clone()));
                    if let Some(old) = handles.insert(publication.sid(), task) { old.abort(); }
                }
                Some(RoomEvent::TrackUnsubscribed { publication, .. }) => {
                    if let Some(handle) = handles.remove(&publication.sid()) { handle.abort(); }
                }
                Some(RoomEvent::ParticipantDisconnected(peer)) => { leaving.remove(&peer.identity().to_string()); }
                Some(RoomEvent::Disconnected { .. }) | None => break,
                _ => {}
            }
        }
        if let Some(lost) = mic.take_if(|input| input.device_lost()) {
            let _ = events_tx.send("Microphone device interrupted.".into());
            let sid = lost.sid.clone();
            drop(lost);
            let _ = room.local_participant().unpublish_track(&sid).await;
            mic_enabled = false;
            // A replacement which fails immediately must not cause a publish loop.
            if *controls.borrow() {
                if last_recovery
                    .is_some_and(|last: Instant| last.elapsed() < Duration::from_secs(2))
                {
                    if let Some(control) = handle.upgrade() {
                        control.send_replace(false);
                    }
                    let _ = events_tx
                        .send("Replacement microphone interrupted. Microphone muted.".into());
                }
                last_recovery = Some(Instant::now());
            }
        }
        let wanted = *controls.borrow();
        if wanted != mic_enabled {
            mic_enabled = wanted;
            if wanted {
                match Microphone::start(&room, input.clone(), events_tx.clone(), controls.clone())
                    .await
                {
                    Ok(input) => {
                        mic = Some(input);
                        let _ = events_tx.send("Microphone unmuted.".into());
                    }
                    Err(e) => {
                        if let Some(control) = handle.upgrade() {
                            control.send_replace(false);
                        }
                        let _ = events_tx.send(format!("Microphone is muted. {e}"));
                    }
                }
            } else if let Some(input) = mic.take() {
                let sid = input.sid.clone();
                drop(input);
                let _ = room.local_participant().unpublish_track(&sid).await;
                let _ = events_tx.send("Microphone muted.".into());
            }
        }
    }
    drop(mic);
    tracks.abort_all();
    let _ = room.close().await;
}

fn refresh_subscriptions(
    room: &Room,
    scene: &SharedAudioScene,
    leaving: &mut HashMap<String, Instant>,
) {
    for peer in room.remote_participants().into_values() {
        let id = peer.identity().to_string();
        let audible = scene.read().ok().is_some_and(|s| {
            s.mix_user(&id, s.hearing_radius(), 1.0, AudioLayer::Voice)
                .gain
                > 0.0
        });
        if audible {
            leaving.remove(&id);
        }
        for publication in peer
            .track_publications()
            .into_values()
            .filter(|p| p.kind() == TrackKind::Audio)
        {
            if audible && !publication.is_desired() {
                publication.set_subscribed(true);
            }
            if !audible
                && publication.is_desired()
                && leaving
                    .entry(id.clone())
                    .or_insert_with(Instant::now)
                    .elapsed()
                    >= Duration::from_millis(200)
            {
                publication.set_subscribed(false);
            }
        }
    }
}
