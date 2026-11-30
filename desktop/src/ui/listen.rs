//! Personal voice preferences never affect the speaker or other listeners.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct Listen {
    gains: BTreeMap<String, f32>,
    // grid URL -> listener account -> muted speaker accounts
    mutes: BTreeMap<String, BTreeMap<String, BTreeSet<String>>>,
    #[serde(skip)]
    sessions: BTreeSet<String>,
}

impl Listen {
    pub fn clear_sessions(&mut self) {
        self.sessions.clear();
    }

    pub fn gain(&self, user: &Value) -> f32 {
        let name = super::browser::text(user, "nickname").trim().to_lowercase();
        self.gains
            .get(&name)
            .copied()
            .unwrap_or(1.0)
            .clamp(0.5, 4.0)
    }

    pub fn adjust(&mut self, user: &Value, delta: i32) -> f32 {
        let value = ((self.gain(user) * 20.0).round() + delta as f32).clamp(10.0, 80.0) / 20.0;
        self.gains.insert(
            super::browser::text(user, "nickname").trim().to_lowercase(),
            value,
        );
        value
    }

    pub fn muted(&self, grid: &str, listener: &str, user: &Value) -> bool {
        self.sessions.contains(super::browser::text(user, "id"))
            || self
                .mutes
                .get(grid)
                .and_then(|accounts| accounts.get(listener))
                .is_some_and(|set| set.contains(super::browser::text(user, "userId")))
    }

    pub fn toggle(&mut self, grid: &str, listener: &str, user: &Value) -> bool {
        let target = super::browser::text(user, "userId");
        let id = super::browser::text(user, "id");
        let muted = !self.muted(grid, listener, user);
        let (set, key) = if grid.is_empty() || listener.is_empty() || target.is_empty() {
            (&mut self.sessions, id)
        } else {
            self.sessions.remove(id);
            (
                self.mutes
                    .entry(grid.into())
                    .or_default()
                    .entry(listener.into())
                    .or_default(),
                target,
            )
        };
        if muted {
            set.insert(key.into());
        } else {
            set.remove(key);
        }
        muted
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn mutes_follow_accounts_only_on_the_original_grid_and_gain_survives_unmute() {
        let first = json!({"id":"one","userId":"42","nickname":"Alice"});
        let next = json!({"id":"two","userId":"42","nickname":"ALICE"});
        let mut p = Listen::default();
        assert_eq!(p.adjust(&first, 1), 1.05);
        assert!(p.toggle("grid", "listener", &first));
        let mut p: Listen = serde_json::from_value(serde_json::to_value(p).unwrap()).unwrap();
        assert!(p.muted("grid", "listener", &next));
        assert!(!p.muted("other", "listener", &next));
        assert!(!p.muted("grid", "different", &next));
        assert!(!p.toggle("grid", "listener", &next));
        assert_eq!(p.gain(&next), 1.05);
        let guest = json!({"id":"guest"});
        assert!(p.toggle("grid", "listener", &guest));
        p.clear_sessions();
        assert!(!p.muted("grid", "listener", &guest));
    }
}
