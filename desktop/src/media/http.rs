//! Origin- and grid-path-scoped media requests shared by files and streams.

use crate::session::{HttpContext, HttpSnapshot};
use std::collections::BTreeMap;
use std::fmt;
use std::io::{self, Read};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};
use std::time::Duration;
use url::Url;

pub const MAX_DOWNLOAD_BYTES: u64 = 32 * 1024 * 1024;
static ACTIVE_DOWNLOADS: AtomicUsize = AtomicUsize::new(0);
struct DownloadSlot;
impl Drop for DownloadSlot {
    fn drop(&mut self) {
        ACTIVE_DOWNLOADS.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaError {
    Authentication,
    UnsupportedUrl,
    Redirect,
    Request,
    Busy,
    TooLarge,
    Cancelled,
}

impl fmt::Display for MediaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Authentication => "Log in to this grid before loading media.",
            Self::UnsupportedUrl => "This media URL is unsupported.",
            Self::Redirect => "The media request redirected outside its requested endpoint.",
            Self::Request => "Could not load the media.",
            Self::Busy => "Media loading is busy. Try again shortly.",
            Self::TooLarge => "The media file exceeds the download limit.",
            Self::Cancelled => "The media request was cancelled.",
        })
    }
}
impl std::error::Error for MediaError {}

struct Plan {
    url: Url,
    authenticated: bool,
}

fn within_grid(url: &Url, base: &Url) -> bool {
    // A reverse proxy may decode encoded separators before choosing an upstream path.
    // Ambiguous paths can load anonymously, but never receive a grid credential.
    let path = url.path().to_ascii_lowercase();
    url.origin() == base.origin()
        && url.path().starts_with(base.path())
        && !path.contains("%2f")
        && !path.contains("%5c")
}

fn plan(base: &Url, reference: &str) -> Result<Plan, MediaError> {
    let reference = reference.trim();
    if reference.is_empty() || reference.len() > 16_384 {
        return Err(MediaError::UnsupportedUrl);
    }
    let url = if let Some(path) = reference.strip_prefix("/sounds/") {
        base.join(&format!("sounds/{path}"))
    } else {
        base.join(reference)
    }
    .map_err(|_| MediaError::UnsupportedUrl)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(MediaError::UnsupportedUrl);
    }
    if url.origin() != base.origin() || !url.username().is_empty() || url.password().is_some() {
        let mut proxy = base
            .join("media_proxy.php")
            .map_err(|_| MediaError::UnsupportedUrl)?;
        proxy.query_pairs_mut().append_pair("url", url.as_str());
        return Ok(Plan {
            url: proxy,
            authenticated: true,
        });
    }
    Ok(Plan {
        authenticated: within_grid(&url, base),
        url,
    })
}

pub(crate) struct MediaResponse {
    pub body: ScopedReader,
    pub content_length: Option<u64>,
    pub content_type: Option<String>,
}

pub(crate) struct ScopedReader {
    body: ureq::BodyReader<'static>,
    context: HttpContext,
    scope: (u64, u64),
}
impl Read for ScopedReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if !self.context.is_current(self.scope) {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "Media session ended.",
            ));
        }
        self.body.read(buffer)
    }
}

/// No agent carries default credentials or follows redirects.
#[derive(Clone)]
pub struct MediaClient {
    files: ureq::Agent,
    streams: ureq::Agent,
    cookies: Arc<Mutex<BTreeMap<(u64, u64), String>>>,
}

impl Default for MediaClient {
    fn default() -> Self {
        fn agent(global: Option<Duration>) -> ureq::Agent {
            ureq::Agent::config_builder()
                .max_redirects(0)
                .timeout_connect(Some(Duration::from_secs(5)))
                .timeout_recv_response(Some(Duration::from_secs(10)))
                .timeout_recv_body(Some(Duration::from_secs(10)))
                .timeout_global(global)
                .build()
                .into()
        }
        Self {
            files: agent(Some(Duration::from_secs(30))),
            streams: agent(None),
            cookies: Arc::new(Mutex::new(BTreeMap::new())),
        }
    }
}

