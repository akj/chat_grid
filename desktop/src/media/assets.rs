//! Small per-login compressed asset cache; background downloads never stall input or audio.

use super::{MediaClient, MediaError};
use crate::session::HttpContext;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, mpsc},
};

const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MAX_PENDING: usize = 4;
const MAX_FAILED: usize = 256;
type Download = mpsc::Receiver<Result<Arc<[u8]>, MediaError>>;

#[derive(Default)]
pub(crate) struct AssetCache {
    client: MediaClient,
    context: Option<HttpContext>,
    scope: Option<(u64, u64)>,
    pending: BTreeMap<String, Download>,
    ready: BTreeMap<String, (Arc<[u8]>, u64)>,
    failed: BTreeSet<String>,
    clock: u64,
}
impl AssetCache {
    pub fn set_context(&mut self, context: Option<HttpContext>) -> bool {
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
        changed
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
            .filter_map(|(name, receiver)| match receiver.try_recv() {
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
                Err(_) => {
                    if self.failed.len() < MAX_FAILED {
                        self.failed.insert(name);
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
        self.poll();
        if let Some((bytes, last)) = self.ready.get_mut(name) {
            self.clock += 1;
            *last = self.clock;
            return Some(bytes.clone());
        }
        if self.pending.len() >= MAX_PENDING
            || self.failed.contains(name)
            || self.pending.contains_key(name)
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
            self.pending.insert(name.to_owned(), receiver);
        }
        None
    }
}
