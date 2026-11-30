//! Shared bounded recording decoder; Ogg/WebM retain one probe and codec lifetime.
use rodio::{Decoder as Rodio, Source, source::SeekError};
use std::{
    io::{self, Read, Seek, SeekFrom},
    num::{NonZeroU16, NonZeroU32},
    sync::{Arc, OnceLock},
    time::Duration,
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{
        CODEC_TYPE_NULL, CODEC_TYPE_OPUS, CodecParameters, CodecRegistry, Decoder as Codec,
        DecoderOptions,
    },
    errors::Error,
    formats::{FormatOptions, FormatReader, SeekMode, SeekTo},
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::Hint,
};
use symphonia_adapter_libopus::OpusDecoder;

fn registry() -> &'static CodecRegistry {
    static REGISTRY: OnceLock<CodecRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut registry = CodecRegistry::new();
        symphonia::default::register_enabled_codecs(&mut registry);
        registry.register_all::<OpusDecoder>();
        registry
    })
}

pub(crate) enum Decoder<R: Read + Seek> {
    Rodio(Rodio<R>),
    Container(Box<Container>),
}
struct Input<R> {
    data: R,
    seekable: bool,
    length: Option<u64>,
}
impl<R: Read> Read for Input<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        self.data.read(out)
    }
}
impl<R: Seek> Seek for Input<R> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.data.seek(pos)
    }
}
impl<R: Read + Seek + Send + Sync> MediaSource for Input<R> {
    fn is_seekable(&self) -> bool {
        self.seekable
    }
    fn byte_len(&self) -> Option<u64> {
        self.length
    }
}
impl<R: Read + Seek + Send + Sync + 'static> Decoder<R> {
    pub(crate) fn new(
        mut data: R,
        length: Option<u64>,
        seekable: bool,
        mime: Option<&str>,
    ) -> Result<Self, String> {
        // These containers share one retained probe. Probing then starting Rodio
        // again would force large metadata beyond a live stream's read-ahead window.
        let mut magic = [0; 4];
        let complete = match data.read_exact(&mut magic) {
            Ok(()) => true,
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => false,
            Err(e) => return Err(e.to_string()),
        };
        data.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        if complete && (magic == *b"OggS" || magic == [0x1a, 0x45, 0xdf, 0xa3]) {
            let input = Input {
                data,
                length,
                seekable,
            };
            let mut hint = Hint::new();
            if let Some(mime) = mime {
                hint.mime_type(mime);
            }
            let format = symphonia::default::get_probe()
                .format(
                    &hint,
                    MediaSourceStream::new(Box::new(input), Default::default()),
                    &FormatOptions {
                        enable_gapless: true,
                        ..Default::default()
                    },
                    &MetadataOptions::default(),
                )
                .map_err(|e| e.to_string())?
                .format;
            let track = format
                .tracks()
                .iter()
                .find(|track| track.codec_params.codec != CODEC_TYPE_NULL)
                .ok_or("No audio track")?;
            let id = track.id;
            let params = track.codec_params.clone();
            return Container::new(format, id, params, seekable)
                .map(|source| Self::Container(Box::new(source)));
        }
        let mut builder = Rodio::builder().with_data(data).with_seekable(seekable);
        if let Some(length) = length {
            builder = builder.with_byte_len(length);
        }
        if let Some(mime) = mime {
            builder = builder.with_mime_type(mime);
        }
        builder.build().map(Self::Rodio).map_err(|e| e.to_string())
    }
}
impl<R: Read + Seek> Iterator for Decoder<R> {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        match self {
            Self::Rodio(s) => s.next(),
            Self::Container(s) => s.next(),
        }
    }
}
impl<R: Read + Seek + Send + Sync + 'static> Source for Decoder<R> {
    fn current_span_len(&self) -> Option<usize> {
        match self {
            Self::Rodio(s) => s.current_span_len(),
            Self::Container(s) => s.current_span_len(),
        }
    }
    fn channels(&self) -> NonZeroU16 {
        match self {
            Self::Rodio(s) => s.channels(),
            Self::Container(s) => s.channels(),
        }
    }
    fn sample_rate(&self) -> NonZeroU32 {
        match self {
            Self::Rodio(s) => s.sample_rate(),
            Self::Container(s) => s.sample_rate(),
        }
    }
    fn total_duration(&self) -> Option<Duration> {
        match self {
            Self::Rodio(s) => s.total_duration(),
            Self::Container(s) => s.total_duration(),
        }
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        match self {
            Self::Rodio(s) => s.try_seek(pos),
            Self::Container(s) => s.try_seek(pos),
        }
    }
}