fn checked(
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<ureq::http::Response<ureq::Body>, MediaError> {
    let response = response.map_err(|error| match error {
        ureq::Error::StatusCode(401 | 403) => MediaError::Authentication,
        _ => MediaError::Request,
    })?;
    if response.status().is_redirection() {
        return Err(MediaError::Redirect);
    }
    if !response.status().is_success() {
        return Err(MediaError::Request);
    }
    Ok(response)
}

impl MediaClient {
    pub(crate) fn clear_auth_cache(&self) {
        if let Ok(mut cookies) = self.cookies.lock() {
            cookies.clear();
        }
    }
    fn cookie(&self, snapshot: &HttpSnapshot) -> Result<String, MediaError> {
        if !snapshot.context.is_current(snapshot.scope) {
            return Err(MediaError::Cancelled);
        }
        if let Some(cookie) = self
            .cookies
            .lock()
            .ok()
            .and_then(|cookies| cookies.get(&snapshot.scope).cloned())
        {
            return Ok(cookie);
        }
        let endpoint = snapshot
            .base
            .join("auth/session/set")
            .map_err(|_| MediaError::UnsupportedUrl)?;
        let response = checked(
            self.files
                .get(endpoint.as_str())
                .header("Origin", snapshot.base.origin().ascii_serialization())
                .header("X-Chgrid-Auth-Client", "1")
                .header("Authorization", format!("Bearer {}", snapshot.token))
                .call(),
        )?;
        let cookie = response
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|header| header.to_str().ok())
            .filter_map(|header| header.split(';').next())
            .find(|pair| {
                pair.split_once('=').is_some_and(|(name, value)| {
                    !name.is_empty()
                        && name
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
                        && value == snapshot.token
                })
            })
            .map(str::to_owned)
            .ok_or(MediaError::Authentication)?;
        if !snapshot.context.is_current(snapshot.scope) {
            return Err(MediaError::Cancelled);
        }
        if let Ok(mut cookies) = self.cookies.lock() {
            cookies.insert(snapshot.scope, cookie.clone());
            while cookies.len() > 8 {
                cookies.pop_first();
            }
        }
        Ok(cookie)
    }

    pub(crate) fn open(
        &self,
        snapshot: &HttpSnapshot,
        reference: &str,
        stream: bool,
    ) -> Result<MediaResponse, MediaError> {
        if !snapshot.context.is_current(snapshot.scope) {
            return Err(MediaError::Cancelled);
        }
        let request = plan(&snapshot.base, reference)?;
        let cookie = if request.authenticated {
            Some(self.cookie(snapshot)?)
        } else {
            None
        };
        if !snapshot.context.is_current(snapshot.scope) {
            return Err(MediaError::Cancelled);
        }
        let agent = if stream { &self.streams } else { &self.files };
        let mut outgoing = agent.get(request.url.as_str());
        if let Some(cookie) = cookie {
            outgoing = outgoing
                .header("Cookie", cookie)
                .header("Origin", snapshot.base.origin().ascii_serialization());
        }
        let response = checked(outgoing.call())?;
        if !snapshot.context.is_current(snapshot.scope) {
            return Err(MediaError::Cancelled);
        }
        let content_length = response.body().content_length();
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        Ok(MediaResponse {
            body: ScopedReader {
                body: response.into_body().into_reader(),
                context: snapshot.context.clone(),
                scope: snapshot.scope,
            },
            content_length,
            content_type,
        })
    }

    pub fn download(&self, context: &HttpContext, reference: &str) -> Result<Vec<u8>, MediaError> {
        let snapshot = context.snapshot().ok_or(MediaError::Authentication)?;
        ACTIVE_DOWNLOADS
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < 8).then_some(count + 1)
            })
            .map_err(|_| MediaError::Busy)?;
        let _slot = DownloadSlot;
        let response = self.open(&snapshot, reference, false)?;
        if response
            .content_length
            .is_some_and(|length| length > MAX_DOWNLOAD_BYTES)
        {
            return Err(MediaError::TooLarge);
        }
        let mut bytes = Vec::new();
        response
            .body
            .take(MAX_DOWNLOAD_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| MediaError::Request)?;
        if bytes.len() as u64 > MAX_DOWNLOAD_BYTES {
            return Err(MediaError::TooLarge);
        }
        if !snapshot.context.is_current(snapshot.scope) {
            return Err(MediaError::Cancelled);
        }
        Ok(bytes)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    #[test]
    fn credentials_are_bound_to_the_exact_origin_and_grid_path() {
        let base = Url::parse("https://grid.example/ttgrid/").unwrap();
        for target in [
            "https://sub.grid.example/ttgrid/a.ogg",
            "http://grid.example/ttgrid/a.ogg",
            "https://grid.example:444/ttgrid/a.ogg",
            "https://grid.example/sibling/a.ogg",
            "https://grid.example/ttgrid-other/a.ogg",
            "https://grid.example/ttgrid/%2e%2e%2fother/a.ogg",
            "https://grid.example/ttgrid/%5C..%5Cother/a.ogg",
        ] {
            assert!(
                !within_grid(&Url::parse(target).unwrap(), &base),
                "{target}"
            );
        }
        for reference in ["/sounds/steps/custom/a.ogg", "sounds/steps/custom/a.ogg"] {
            let request = plan(&base, reference).unwrap();
            assert_eq!(
                request.url.as_str(),
                "https://grid.example/ttgrid/sounds/steps/custom/a.ogg"
            );
            assert!(request.authenticated);
        }
        let sibling = plan(&base, "/other/a.ogg").unwrap();
        assert!(!sibling.authenticated);
        let remote = plan(&base, "https://remote.example/audio.ogg").unwrap();
        assert_eq!(remote.url.path(), "/ttgrid/media_proxy.php");
        assert!(remote.authenticated);
        assert_eq!(
            remote.url.query_pairs().next().unwrap().1,
            "https://remote.example/audio.ogg"
        );
        assert!(plan(&base, "file:///C:/private.ogg").is_err());
    }

    pub(crate) fn authenticated_context(base: &str) -> HttpContext {
        let context = HttpContext::new(base).unwrap();
        context.capture(
            &serde_json::json!({"type":"auth_result","ok":true,"sessionToken":"secret-session"}),
        );
        context
    }

    pub(crate) fn serve(responses: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::Write;
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/grid/", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    assert_eq!(stream.read(&mut byte).unwrap(), 1);
                    request.push(byte[0]);
                }
                requests.push(String::from_utf8(request).unwrap().to_ascii_lowercase());
                stream.write_all(response.as_bytes()).unwrap();
            }
            requests
        });
        (base, worker)
    }

    pub(crate) fn cookie_response() -> String {
        "HTTP/1.1 200 OK\r\nSet-Cookie: grid_session=secret-session; Path=/grid/; HttpOnly\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()
    }

    #[test]
    fn cookie_setup_and_proxy_preserve_grid_mount_without_forwarding_bearer() {
        let _network = crate::media::test_grid::NETWORK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (base, worker) = serve(vec![
            cookie_response(),
            "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nogg".into(),
        ]);
        let context = authenticated_context(&base);
        assert_eq!(
            MediaClient::default()
                .download(&context, "https://remote.example/a.ogg")
                .unwrap(),
            b"ogg"
        );
        let requests = worker.join().unwrap();
        assert!(requests[0].starts_with("get /grid/auth/session/set "));
        assert!(requests[0].contains("authorization: bearer secret-session"));
        assert!(requests[1].starts_with("get /grid/media_proxy.php?url="));
        assert!(requests[1].contains("cookie: grid_session=secret-session"));
        assert!(!requests[1].contains("authorization:"));
    }

    #[test]
    fn sibling_path_is_anonymous_and_redirects_are_never_followed() {
        let _network = crate::media::test_grid::NETWORK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (base, worker) = serve(vec![
            "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx".into(),
        ]);
        let context = authenticated_context(&base);
        assert_eq!(
            MediaClient::default()
                .download(&context, "/sibling/a.ogg")
                .unwrap(),
            b"x"
        );
        let requests = worker.join().unwrap();
        assert!(!requests[0].contains("cookie:"));
        assert!(!requests[0].contains("authorization:"));
        for destination in [
            "/sibling/private.ogg",
            "https://sub.example/grid/private.ogg",
            "http://127.0.0.1:1/grid/private.ogg",
        ] {
            let (base, worker) = serve(vec![
                cookie_response(),
                format!(
                    "HTTP/1.1 302 Found\r\nLocation: {destination}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                ),
            ]);
            let context = authenticated_context(&base);
            assert_eq!(
                MediaClient::default().download(&context, "sounds/a.ogg"),
                Err(MediaError::Redirect)
            );
            assert_eq!(worker.join().unwrap().len(), 2);
        }
    }

    #[test]
    fn declared_oversize_is_rejected_before_reading_and_revocation_cancels_body() {
        let _network = crate::media::test_grid::NETWORK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (base, worker) = serve(vec![
            cookie_response(),
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                MAX_DOWNLOAD_BYTES + 1
            ),
        ]);
        let context = authenticated_context(&base);
        assert_eq!(
            MediaClient::default().download(&context, "sounds/a.ogg"),
            Err(MediaError::TooLarge)
        );
        worker.join().unwrap();
        let (base, worker) = serve(vec![
            cookie_response(),
            "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nogg".into(),
        ]);
        let context = authenticated_context(&base);
        let mut response = MediaClient::default()
            .open(&context.snapshot().unwrap(), "sounds/a.ogg", false)
            .unwrap();
        context.close();
        let error = response.body.read(&mut [0; 3]).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::ConnectionAborted);
        worker.join().unwrap();
    }
    #[test]
    fn a_broad_server_cookie_cannot_expand_the_native_grid_scope() {
        let _network = crate::media::test_grid::NETWORK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let body =
            "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nogg".to_owned();
        let (base, server) = serve(vec![
            cookie_response().replace("Path=/grid/", "Path=/"),
            body.clone(),
            body,
        ]);
        let context = authenticated_context(&base);
        let client = MediaClient::default();
        assert_eq!(client.download(&context, "sounds/a.ogg").unwrap(), b"ogg");
        assert_eq!(client.download(&context, "/sibling/a.ogg").unwrap(), b"ogg");
        let requests = server.join().unwrap();
        assert!(requests[1].contains("cookie: grid_session=secret-session"));
        assert!(!requests[2].contains("cookie:"));
        assert!(!requests[2].contains("authorization:"));
    }
}
