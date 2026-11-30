//! Synthetic 440 Hz / 48 kHz stereo files encoded by FFmpeg; no device or OS codec needed.
use rodio::Source;
pub(crate) const SUPPORTED: &[(&str, &[u8])] = &[
    (
        "metadata-vorbis.webm",
        include_bytes!("../../tests/fixtures/media/metadata-vorbis.webm"),
    ),
    (
        "metadata-vorbis.ogg",
        include_bytes!("../../tests/fixtures/media/metadata-vorbis.ogg"),
    ),
    (
        "opus120.ogg",
        include_bytes!("../../tests/fixtures/media/opus120.ogg"),
    ),
    (
        "opus.ogg",
        include_bytes!("../../tests/fixtures/media/opus.ogg"),
    ),
    (
        "opus.webm",
        include_bytes!("../../tests/fixtures/media/opus.webm"),
    ),
    (
        "pcm.wav",
        include_bytes!("../../tests/fixtures/media/pcm.wav"),
    ),
    (
        "lossless.flac",
        include_bytes!("../../tests/fixtures/media/lossless.flac"),
    ),
    (
        "aac.aac",
        include_bytes!("../../tests/fixtures/media/aac.aac"),
    ),
    (
        "aac.m4a",
        include_bytes!("../../tests/fixtures/media/aac.m4a"),
    ),
    (
        "alac.m4a",
        include_bytes!("../../tests/fixtures/media/alac.m4a"),
    ),
    (
        "aac-faststart.m4a",
        include_bytes!("../../tests/fixtures/media/aac-faststart.m4a"),
    ),
    (
        "alac-faststart.m4a",
        include_bytes!("../../tests/fixtures/media/alac-faststart.m4a"),
    ),
    (
        "mpeg.mp3",
        include_bytes!("../../tests/fixtures/media/mpeg.mp3"),
    ),
    (
        "vorbis.ogg",
        include_bytes!("../../tests/fixtures/media/vorbis.ogg"),
    ),
    (
        "vorbis.webm",
        include_bytes!("../../tests/fixtures/media/vorbis.webm"),
    ),
];
pub(crate) fn assert_pcm(source: impl Source, name: &str) {
    assert_eq!(source.sample_rate().get(), 48_000, "{name}");
    assert_eq!(source.channels().get(), 2, "{name}");
    let samples: Vec<f32> = source.collect();
    assert!(
        (23_000..=28_000).contains(&samples.len()),
        "{name}: {} samples",
        samples.len()
    );
    assert!(samples.iter().all(|s| s.is_finite()), "{name}");
    let energy: f32 = samples.iter().map(|s| s * s).sum();
    let mut sine = 0.0_f64;
    let mut cosine = 0.0_f64;
    for (frame, stereo) in samples.as_chunks::<2>().0.iter().enumerate() {
        let phase = std::f64::consts::TAU * 440.0 * frame as f64 / 48_000.0;
        sine += f64::from(stereo[0]) * phase.sin();
        cosine += f64::from(stereo[0]) * phase.cos();
    }
    let tone_energy = 4.0 * (sine * sine + cosine * cosine) / (samples.len() / 2) as f64;
    assert!(
        tone_energy > f64::from(energy) * 0.7,
        "{name}: missing 440 Hz tone"
    );
    assert!((70.0..110.0).contains(&energy), "{name}: energy {energy}");
}
