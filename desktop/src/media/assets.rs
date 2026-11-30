//! Small per-login compressed asset cache; background downloads never stall input or audio.

use super::{MediaClient, MediaError};
use crate::session::HttpContext;
use std::{
    collections::BTreeMap,
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};

const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MAX_CACHE_ENTRIES: usize = 512;
const MAX_PENDING: usize = 4;
const MAX_FAILED: usize = 256;
struct Download {
    receiver: mpsc::Receiver<Result<Arc<[u8]>, MediaError>>,
    urgent: bool,
}

#[derive(Default)]
pub(crate) struct AssetCache {
    client: MediaClient,
    context: Option<HttpContext>,
    scope: Option<(u64, u64)>,
    pending: BTreeMap<String, Download>,
    ready: BTreeMap<String, (Arc<[u8]>, u64)>,
    failed: BTreeMap<String, Instant>,
    clock: u64,
}
impl AssetCache {
    pub fn set_context(&mut self, context: Option<HttpContext>) {
        let scope = context
            .as_ref()
            .and_then(HttpContext::snapshot)
            .map(|snapshot| snapshot.scope);
        let changed = scope != self.scope;
        if changed {
            self.client.clear_auth_cache();
            self.pending.clear();
            self.ready.clear();
            self.failed.clear();
        }
        self.context = context;
        self.scope = scope;
    }
    pub fn live_scope(&self) -> Option<(u64, u64)> {
        self.context
            .as_ref()
            .and_then(HttpContext::snapshot)
            .map(|snapshot| snapshot.scope)
    }
    pub fn poll(&mut self) {
        let scope = self
            .context
            .as_ref()
            .and_then(HttpContext::snapshot)
            .map(|snapshot| snapshot.scope);
        if scope != self.scope {
            let context = self.context.clone();
            self.set_context(context);
            return;
        }
        let complete: Vec<_> = self
            .pending
            .iter()
            .filter_map(|(name, receiver)| match receiver.receiver.try_recv() {
                Ok(result) => Some((name.clone(), result)),
                Err(mpsc::TryRecvError::Disconnected) => {
                    Some((name.clone(), Err(MediaError::Request)))
                }
                Err(mpsc::TryRecvError::Empty) => None,
            })
            .collect();
        for (name, result) in complete {
            self.pending.remove(&name);
            match result {
                Ok(bytes) => {
                    self.clock += 1;
                    self.ready.insert(name, (bytes, self.clock));
                }
                Err(error) => {
                    if self.failed.len() < MAX_FAILED {
                        let delay = if error == MediaError::Busy {
                            Duration::from_millis(50)
                        } else {
                            Duration::from_secs(5)
                        };
                        self.failed.insert(name, Instant::now() + delay);
                    }
                }
            }
        }
        while self
            .ready
            .values()
            .map(|(bytes, _)| bytes.len())
            .sum::<usize>()
            > MAX_CACHE_BYTES
            || self.ready.len() > MAX_CACHE_ENTRIES
        {
            let oldest = self
                .ready
                .iter()
                .min_by_key(|(_, (_, clock))| clock)
                .map(|(name, _)| name.clone());
            if let Some(name) = oldest {
                self.ready.remove(&name);
            } else {
                break;
            }
        }
    }
    pub fn get_or_request(&mut self, name: &str) -> Option<Arc<[u8]>> {
        self.get_with_priority(name, false)
    }

    // Reserve two event requests independently of the four loop/preload downloads.
    pub fn get_with_priority(&mut self, name: &str, urgent: bool) -> Option<Arc<[u8]>> {
        self.poll();
        if let Some((bytes, last)) = self.ready.get_mut(name) {
            self.clock += 1;
            *last = self.clock;
            return Some(bytes.clone());
        }
        if self
            .failed
            .get(name)
            .is_some_and(|retry| *retry <= Instant::now())
        {
            self.failed.remove(name);
        }
        let in_lane = self
            .pending
            .values()
            .filter(|job| job.urgent == urgent)
            .count();
        let capacity = if urgent { 2 } else { MAX_PENDING };
        if in_lane >= capacity || self.failed.contains_key(name) || self.pending.contains_key(name)
        {
            return None;
        }
        let context = self.context.as_ref()?.clone();
        context.snapshot()?;
        let client = self.client.clone();
        let reference = name.to_owned();
        let (sender, receiver) = mpsc::sync_channel(1);
        if std::thread::Builder::new()
            .name("grid-asset".into())
            .spawn(move || {
                let _ = sender.send(client.download(&context, &reference).map(Arc::from));
            })
            .is_ok()
        {
            self.pending
                .insert(name.to_owned(), Download { receiver, urgent });
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{authenticated_context, cookie_response, serve};
    use super::*;
    use serde_json::json;
    use std::time::{Duration, Instant};
    fn response(value: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{value}",
            value.len()
        )
    }
    fn wait(cache: &mut AssetCache) -> Arc<[u8]> {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(bytes) = cache.get_or_request("sounds/custom.ogg") {
                return bytes;
            }
            assert!(Instant::now() < deadline, "custom asset did not load");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    #[test]
    fn same_relative_asset_is_partitioned_by_server_and_live_login_scope() {
        let _network = crate::media::test_grid::NETWORK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (first, first_server) = serve(vec![cookie_response(), response("first-grid")]);
        let (second, second_server) = serve(vec![cookie_response(), response("second-grid")]);
        let first = authenticated_context(&first);
        let second = authenticated_context(&second);
        let mut cache = AssetCache::default();
        cache.set_context(Some(first.clone()));
        let first_scope = cache.live_scope().unwrap();
        assert_eq!(&*wait(&mut cache), b"first-grid");
        first_server.join().unwrap();
        first.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"replacement"}));
        assert_ne!(cache.live_scope(), Some(first_scope));
        cache.poll();
        assert!(cache.ready.is_empty());
        first.close();
        cache.set_context(Some(second));
        assert_eq!(&*wait(&mut cache), b"second-grid");
        second_server.join().unwrap();
        cache.set_context(None);
        assert!(cache.ready.is_empty());
        assert!(cache.get_or_request("sounds/custom.ogg").is_none());
    }
    #[test]
    fn empty_successful_downloads_cannot_grow_unbounded_metadata() {
        let mut cache = AssetCache::default();
        for index in 0..1024 {
            cache
                .ready
                .insert(format!("/sounds/empty-{index}.ogg"), (Arc::from([]), index));
        }
        cache.poll();
        assert_eq!(cache.ready.len(), MAX_CACHE_ENTRIES);
        assert!(cache.ready.contains_key("/sounds/empty-1023.ogg"));
    }

    #[test]
    fn urgent_event_has_reserved_capacity_when_normal_downloads_are_pending() {
        let _network = crate::media::test_grid::NETWORK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let grid = crate::media::test_grid::Grid::new(b"priority", Duration::ZERO);
        let mut cache = AssetCache::default();
        cache.set_context(Some(grid.context()));
        let mut held = Vec::new();
        for index in 0..MAX_PENDING {
            let (sender, receiver) = mpsc::channel();
            held.push(sender);
            cache.pending.insert(
                format!("normal-{index}"),
                Download {
                    receiver,
                    urgent: false,
                },
            );
        }
        assert!(cache.get_or_request("/sounds/normal-extra.ogg").is_none());
        let name = "/sounds/urgent.ogg";
        assert!(cache.get_with_priority(name, true).is_none());
        assert_eq!(cache.pending.len(), MAX_PENDING + 1);
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(bytes) = cache.get_with_priority(name, true) {
                assert_eq!(&*bytes, b"priority");
                break;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(grid.files(), 1);
    }
}
