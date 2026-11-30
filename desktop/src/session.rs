//! Native signaling and server-owned world state. Passwords and tokens are never written to disk.

mod saved_servers;
mod state;

pub use saved_servers::{SavedServer, SavedServers, normalize_server_url};
pub use state::{Player, SessionState};

use serde_json::{Value, json};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError};
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};
use url::Url;

/// Events are consumed on the GUI thread so network callbacks never touch widgets.
#[derive(Debug)]
pub enum SessionEvent {
    Connected,
    Packet(Value),
    Disconnected(String),
}

enum Command {
    Packet(Value),
    Disconnect,
}

/// One connection and its outgoing queue. Dropping the handle disconnects its worker.
pub struct Session {
    commands: SyncSender<Command>,
    events: Receiver<SessionEvent>,
    pub server_url: String,
}

impl Session {
    /// Validate the grid URL immediately and perform DNS/TLS/network work in a worker.
    pub fn connect(server_url: &str) -> Result<Self, String> {
        let server_url = normalize_server_url(server_url)?;
        let (commands, outgoing) = mpsc::sync_channel(128);
        let (incoming, events) = mpsc::channel();
        let url = server_url.clone();
        std::thread::Builder::new()
            .name("chatgrid-signaling".into())
            .spawn(move || {
                let result = run(&url, outgoing, &incoming);
                let message = result.err().unwrap_or_else(|| "Disconnected.".into());
                let _ = incoming.send(SessionEvent::Disconnected(message));
            })
            .map_err(|_| "Could not start the connection worker.".to_owned())?;
        Ok(Self {
            commands,
            events,
            server_url,
        })
    }

    pub fn try_recv(&self) -> Option<SessionEvent> {
        self.events.try_recv().ok()
    }

    /// Enqueue a protocol request. The server validates permissions and changes world state.
    pub fn send(&self, packet: Value) -> Result<(), String> {
        if !packet.is_object() || packet.get("type").and_then(Value::as_str).is_none() {
            return Err("Invalid server request.".into());
        }
        self.commands
            .try_send(Command::Packet(packet))
            .map_err(|error| match error {
                mpsc::TrySendError::Full(_) => "Connection is busy. Please try again.".into(),
                mpsc::TrySendError::Disconnected(_) => "Connect to a grid first.".into(),
            })
    }

    pub fn login(&self, username: &str, password: &str) -> Result<(), String> {
        self.send(json!({"type":"auth_login", "username": username, "password": password}))
    }

    pub fn register(
        &self,
        username: &str,
        password: &str,
        email: Option<&str>,
    ) -> Result<(), String> {
        let mut packet =
            json!({"type":"auth_register", "username": username, "password": password});
        if let Some(email) = email.filter(|value| !value.is_empty()) {
            packet["email"] = json!(email);
        }
        self.send(packet)
    }

    /// Request a step from the server's canonical position, without local prediction.
    pub fn move_by(&self, dx: i32, dy: i32, dz: i32, state: &SessionState) -> Result<(), String> {
        state.player.as_ref().ok_or("Join a grid first.")?;
        if !(-1..=1).contains(&dx) || !(-1..=1).contains(&dy) || dz != 0 {
            return Err("Walking requires a horizontal one-square step.".into());
        }
        self.send(json!({"type":"move", "dx":dx, "dy":dy}))
    }

    pub fn turn(&self, direction: &str) -> Result<(), String> {
        if !matches!(direction, "left" | "right") {
            return Err("Invalid turn direction.".into());
        }
        self.send(json!({"type":"turn", "direction":direction}))
    }

    pub fn chat(&self, message: &str) -> Result<(), String> {
        let text = message.trim_start();
        if text.starts_with('\'')
            || text
                .split_whitespace()
                .next()
                .is_some_and(|s| s.eq_ignore_ascii_case("/msg"))
        {
            return Err("Private message not sent. This client requires private messaging support on the grid.".into());
        }
        self.send(json!({"type":"chat_message", "message":message}))
    }

    pub fn disconnect(&self) {
        let _ = self.commands.try_send(Command::Disconnect);
    }
}

