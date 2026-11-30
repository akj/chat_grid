//! One authenticated live decoder per URL with independent positional station outputs.
use crate::{
    audio_render::StandardSource,
    media::{MediaClient, MediaStream},
    pcm::{PcmBroadcast, PcmSubscriber},
    session::HttpContext,
    world_audio::{PlaybackSpec, SharedAudioScene},
};
use rodio::{Player, Source, mixer::Mixer};
use std::{
    collections::{BTreeMap, BTreeSet},
    num::{NonZeroU16, NonZeroU32},
    time::{Duration, Instant},
};

struct Output {
    effect: super::effect_stream::Control,
    spec: PlaybackSpec,
    player: Player,
}
struct Feed {
    request: Option<MediaStream>,
    pcm: Option<PcmBroadcast>,
    retry: Instant,
}
pub(super) struct RadioPlayback {
    mixer: Mixer,
    scene: SharedAudioScene,
    client: MediaClient,
    context: Option<HttpContext>,
    scope: Option<(u64, u64)>,
    feeds: BTreeMap<String, Feed>,
    outputs: BTreeMap<String, Output>,
}
impl RadioPlayback {
    pub fn new(mixer: Mixer, scene: SharedAudioScene) -> Self {
        Self {
            mixer,
            scene,
            client: MediaClient::default(),
            context: None,
            scope: None,
            feeds: BTreeMap::new(),
            outputs: BTreeMap::new(),
        }
    }
    pub fn set_context(&mut self, context: Option<HttpContext>) {
        let scope = context
            .as_ref()
            .and_then(HttpContext::snapshot)
            .map(|snapshot| snapshot.scope);
        if scope != self.scope {
            self.client.clear_auth_cache();
            self.reset();
        }
        self.context = context;
        self.scope = scope;
    }
    pub fn reset(&mut self) {
        for output in self.outputs.values() {
            output.player.stop();
        }
        self.outputs.clear();
        self.feeds.clear();
    }
    pub fn sync(&mut self) {
        let context = self.context.clone();
        self.set_context(context);
        if self.scope.is_none() {
            self.reset();
            return;
        }
        let now = Instant::now();
        let active = self.outputs.keys().cloned().collect();
        let ordered: Vec<_> = self
            .scene
            .read()
            .map(|scene| scene.playback_specs(&active))
            .unwrap_or_default()
            .into_iter()
            .filter(|spec| spec.stream)
            .collect();
        let present_urls: BTreeSet<_> = ordered.iter().map(|spec| spec.sound.clone()).collect();
        let mut urls = BTreeSet::new();
        let mut url_order = Vec::new();
        for spec in &ordered {
            if self.feeds.get(&spec.sound).is_some_and(|feed| {
                feed.request.is_none() && feed.pcm.is_none() && feed.retry > now
            }) {
                continue;
            }
            if urls.contains(&spec.sound) {
                continue;
            }
            if urls.len() >= crate::media::MAX_STREAMS {
                break;
            }
            urls.insert(spec.sound.clone());
            url_order.push(spec.sound.clone());
        }
        let desired: BTreeMap<_, _> = ordered
            .into_iter()
            .filter(|spec| urls.contains(&spec.sound))
            .take(64)
            .map(|spec| (spec.id.clone(), spec))
            .collect();
        self.outputs.retain(|id, output| {
            if let Some(next) = desired.get(id)
                && next.sound == output.spec.sound
                && next.channel == output.spec.channel
                && !output.player.empty()
            {
                output.effect.set(next.effect);
                output.spec.effect = next.effect;
                true
            } else {
                output.player.stop();
                false
            }
        });
        self.feeds.retain(|url, feed| {
            urls.contains(url)
                || (present_urls.contains(url)
                    && feed.request.is_none()
                    && feed.pcm.is_none()
                    && feed.retry > now)
        });
        for url in url_order {
            let feed = self.feeds.entry(url.clone()).or_insert(Feed {
                request: None,
                pcm: None,
                retry: now,
            });
            if feed.pcm.as_ref().is_some_and(PcmBroadcast::ended) {
                feed.pcm = None;
                feed.request = None;
                feed.retry = now + Duration::from_secs(5);
                self.outputs.retain(|_, output| {
                    if output.spec.sound == url {
                        output.player.stop();
                        false
                    } else {
                        true
                    }
                });
            }
            if feed.request.is_none() && feed.pcm.is_none() && now >= feed.retry {
                match self.client.stream(self.context.as_ref().unwrap(), &url) {
                    Ok(request) => feed.request = Some(request),
                    Err(_) => feed.retry = now + Duration::from_secs(5),
                }
            }
            if feed.pcm.is_none()
                && let Some(result) = feed.request.as_ref().and_then(MediaStream::poll)
            {
                match result {
                    Ok(source) => feed.pcm = Some(PcmBroadcast::new(source)),
                    Err(_) => {
                        feed.request = None;
                        feed.retry = now + Duration::from_secs(5);
                    }
                }
            }
        }
        for (id, spec) in desired {
            if self.outputs.contains_key(&id) {
                continue;
            }
            let Some(pcm) = self
                .feeds
                .get(&spec.sound)
                .and_then(|feed| feed.pcm.as_ref())
            else {
                continue;
            };
            let player = Player::connect_new(&self.mixer);
            let source = Channels {
                source: pcm.subscribe(),
                mode: spec.channel.clone(),
                right: None,
            };
            let (source, effect) = super::effect_stream::Stream::new(source, spec.effect);
            player.append(StandardSource::for_emitter(
                source,
                self.scene.clone(),
                id.clone(),
                spec.layer,
            ));
            self.outputs.insert(
                id,
                Output {
                    spec,
                    player,
                    effect,
                },
            );
        }
    }
}
struct Channels {
    source: PcmSubscriber,
    mode: String,
    right: Option<f32>,
}
impl Iterator for Channels {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if let Some(right) = self.right.take() {
            return Some(right);
        }
        let mut left = self.source.next()?;
        let mut right = if self.source.channels().get() == 1 {
            left
        } else {
            self.source.next()?
        };
        match self.mode.as_str() {
            "mono" => {
                left = (left + right) / 2.0;
                right = left;
            }
            "left" => right = left,
            "right" => left = right,
            _ => {}
        }
        self.right = Some(right);
        Some(left)
    }
}
impl Source for Channels {
    fn channels(&self) -> NonZeroU16 {
        NonZeroU16::new(2).unwrap()
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.source.sample_rate()
    }
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pcm::PcmSource;
    #[test]
    fn radio_channels_keep_stereo_or_select_and_fold_the_expected_side() {
        for (mode, expected) in [
            ("stereo", [0.25, 0.75]),
            ("mono", [0.5, 0.5]),
            ("left", [0.25, 0.25]),
            ("right", [0.75, 0.75]),
        ] {
            let (sender, source) = PcmSource::bounded(
                NonZeroU16::new(2).unwrap(),
                NonZeroU32::new(48000).unwrap(),
                1,
            );
            sender.send(vec![0.25, 0.75]).unwrap();
            drop(sender);
            let broadcast = PcmBroadcast::new(source);
            let routed = Channels {
                source: broadcast.subscribe(),
                mode: mode.into(),
                right: None,
            };
            assert_eq!(routed.collect::<Vec<_>>(), expected);
        }
    }
    #[test]
    fn stations_share_a_feed_and_media_mute_disposes_both_outputs() {
        use crate::{
            session::SessionState,
            world_audio::{AudioScene, AudioSettings},
        };
        use serde_json::json;
        use std::sync::{Arc, RwLock};
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"},"items":[
            {"id":"a","type":"radio_station","x":0,"y":0,"z":0,"params":{"streamUrl":"https://example.test/live"}},
            {"id":"b","type":"radio_station","x":0,"y":0,"z":0,"params":{"streamUrl":"https://example.test/live"}}
        ]})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        let (mixer, mut output) =
            rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
        let mut runtime = RadioPlayback::new(mixer, scene.clone());
        let context = HttpContext::new("https://example.test/grid/").unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"session"}));
        runtime.set_context(Some(context));
        let (sender, source) = PcmSource::bounded(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            1,
        );
        sender.send(vec![0.5; 16000]).unwrap();
        drop(sender);
        runtime.feeds.insert(
            "https://example.test/live".into(),
            Feed {
                request: None,
                pcm: Some(PcmBroadcast::new(source)),
                retry: Instant::now(),
            },
        );
        runtime.sync();
        assert_eq!(runtime.feeds.len(), 1);
        assert_eq!(runtime.outputs.len(), 2);
        assert!(output.by_ref().take(4096).any(|sample| sample.abs() > 0.01));
        scene.write().unwrap().update(
            &state,
            AudioSettings {
                item_enabled: false,
                ..Default::default()
            },
        );
        runtime.sync();
        assert_eq!(runtime.outputs.len(), 2);
        scene.write().unwrap().update(
            &state,
            AudioSettings {
                media_enabled: false,
                ..Default::default()
            },
        );
        runtime.sync();
        assert!(runtime.outputs.is_empty() && runtime.feeds.is_empty());
    }
    #[test]
    fn an_audible_station_replaces_preload_and_out_of_range_feeds_are_dropped() {
        use crate::{
            session::SessionState,
            world_audio::{AudioScene, AudioSettings},
        };
        use serde_json::json;
        use std::sync::{Arc, RwLock};
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        let (mixer, _output) =
            rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
        let mut runtime = RadioPlayback::new(mixer, scene.clone());
        let context = HttpContext::new("https://example.test/grid/").unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"session"}));
        runtime.set_context(Some(context));
        for index in 0..=8 {
            let id = if index == 8 {
                "zz-audible".to_owned()
            } else {
                format!("preload-{index}")
            };
            let url = format!("https://example.test/{id}");
            if index < 8 {
                state.items.insert(id.clone(),json!({"id":id,"type":"radio_station","x":14,"y":0,"z":0,"params":{"streamUrl":url,"emitRange":10}}));
            }
            let (sender, source) = PcmSource::bounded(
                NonZeroU16::new(2).unwrap(),
                NonZeroU32::new(48000).unwrap(),
                1,
            );
            sender.send(vec![0.1; 4096]).unwrap();
            drop(sender);
            runtime.feeds.insert(
                url,
                Feed {
                    request: None,
                    pcm: Some(PcmBroadcast::new(source)),
                    retry: Instant::now(),
                },
            );
        }
        // Keep the future near feed aside until it becomes an actual desired source.
        let near = runtime
            .feeds
            .remove("https://example.test/zz-audible")
            .unwrap();
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        runtime.sync();
        assert_eq!(runtime.feeds.len(), 8);
        runtime
            .feeds
            .insert("https://example.test/zz-audible".into(), near);
        state.items.insert("zz-audible".into(),json!({"id":"zz-audible","type":"radio_station","x":0,"y":0,"z":0,"params":{"streamUrl":"https://example.test/zz-audible","emitRange":10}}));
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        runtime.sync();
        assert_eq!(runtime.feeds.len(), 8);
        assert!(runtime.outputs.contains_key("item:zz-audible"));
        assert!(!runtime.feeds.contains_key("https://example.test/preload-7"));
        for item in state.items.values_mut() {
            item["x"] = json!(100);
        }
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        runtime.sync();
        assert!(runtime.outputs.is_empty() && runtime.feeds.is_empty());
    }
    #[test]
    fn failed_starts_in_backoff_do_not_starve_an_available_station() {
        use crate::{
            session::SessionState,
            world_audio::{AudioScene, AudioSettings},
        };
        use serde_json::json;
        use std::sync::{Arc, RwLock};
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"self","x":0,"y":0,"z":0,"facingDeg":0,"acousticZoneId":"floor:0"}})).unwrap();
        let scene = Arc::new(RwLock::new(AudioScene::default()));
        let (mixer, _output) =
            rodio::mixer::mixer(NonZeroU16::new(2).unwrap(), NonZeroU32::new(48000).unwrap());
        let mut runtime = RadioPlayback::new(mixer, scene.clone());
        let context = HttpContext::new("https://example.test/grid/").unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"session"}));
        runtime.set_context(Some(context));
        for index in 0..crate::media::MAX_STREAMS {
            let id = format!("bad-{index}");
            let url = format!("https://example.test/{id}");
            state.items.insert(id.clone(),json!({"id":id,"type":"radio_station","x":0,"y":0,"z":0,"params":{"streamUrl":url}}));
            runtime.feeds.insert(
                url,
                Feed {
                    request: None,
                    pcm: None,
                    retry: Instant::now() + Duration::from_secs(60),
                },
            );
        }
        state.items.insert("good".into(),json!({"id":"good","type":"radio_station","x":1,"y":0,"z":0,"params":{"streamUrl":"https://example.test/good"}}));
        let (sender, source) = PcmSource::bounded(
            NonZeroU16::new(2).unwrap(),
            NonZeroU32::new(48000).unwrap(),
            1,
        );
        sender.send(vec![0.1; 4096]).unwrap();
        drop(sender);
        runtime.feeds.insert(
            "https://example.test/good".into(),
            Feed {
                request: None,
                pcm: Some(PcmBroadcast::new(source)),
                retry: Instant::now(),
            },
        );
        scene
            .write()
            .unwrap()
            .update(&state, AudioSettings::default());
        runtime.sync();
        assert_eq!(runtime.outputs.len(), 1);
        assert!(runtime.outputs.contains_key("item:good"));
        assert!(
            runtime
                .feeds
                .iter()
                .filter(|(url, _)| url.contains("bad-"))
                .all(|(_, feed)| feed.request.is_none() && feed.pcm.is_none())
        );
    }
}
