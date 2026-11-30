//! Bounded worker decoding; neither HTTP nor compressed decoding runs on the mixer.

#[cfg(test)]
use std::time::Duration;

use super::decoder::Decoder;
use super::http::{MediaResponse, ScopedReader};
use super::{MediaClient, MediaError};
use crate::{pcm::PcmSource, session::HttpContext};
use rodio::Source;
use std::{
    io::{self, Read, Seek, SeekFrom},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
};

static ACTIVE_WORKERS: AtomicUsize = AtomicUsize::new(0);

const CHUNK_SAMPLES: usize = 2048;

struct WorkerSlot;
impl Drop for WorkerSlot {
    fn drop(&mut self) {
        ACTIVE_WORKERS.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Own this handle for the complete playback lifetime; dropping it cancels the worker.
pub struct MediaStream {
    ready: mpsc::Receiver<Result<PcmSource, MediaError>>,
    cancelled: Arc<AtomicBool>,
}
impl MediaStream {
    /// Poll from a presentation tick, never from the audio render thread.
    pub fn poll(&self) -> Option<Result<PcmSource, MediaError>> {
        match self.ready.try_recv() {
            Ok(result) => Some(result),
            Err(mpsc::TryRecvError::Disconnected) => Some(Err(MediaError::Request)),
            Err(mpsc::TryRecvError::Empty) => None,
        }
    }
}
impl Drop for MediaStream {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

// Symphonia probes container metadata then rewinds within its initial read-ahead.
// A small sliding window supports that contract without retaining an entire stream.
struct ReadAhead {
    position: u64,
    end: u64,
    history: Vec<u8>,
    body: ScopedReader,
    cancelled: Arc<AtomicBool>,
}
impl Read for ReadAhead {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "Media playback ended.",
            ));
        }
        if self.position < self.end {
            let index = (self.position - (self.end - self.history.len() as u64)) as usize;
            let count = bytes.len().min(self.history.len() - index);
            bytes[..count].copy_from_slice(&self.history[index..index + count]);
            self.position += count as u64;
            return Ok(count);
        }
        let count = self.body.read(bytes)?;
        self.history.extend_from_slice(&bytes[..count]);
        if self.history.len() > 128 * 1024 {
            self.history.drain(..self.history.len() - 128 * 1024);
        }
        self.position += count as u64;
        self.end = self.position;
        Ok(count)
    }
}
impl Seek for ReadAhead {
    fn seek(&mut self, target: SeekFrom) -> io::Result<u64> {
        let target = match target {
            SeekFrom::Start(value) => Some(value),
            SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
            SeekFrom::End(_) => None,
        };
        if let Some(target) = target
            .filter(|target| *target >= self.end - self.history.len() as u64 && *target <= self.end)
        {
            self.position = target;
            return Ok(target);
        }
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "This stream cannot seek outside its read-ahead window.",
        ))
    }
}