fn connect_socket(server_url: &str) -> Result<WebSocket<MaybeTlsStream<TcpStream>>, String> {
    let base = Url::parse(server_url).map_err(|_| "Invalid server URL.")?;
    let mut url = base.join("ws").map_err(|_| "Invalid server URL.")?;
    url.set_scheme(if base.scheme() == "https" {
        "wss"
    } else {
        "ws"
    })
    .map_err(|_| "Invalid server URL.")?;
    let host = url.host_str().ok_or("Server host is missing.")?;
    // URL syntax brackets IPv6 literals; the socket resolver expects the bare address.
    let host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    let port = url
        .port_or_known_default()
        .ok_or("Server port is missing.")?;
    let addresses = (host, port)
        .to_socket_addrs()
        .map_err(|_| "Could not find that server.")?;
    let mut stream = None;
    for address in addresses {
        if let Ok(candidate) = TcpStream::connect_timeout(&address, Duration::from_secs(10)) {
            stream = Some(candidate);
            break;
        }
    }
    let stream = stream.ok_or("Could not connect to the server.")?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|_| "Invalid server address.")?;
    request.headers_mut().insert(
        "Origin",
        base.origin()
            .ascii_serialization()
            .parse()
            .map_err(|_| "Invalid server origin.")?,
    );
    let config = tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(2_000_000))
        .max_frame_size(Some(2_000_000));
    let (mut socket, _) = tungstenite::client_tls_with_config(request, stream, Some(config), None)
        .map_err(|_| "Could not establish a secure signaling connection.")?;
    match socket.get_mut() {
        MaybeTlsStream::Plain(stream) => stream.set_read_timeout(Some(Duration::from_millis(40))),
        MaybeTlsStream::NativeTls(stream) => stream
            .get_mut()
            .set_read_timeout(Some(Duration::from_millis(40))),
        _ => return Err("Unsupported secure transport.".into()),
    }
    .map_err(|e| e.to_string())?;
    Ok(socket)
}