pub(crate) struct Container {
    format: Box<dyn FormatReader>,
    codec: Box<dyn Codec>,
    params: CodecParameters,
    track: u32,
    channels: NonZeroU16,
    rate: NonZeroU32,
    duration: Option<Duration>,
    buffer: Vec<f32>,
    offset: usize,
    seekable: bool,
    ended: bool,
    position: u64,
    sample_limit: Option<u64>,
    is_opus: bool,
}
impl Container {
    fn new(
        format: Box<dyn FormatReader>,
        track: u32,
        params: CodecParameters,
        seekable: bool,
    ) -> Result<Self, String> {
        let channels = params
            .channel_layout
            .map(|v| v.into_channels())
            .or(params.channels)
            .map(|v| v.count())
            .ok_or("Missing channels")?;
        if !(1..=2).contains(&channels) {
            return Err("Recording must be mono or stereo".into());
        }
        let rate = params
            .sample_rate
            .filter(|rate| (8000..=192000).contains(rate))
            .ok_or("Unsupported recording sample rate")?;
        let is_opus = params.codec == CODEC_TYPE_OPUS;
        let pre_skip = params
            .extra_data
            .as_deref()
            .filter(|h| h.starts_with(b"OpusHead") && h.len() >= 12)
            .map(|h| u16::from_le_bytes([h[10], h[11]]))
            .unwrap_or(0);
        let duration = params.time_base.zip(params.n_frames).map(|(base, n)| {
            let time = base.calc_time(n);
            (Duration::from_secs(time.seconds).saturating_add(Duration::from_secs_f64(time.frac)))
                .saturating_sub(Duration::from_secs_f64(f64::from(pre_skip) / 48_000.0))
        });
        let duration = duration.filter(|value| !value.is_zero());
        let codec = registry()
            .make(&params, &DecoderOptions::default())
            .map_err(|e| e.to_string())?;
        let mut source = Self {
            format,
            codec,
            params,
            track,
            channels: NonZeroU16::new(channels as u16).unwrap(),
            rate: NonZeroU32::new(rate).unwrap(),
            duration,
            buffer: Vec::new(),
            offset: 0,
            seekable,
            ended: false,
            position: 0,
            sample_limit: duration.filter(|_| is_opus).map(|d| {
                ((d.as_secs_f64() * f64::from(rate)).round() as u64).saturating_mul(channels as u64)
            }),
            is_opus,
        };
        if !source.fill() {
            return Err("No decodable audio packets".into());
        }
        Ok(source)
    }
    fn fill(&mut self) -> bool {
        self.buffer.clear();
        self.offset = 0;
        // Corrupt/foreign/empty packets may be skipped, but never spin indefinitely.
        for _ in 0..64 {
            let mut packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(_) => {
                    self.ended = true;
                    return false;
                }
            };
            if packet.track_id() != self.track {
                continue;
            }
            // libopus applies OpusHead pre-skip; never apply the container's
            // leading delay a second time. Retain actual end-padding trims.
            if self.is_opus {
                packet.trim_start = 0;
            }
            match self.codec.decode(&packet) {
                Ok(decoded) => {
                    if decoded.spec().rate != self.rate.get()
                        || decoded.spec().channels.count() != usize::from(self.channels.get())
                    {
                        self.ended = true;
                        return false;
                    }
                    let mut samples =
                        SampleBuffer::<f32>::new(decoded.capacity() as u64, *decoded.spec());
                    samples.copy_interleaved_ref(decoded);
                    self.buffer.extend_from_slice(samples.samples());
                    if !self.buffer.is_empty() {
                        return true;
                    }
                }
                Err(Error::DecodeError(_)) => continue,
                Err(_) => {
                    self.ended = true;
                    return false;
                }
            }
        }
        self.ended = true;
        false
    }
}
impl Iterator for Container {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.ended
            || self
                .sample_limit
                .is_some_and(|limit| self.position >= limit)
            || (self.offset == self.buffer.len() && !self.fill())
        {
            return None;
        }
        let sample = self.buffer[self.offset];
        self.offset += 1;
        self.position += 1;
        Some(sample)
    }
}
impl Source for Container {
    fn current_span_len(&self) -> Option<usize> {
        Some(self.buffer.len() - self.offset)
    }
    fn channels(&self) -> NonZeroU16 {
        self.channels
    }
    fn sample_rate(&self) -> NonZeroU32 {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        self.duration
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        if !self.seekable {
            return Err(SeekError::NotSupported {
                underlying_source: "Live container stream",
            });
        }
        let error = |e: Error| SeekError::Other(Arc::new(e));
        if !self.is_opus {
            let seek = self
                .format
                .seek(
                    SeekMode::Accurate,
                    SeekTo::Time {
                        time: pos.into(),
                        track_id: Some(self.track),
                    },
                )
                .map_err(error)?;
            self.codec = registry()
                .make(&self.params, &DecoderOptions::default())
                .map_err(error)?;
            self.ended = false;
            self.buffer.clear();
            self.offset = 0;
            self.position = 0;
            let frames = self
                .params
                .time_base
                .map(|base| {
                    let time = base.calc_time(seek.required_ts.saturating_sub(seek.actual_ts));
                    ((time.seconds as f64 + time.frac) * f64::from(self.rate.get())).round()
                        as usize
                })
                .unwrap_or(0);
            for _ in 0..frames.saturating_mul(usize::from(self.channels.get())) {
                if self.next().is_none() {
                    break;
                }
            }
            return Ok(());
        }

        let pre_skip = self
            .params
            .extra_data
            .as_deref()
            .filter(|header| header.starts_with(b"OpusHead") && header.len() >= 12)
            .map(|header| u16::from_le_bytes([header[10], header[11]]))
            .unwrap_or(0);
        let encoded_target =
            pos.saturating_add(Duration::from_secs_f64(f64::from(pre_skip) / 48_000.0));
        // Decode an 80 ms preroll before the requested presentation time so Opus'
        // predictive state has warmed up. Container timestamps include pre-skip.
        let preroll = encoded_target.saturating_sub(Duration::from_millis(80));
        let seek = self
            .format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: preroll.into(),
                    track_id: Some(self.track),
                },
            )
            .map_err(error)?;
        let mut params = self.params.clone();
        // Container pre-skip applies only at the beginning, not after a mid-file seek.
        if seek.actual_ts != 0
            && let Some(header) = params.extra_data.as_mut()
            && header.starts_with(b"OpusHead")
            && header.len() >= 12
        {
            header[10..12].fill(0);
        }
        self.codec = registry()
            .make(&params, &DecoderOptions::default())
            .map_err(error)?;
        self.ended = false;
        self.position = 0;
        self.buffer.clear();
        self.offset = 0;
        let actual = self
            .params
            .time_base
            .map(|base| {
                let time = base.calc_time(seek.actual_ts);
                Duration::from_secs(time.seconds).saturating_add(Duration::from_secs_f64(time.frac))
            })
            .unwrap_or(Duration::ZERO);
        let mut skip = encoded_target.saturating_sub(actual);
        if seek.actual_ts == 0 {
            // The fresh codec already discards its initial pre-skip samples.
            skip = skip.saturating_sub(Duration::from_secs_f64(f64::from(pre_skip) / 48_000.0));
        }
        let frames = (skip.as_secs_f64() * f64::from(self.rate.get())).round() as usize;
        for _ in 0..frames.saturating_mul(usize::from(self.channels.get())) {
            if self.next().is_none() {
                break;
            }
        }
        self.position = ((pos.as_secs_f64() * f64::from(self.rate.get())).round() as u64)
            .saturating_mul(u64::from(self.channels.get()));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    const OGG: &[u8] = include_bytes!("../../tests/fixtures/media/opus.ogg");
    const WEBM: &[u8] = include_bytes!("../../tests/fixtures/media/opus.webm");
    #[test]
    fn opus_seek_resets_eof_and_retains_the_requested_position() {
        for bytes in [OGG, WEBM] {
            let open =
                || Decoder::new(Cursor::new(bytes), Some(bytes.len() as u64), true, None).unwrap();
            let expected: Vec<_> = open().collect();
            let mut source = open();
            let _ = source.by_ref().take(8_000).collect::<Vec<_>>();
            source.try_seek(Duration::from_millis(100)).unwrap();
            let remaining: Vec<_> = source.by_ref().collect();
            assert!(
                (13_000..=16_000).contains(&remaining.len()),
                "{}",
                remaining.len()
            );
            assert!(remaining.iter().map(|s| s * s).sum::<f32>() > 30.0);
            let error = (9408..=9792)
                .step_by(2)
                .map(|offset| {
                    remaining
                        .iter()
                        .zip(expected.iter().skip(offset))
                        .take(4096)
                        .map(|(a, b)| (a - b) * (a - b))
                        .sum::<f32>()
                        / 4096.0
                })
                .fold(f32::INFINITY, f32::min)
                .sqrt();
            assert!(
                error < 0.01,
                "Opus midpoint seek did not match linear playback: {error}"
            );
            source.try_seek(Duration::ZERO).unwrap();
            let repeated: Vec<_> = source.take(expected.len() + 100).collect();
            assert_eq!(repeated.len(), expected.len());
            assert!((23_000..=25_000).contains(&repeated.len()));
            assert!(
                repeated
                    .iter()
                    .zip(&expected)
                    .all(|(a, b)| (a - b).abs() < 0.00001)
            );
        }
    }
    #[test]
    fn opus_chirp_seek_matches_linear_audio_without_periodic_tone_ambiguity() {
        for bytes in [
            include_bytes!("../../tests/fixtures/media/seek-opus.ogg").as_slice(),
            include_bytes!("../../tests/fixtures/media/seek-opus.webm").as_slice(),
        ] {
            let open =
                || Decoder::new(Cursor::new(bytes), Some(bytes.len() as u64), true, None).unwrap();
            let expected: Vec<_> = open().collect();
            assert!(
                (191_500..=192_500).contains(&expected.len()),
                "{}",
                expected.len()
            );
            let mut source = open();
            source.try_seek(Duration::from_millis(800)).unwrap();
            let actual: Vec<_> = source.take(9600).collect();
            let (lag, error) = (76608..=76992)
                .step_by(2)
                .map(|lag| {
                    let error = (actual
                        .iter()
                        .zip(expected.iter().skip(lag))
                        .map(|(a, b)| (a - b) * (a - b))
                        .sum::<f32>()
                        / actual.len() as f32)
                        .sqrt();
                    (lag, error)
                })
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap();
            assert!(
                error < 0.01,
                "Chirp seek at800ms mismatch: offset {lag} RMS {error}"
            );
        }
    }
    #[test]
    fn vorbis_pcm_and_seeking_match_the_original_rodio_backend() {
        for bytes in [
            include_bytes!("../../tests/fixtures/media/vorbis.ogg").as_slice(),
            include_bytes!("../../tests/fixtures/media/vorbis.webm").as_slice(),
            include_bytes!("../../tests/fixtures/media/metadata-vorbis.ogg").as_slice(),
            include_bytes!("../../tests/fixtures/media/metadata-vorbis.webm").as_slice(),
            include_bytes!("../../../client/public/sounds/chat.ogg").as_slice(),
            include_bytes!("../../../client/public/sounds/whiteboard.ogg").as_slice(),
        ] {
            let open =
                || Decoder::new(Cursor::new(bytes), Some(bytes.len() as u64), true, None).unwrap();
            let original = || {
                Rodio::builder()
                    .with_data(Cursor::new(bytes))
                    .with_byte_len(bytes.len() as u64)
                    .with_seekable(true)
                    .build()
                    .unwrap()
            };
            let actual: Vec<_> = open().collect();
            let expected: Vec<_> = original().collect();
            assert_eq!(actual.len(), expected.len());
            assert!(
                actual
                    .iter()
                    .zip(&expected)
                    .all(|(a, b)| (a - b).abs() < 0.00001)
            );
            let mut source = open();
            let mut reference = original();
            source.try_seek(Duration::from_millis(100)).unwrap();
            reference.try_seek(Duration::from_millis(100)).unwrap();
            let actual: Vec<_> = source.take(4096).collect();
            let expected: Vec<_> = reference.take(4096).collect();
            assert_eq!(actual.len(), expected.len());
            assert!(
                actual
                    .iter()
                    .zip(&expected)
                    .all(|(a, b)| (a - b).abs() < 0.00001)
            );
        }
    }
    #[test]
    fn live_webm_zero_duration_does_not_silence_its_opus_track() {
        // Streaming WebM may advertise Duration=0 before the producer finishes.
        let mut bytes = WEBM.to_vec();
        let start = bytes
            .windows(3)
            .position(|window| window == [0x44, 0x89, 0x88])
            .expect("fixture Duration element")
            + 3;
        bytes[start..start + 8].fill(0);
        let source = Decoder::new(Cursor::new(bytes), None, false, Some("audio/webm")).unwrap();
        assert_eq!(source.total_duration(), None);
        crate::media::codec_fixtures::assert_pcm(source, "live WebM Opus");
    }
    struct Fragmented {
        bytes: Cursor<&'static [u8]>,
        reads: Arc<std::sync::atomic::AtomicUsize>,
        limit: usize,
    }
    impl Read for Fragmented {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            use std::sync::atomic::Ordering;
            let pos = self.bytes.position() as usize;
            if pos >= self.limit {
                return Err(io::Error::other("Fixture byte budget reached"));
            }
            let len = out.len().min(1).min(self.limit - pos);
            let n = self.bytes.read(&mut out[..len])?;
            self.reads.fetch_add(n, Ordering::Relaxed);
            Ok(n)
        }
    }
    impl Seek for Fragmented {
        fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
            self.bytes.seek(pos)
        }
    }
    #[test]
    fn opus_probe_handles_fragmentation_and_honors_input_limits() {
        for bytes in [OGG, WEBM] {
            let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let input = Fragmented {
                bytes: Cursor::new(bytes),
                reads: reads.clone(),
                limit: bytes.len(),
            };
            crate::media::codec_fixtures::assert_pcm(
                Decoder::new(input, Some(bytes.len() as u64), false, None).unwrap(),
                "fragmented Opus",
            );
            let input = Fragmented {
                bytes: Cursor::new(bytes),
                reads,
                limit: 64,
            };
            assert!(Decoder::new(input, Some(bytes.len() as u64), false, None).is_err());
            let mut source =
                Decoder::new(Cursor::new(bytes), Some(bytes.len() as u64), false, None).unwrap();
            assert!(source.try_seek(Duration::from_millis(10)).is_err());
            crate::media::codec_fixtures::assert_pcm(source, "nonseekable Opus");
        }
    }
}