impl MediaClient {
    /// Starts at most eight bounded decoders across the process. No credential leaves its grid.
    pub fn stream(
        &self,
        context: &HttpContext,
        reference: &str,
    ) -> Result<MediaStream, MediaError> {
        let snapshot = context.snapshot().ok_or(MediaError::Authentication)?;
        ACTIVE_WORKERS
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < super::MAX_STREAMS).then_some(count + 1)
            })
            .map_err(|_| MediaError::Request)?;
        let slot = WorkerSlot;
        let client = self.clone();
        let reference = reference.to_owned();
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancellation = cancelled.clone();
        let (ready, receiver) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("grid-media".into())
            .spawn(move || {
                let _slot = slot;
                let response = client.open(&snapshot, &reference, true);
                let MediaResponse {
                    body,
                    content_length,
                    content_type,
                } = match response {
                    Ok(response) => response,
                    Err(error) => {
                        let _ = ready.send(Err(error));
                        return;
                    }
                };
                let mut decoder = match Decoder::new(
                    ReadAhead {
                        position: 0,
                        end: 0,
                        history: Vec::new(),
                        body,
                        cancelled: cancellation.clone(),
                    },
                    content_length,
                    false,
                    content_type.as_deref(),
                ) {
                    Ok(decoder)
                        if decoder.channels().get() <= 2
                            && (8_000..=192_000).contains(&decoder.sample_rate().get()) =>
                    {
                        decoder
                    }
                    _ => {
                        let _ = ready.send(Err(MediaError::Request));
                        return;
                    }
                };
                let (sender, source) =
                    PcmSource::bounded(decoder.channels(), decoder.sample_rate(), 6);
                if ready.send(Ok(source)).is_err() {
                    return;
                }
                while !cancellation.load(Ordering::Acquire)
                    && snapshot.context.is_current(snapshot.scope)
                {
                    let chunk: Vec<_> = decoder.by_ref().take(CHUNK_SAMPLES).collect();
                    if chunk.is_empty() {
                        break;
                    }
                    if !crate::pcm::send_cancellable(&sender, chunk, || {
                        cancellation.load(Ordering::Acquire)
                            || !snapshot.context.is_current(snapshot.scope)
                    }) {
                        return;
                    }
                }
            })
            .map_err(|_| MediaError::Request)?;
        Ok(MediaStream {
            ready: receiver,
            cancelled,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{authenticated_context, cookie_response, serve};
    use super::*;
    #[test]
    fn encoded_media_codecs_stream_over_http_and_match_curl_bytes() {
        use crate::media::{
            codec_fixtures::SUPPORTED,
            test_grid::{Grid, NETWORK},
        };
        use std::time::Instant;
        let _lock = NETWORK.lock().unwrap_or_else(|e| e.into_inner());
        for &(name, bytes) in SUPPORTED {
            // Non-faststart MP4 requires seeking to trailing metadata. Cached/event
            // paths cover it; a nonseekable network stream requires a front-loaded moov.
            if name == "aac.m4a" || name == "alac.m4a" {
                continue;
            }
            let grid = Grid::new(bytes, Duration::ZERO);
            let context = grid.context();
            let base = context.snapshot().unwrap().base;
            let response = std::process::Command::new("curl.exe")
                .args([
                    "--fail",
                    "--silent",
                    "--show-error",
                    "--max-time",
                    "5",
                    &format!("{base}sounds/{name}"),
                ])
                .output()
                .expect("Windows curl fixture probe");
            assert!(
                response.status.success(),
                "{name}: {}",
                String::from_utf8_lossy(&response.stderr)
            );
            assert_eq!(response.stdout, bytes, "{name}: curl payload");
            let stream = MediaClient::default()
                .stream(&context, &format!("sounds/{name}"))
                .unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut source = loop {
                if let Some(result) = stream.poll() {
                    break result.unwrap_or_else(|e| panic!("{name}: {e}"));
                }
                assert!(Instant::now() < deadline, "{name}: decoder did not start");
                std::thread::sleep(Duration::from_millis(2));
            };
            assert_eq!(source.sample_rate().get(), 48_000, "{name}");
            assert_eq!(source.channels().get(), 2, "{name}");
            let mut audible = 0;
            while Instant::now() < deadline && audible < 1024 {
                audible += source
                    .by_ref()
                    .take(2048)
                    .filter(|s| s.abs() > 0.001)
                    .count();
                std::thread::sleep(Duration::from_millis(2));
            }
            assert!(audible >= 1024, "{name}: stream did not decode audible PCM");
            // Cancellation releases the decoder/reader even if the PCM queue is full.
            let cancellation = stream.cancelled.clone();
            drop(stream);
            while Arc::strong_count(&cancellation) > 1 && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(2));
            }
            assert_eq!(
                Arc::strong_count(&cancellation),
                1,
                "{name}: cancelled worker retained decoder"
            );
        }
    }
    #[test]
    fn worker_decodes_ogg_and_cancels_without_waiting_on_the_audio_thread() {
        let bytes = include_bytes!("../../../client/public/sounds/chat.ogg");
        use std::{io::Write, net::TcpListener, time::Instant};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/grid/", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for number in 0..2 {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    socket.read_exact(&mut byte).unwrap();
                    request.push(byte[0]);
                }
                if number == 0 {
                    socket.write_all(cookie_response().as_bytes()).unwrap();
                } else {
                    write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: audio/ogg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",bytes.len()).unwrap();
                    socket.write_all(bytes).unwrap();
                }
            }
        });
        let context = authenticated_context(&base);
        let stream = MediaClient::default()
            .stream(&context, "sounds/chat.ogg")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut source = loop {
            if let Some(result) = stream.poll() {
                break result.unwrap();
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        };
        let mut audible = false;
        while Instant::now() < deadline {
            if source
                .by_ref()
                .take(2048)
                .any(|sample| sample.abs() > 0.001)
            {
                audible = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(audible);
        drop(stream);
        server.join().unwrap();
        // A stream request reports authorization failures without starting a worker.
        let (base, server) = serve(Vec::new());
        let context = HttpContext::new(&base).unwrap();
        assert!(matches!(
            MediaClient::default().stream(&context, "a.ogg"),
            Err(MediaError::Authentication)
        ));
        server.join().unwrap();
    }
}