fn run(
    server_url: &str,
    commands: Receiver<Command>,
    events: &mpsc::Sender<SessionEvent>,
) -> Result<(), String> {
    let mut socket = connect_socket(server_url)?;
    events
        .send(SessionEvent::Connected)
        .map_err(|_| "Disconnected.")?;
    let mut heartbeat = Heartbeat::new(Instant::now());
    loop {
        if let Some(sequence) = heartbeat.tick(Instant::now())? {
            socket
                .send(Message::Ping(sequence.to_be_bytes().to_vec().into()))
                .map_err(|_| "Connection was interrupted.".to_owned())?;
        }
        loop {
            match commands.try_recv() {
                Ok(Command::Packet(packet)) => socket
                    .send(Message::Text(packet.to_string().into()))
                    .map_err(|_| "Connection was interrupted.".to_owned())?,
                Ok(Command::Disconnect) | Err(TryRecvError::Disconnected) => {
                    let _ = socket.close(None);
                    return Ok(());
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                let packet: Value = serde_json::from_str(text.as_str())
                    .map_err(|_| "Server sent an invalid message.".to_owned())?;
                if !packet.is_object() || packet.get("type").and_then(Value::as_str).is_none() {
                    return Err("Server sent an invalid message.".into());
                }
                events
                    .send(SessionEvent::Packet(packet))
                    .map_err(|_| "Disconnected.")?;
            }
            Ok(Message::Close(_)) => {
                let _ = socket.flush();
                return Ok(());
            }
            Ok(Message::Ping(_)) => socket.flush().map_err(|_| "Connection was interrupted.")?,
            Ok(Message::Pong(payload)) => heartbeat.acknowledge(&payload),
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(tungstenite::Error::ConnectionClosed | tungstenite::Error::AlreadyClosed) => {
                return Ok(());
            }
            Err(_) => return Err("Connection was interrupted.".into()),
        }
    }
}

struct Heartbeat {
    next: Instant,
    sent: u64,
    acknowledged: u64,
}

impl Heartbeat {
    fn new(now: Instant) -> Self {
        Self {
            next: now + Duration::from_secs(10),
            sent: 0,
            acknowledged: 0,
        }
    }

    fn tick(&mut self, now: Instant) -> Result<Option<u64>, String> {
        if now < self.next {
            return Ok(None);
        }
        if self.sent - self.acknowledged >= 2 {
            return Err("The server stopped responding.".into());
        }
        self.next = now + Duration::from_secs(10);
        self.sent += 1;
        Ok(Some(self.sent))
    }

    fn acknowledge(&mut self, payload: &[u8]) {
        if let Ok(bytes) = payload.try_into() {
            let id = u64::from_be_bytes(bytes);
            if (self.acknowledged..=self.sent).contains(&id) {
                self.acknowledged = id;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn two_unanswered_heartbeats_end_a_silent_connection() {
        let start = Instant::now();
        let mut heart = Heartbeat::new(start);
        let at = |n| start + Duration::from_secs(n);
        assert_eq!(heart.tick(at(9)).unwrap(), None);
        assert_eq!(heart.tick(at(10)).unwrap(), Some(1));
        heart.acknowledge(&1u64.to_be_bytes());
        assert_eq!(heart.tick(at(20)).unwrap(), Some(2));
        heart.acknowledge(&9u64.to_be_bytes());
        assert_eq!(heart.tick(at(30)).unwrap(), Some(3));
        assert!(heart.tick(at(40)).is_err());
    }

    fn next_event(session: &Session) -> SessionEvent {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(event) = session.try_recv() {
                return event;
            }
            assert!(
                Instant::now() < deadline,
                "Timed out waiting for signaling event"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn loopback_login_movement_and_chat_use_server_messages() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            // The handshake callback's response and error types are fixed by tungstenite.
            #[expect(clippy::result_large_err)]
            let mut socket = tungstenite::accept_hdr(
                stream,
                |request: &tungstenite::handshake::server::Request,
                 response: tungstenite::handshake::server::Response| {
                    assert_eq!(request.uri().path(), "/grid/ws");
                    assert_eq!(request.headers()["Origin"], format!("http://{address}"));
                    Ok(response)
                },
            )
            .unwrap();
            socket
                .send(Message::Text(
                    json!({"type":"auth_required"}).to_string().into(),
                ))
                .unwrap();
            let login: Value =
                serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(
                login,
                json!({"type":"auth_login", "username":"User", "password":"temporary"})
            );
            socket.send(Message::Text(json!({"type":"welcome","player":{"id":"self","nickname":"User","x":1,"y":2,"z":40,"facingDeg":0,"acousticZoneId":"floor:40"}}).to_string().into())).unwrap();
            let movement: Value =
                serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(movement, json!({"type":"move", "dx":1,"dy":0}));
            let chat: Value =
                serde_json::from_str(socket.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(chat, json!({"type":"chat_message", "message":"Hello"}));
            socket.send(Message::Text(json!({"type":"update_position","id":"self","x":1,"y":2,"z":40,"facingDeg":0,"acousticZoneId":"floor:40"}).to_string().into())).unwrap();
            socket.close(None).unwrap();
        });
        let session = Session::connect(&format!("http://{address}/grid/")).unwrap();
        assert!(matches!(next_event(&session), SessionEvent::Connected));
        assert!(
            matches!(next_event(&session), SessionEvent::Packet(packet) if packet["type"] == "auth_required")
        );
        session.login("User", "temporary").unwrap();
        let mut state = SessionState::default();
        let SessionEvent::Packet(welcome) = next_event(&session) else {
            panic!("Missing welcome");
        };
        state.apply(&welcome).unwrap();
        session.move_by(1, 0, 0, &state).unwrap();
        assert_eq!(state.player.as_ref().unwrap().x, 1);
        session.chat("Hello").unwrap();
        let SessionEvent::Packet(correction) = next_event(&session) else {
            panic!("Missing correction");
        };
        state.apply(&correction).unwrap();
        assert_eq!(state.player.as_ref().unwrap().x, 1);
        assert!(matches!(
            next_event(&session),
            SessionEvent::Disconnected(_)
        ));
        server.join().unwrap();
    }
}
