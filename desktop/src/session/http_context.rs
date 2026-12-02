//! In-memory HTTP authentication bound to one signaling connection and grid URL.

use super::normalize_server_url;
use serde_json::Value;
use std::fmt;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};
use url::Url;

static NEXT_SCOPE: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct State {
    token: Option<String>,
    revision: u64,
    closed: bool,
}

/// Clones share revocation and never serialize session credentials.
#[derive(Clone)]
pub struct HttpContext {
    base: Url,
    id: u64,
    state: Arc<Mutex<State>>,
}

pub(crate) struct Snapshot {
    pub context: HttpContext,
    pub base: Url,
    pub scope: (u64, u64),
    pub token: String,
}

impl fmt::Debug for HttpContext {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("HttpContext")
            .field("grid", &self.base.as_str())
            .field("authenticated", &self.snapshot().is_some())
            .finish()
    }
}

impl HttpContext {
    pub(crate) fn new(grid: &str) -> Result<Self, String> {
        let base = Url::parse(&normalize_server_url(grid)?).map_err(|_| "Invalid grid URL.")?;
        let path = base.path().to_ascii_lowercase();
        if path.contains("%2f") || path.contains("%5c") {
            return Err("Use a grid URL without encoded path separators.".into());
        }
        Ok(Self {
            base,
            id: NEXT_SCOPE.fetch_add(1, Ordering::Relaxed),
            state: Arc::new(Mutex::new(State::default())),
        })
    }

    pub(crate) fn capture(&self, packet: &Value) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        if state.closed {
            return;
        }
        match packet["type"].as_str() {
            Some("auth_required" | "session_replaced") => {
                state.closed = packet["type"] == "session_replaced";
                state.token = None;
                state.revision = state.revision.wrapping_add(1);
            }
            Some("auth_result") if packet["ok"] == true => {
                let token = packet["sessionToken"]
                    .as_str()
                    .filter(|token| {
                        !token.is_empty()
                            && token.len() <= 4096
                            && token
                                .bytes()
                                .all(|byte| byte.is_ascii_graphic() && !b";,\"\\".contains(&byte))
                    })
                    .map(str::to_owned);
                if state.token != token {
                    state.revision = state.revision.wrapping_add(1);
                    state.token = token;
                }
            }
            Some("auth_result") if packet["clearResumeHint"] == true => {
                state.token = None;
                state.revision = state.revision.wrapping_add(1);
            }
            _ => {}
        }
    }

    pub(crate) fn snapshot(&self) -> Option<Snapshot> {
        let state = self.state.lock().ok()?;
        if state.closed {
            return None;
        }
        Some(Snapshot {
            context: self.clone(),
            base: self.base.clone(),
            scope: (self.id, state.revision),
            token: state.token.clone()?,
        })
    }

    pub(crate) fn is_current(&self, scope: (u64, u64)) -> bool {
        self.state.lock().is_ok_and(|state| {
            !state.closed && state.token.is_some() && scope == (self.id, state.revision)
        })
    }

    pub(crate) fn close(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.closed = true;
            state.token = None;
            state.revision = state.revision.wrapping_add(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn credentials_are_revoked_on_logout_disconnect_and_new_authentication() {
        let context = HttpContext::new("https://example.com/grid/").unwrap();
        assert!(context.snapshot().is_none());
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"private-token"}));
        let first = context.snapshot().unwrap();
        assert!(context.is_current(first.scope));
        assert!(!format!("{context:?}").contains("private-token"));
        context.capture(&json!({"type":"auth_result","ok":false}));
        assert!(context.is_current(first.scope));
        context.capture(&json!({"type":"auth_result","ok":false,"clearResumeHint":false}));
        assert!(context.is_current(first.scope));
        context.capture(&json!({"type":"auth_result","ok":false,"clearResumeHint":true}));
        assert!(context.snapshot().is_none());
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"private-token"}));
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"replacement"}));
        assert!(!context.is_current(first.scope));
        context.capture(&json!({"type":"auth_result","ok":true,"message":"Logged out."}));
        assert!(context.snapshot().is_none());
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"replacement"}));
        context.close();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"late"}));
        assert!(context.snapshot().is_none());
    }
    #[test]
    fn replacement_immediately_revokes_http_credentials_and_rejects_late_authentication() {
        let context = HttpContext::new("https://example.com/grid/").unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"old-token"}));
        let scope = context.snapshot().unwrap().scope;
        context.capture(&json!({"type":"session_replaced","message":"Signed out."}));
        assert!(context.snapshot().is_none());
        assert!(!context.is_current(scope));
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"late-token"}));
        assert!(context.snapshot().is_none());
    }

    #[test]
    fn encoded_grid_separators_cannot_change_the_authentication_endpoint_scope() {
        assert!(HttpContext::new("https://example.com/grid/%2fother/").is_err());
        assert!(HttpContext::new("https://example.com/grid/%5cother/").is_err());
        assert!(HttpContext::new("https://example.com/my%20grid/").is_ok());
    }
}
