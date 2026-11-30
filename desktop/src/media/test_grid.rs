//! Local binary asset fixture shared by native event and loop integration checks.
use crate::session::HttpContext;
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
// Each fixture models an independent app, but unit tests share process-wide HTTP budgets.
// Pressure within one app (eight loops plus an event) remains explicitly concurrent.
pub(crate) static NETWORK: Mutex<()> = Mutex::new(());

pub(crate) struct Grid {
    base: String,
    paths: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}
impl Grid {
    pub(crate) fn new(bytes: &'static [u8], delay: Duration) -> Self {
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
                configure_stream(&stream).unwrap();
                let mut header = Vec::new();
                while !header.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    if stream.read(&mut byte).unwrap_or(0) != 1 {
                        break;
                    }
                    header.push(byte[0]);
                }
                // A transport may close an unused connection without sending an HTTP request.
                if !header.ends_with(b"\r\n\r\n") {
                    continue;
                }
                let header = String::from_utf8(header).unwrap();
                let path = header.split_whitespace().nth(1).unwrap_or("").to_owned();
                assert!(
                    path == "/grid/auth/session/set" || path.starts_with("/grid/sounds/"),
                    "unexpected fixture path: {path}"
                );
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
    pub(crate) fn context(&self) -> HttpContext {
        let context = HttpContext::new(&self.base).unwrap();
        context.capture(&json!({"type":"auth_result","ok":true,"sessionToken":"secret-session"}));
        context
    }
    pub(crate) fn files(&self) -> usize {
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
        // Never turn a primary fixture assertion into a double-panic process abort.
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn configure_stream(stream: &std::net::TcpStream) -> std::io::Result<()> {
    // Windows accept inherits the listener's mode; request reads here are blocking.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))
}

#[test]
fn accepted_fixture_connection_waits_for_a_delayed_request() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let mut client = std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (mut server, _) = listener.accept().unwrap();
    configure_stream(&server).unwrap();
    let writer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        client.write_all(b"x").unwrap();
    });
    let mut byte = [0];
    let result = server.read_exact(&mut byte);
    writer.join().unwrap();
    result.unwrap();
    assert_eq!(byte, [b'x']);
}
