//! Reconnect only to the grid that issued the in-memory session token.
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Default)]
pub(super) struct Reconnect {
    pub url: String,
    pub token: String,
    pub attempts: u8,
    next: Option<Instant>,
    login_requested: bool,
}

impl Reconnect {
    pub fn remember(&mut self, url: &str, token: &str) {
        self.url = url.to_owned();
        self.token = token.to_owned();
    }

    pub fn joined(&mut self) {
        self.attempts = 0;
        self.next = None;
        self.login_requested = false;
    }

    pub fn auth_result(
        &mut self,
        ok: bool,
        grid_url: Option<&str>,
        token: Option<&str>,
        clear_resume_hint: bool,
    ) -> bool {
        if ok {
            if let (Some(url), Some(token)) = (grid_url, token) {
                self.remember(url, token);
                return false;
            }
        } else if !clear_resume_hint {
            return false;
        }
        *self = Self::default();
        true
    }

    /// A replacement may open a new visitor connection, but never resume its old identity.
    pub fn replaced(&mut self) {
        *self = Self {
            login_requested: true,
            ..Self::default()
        };
    }

    pub fn needs_login(&self) -> bool {
        self.login_requested
    }

    /// Keep the accessible login request until policy is available and no modal is open.
    pub fn take_login_request(&mut self, auth_ready: bool, modal_open: bool) -> bool {
        if !self.login_requested || !auth_ready || modal_open {
            return false;
        }
        self.login_requested = false;
        true
    }

    pub fn schedule(&mut self, now: Instant) -> bool {
        if self.token.is_empty() || self.attempts >= 8 {
            return false;
        }
        let seconds = (5u64 << self.attempts).min(30);
        let jitter = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .subsec_nanos()
            % 401;
        self.next = Some(now + Duration::from_millis(seconds * (800 + u64::from(jitter))));
        self.attempts += 1;
        true
    }

    pub fn due(&mut self, now: Instant) -> bool {
        if self.next.is_some_and(|deadline| now >= deadline) {
            self.next = None;
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_forgets_old_identity_and_cancels_every_scheduled_retry() {
        let mut state = Reconnect::default();
        let now = Instant::now();
        state.remember("https://example.invalid/grid/", "old-token");
        assert!(state.schedule(now));
        state.replaced();
        assert!(state.token.is_empty());
        assert!(state.url.is_empty());
        assert_eq!(state.attempts, 0);
        assert!(!state.due(now + Duration::from_secs(300)));
        assert!(!state.schedule(now));
        assert!(state.needs_login());
        assert!(!state.take_login_request(false, false));
        assert!(!state.take_login_request(true, true));
        assert!(state.take_login_request(true, false));
        assert!(!state.take_login_request(true, false));
    }

    #[test]
    fn retries_only_authenticated_grids_and_stops_after_eight_attempts() {
        let mut state = Reconnect::default();
        let now = Instant::now();
        assert!(!state.schedule(now));
        state.remember("https://example.invalid/grid/", "test");
        for n in 0..8 {
            assert!(state.schedule(now));
            let base = (5 << n).min(30);
            assert!(!state.due(now + Duration::from_millis(base * 800 - 1)));
            assert!(state.due(now + Duration::from_millis(base * 1200)));
            assert!(!state.due(now + Duration::from_secs(60)));
        }
        assert!(!state.schedule(now));
        state.joined();
        assert!(state.schedule(now));
    }

    #[test]
    fn transient_auth_failure_keeps_resume_credentials_but_invalid_and_logout_clear_them() {
        let mut state = Reconnect::default();
        state.remember("https://example.invalid/grid/", "token");
        assert!(state.schedule(Instant::now()));
        let attempts = state.attempts;
        assert!(!state.auth_result(false, None, None, false));
        assert_eq!(state.token, "token");
        assert_eq!(state.attempts, attempts);

        assert!(state.auth_result(false, None, None, true));
        assert!(state.token.is_empty());
        assert_eq!(state.attempts, 0);

        state.remember("https://example.invalid/grid/", "replacement");
        assert!(state.auth_result(true, None, None, false));
        assert!(state.token.is_empty());
    }
}
