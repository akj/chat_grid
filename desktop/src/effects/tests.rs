use super::*;

fn render(id: EffectId, level: f32, input: &[f32], stride: usize) -> Vec<f32> {
    let mut audio = input.to_vec();
    let mut processor = Processor::new(Effect { id, level }, 16000, 0).unwrap();
    for chunk in audio.chunks_mut(stride) {
        processor.process(chunk);
    }
    audio
}

#[test]
fn presets_match_the_filters_and_off_passes_pcm_unchanged() {
    assert_eq!(PRESETS.len(), 6);
    let mut impulse = vec![0.0; 6400];
    impulse[0] = 1.0;
    assert_eq!(render(EffectId::Off, 0.0, &impulse, 400), impulse);
    // At zero strength echo still has 40ms delay, .08 wet gain and .02 feedback.
    let echo = render(EffectId::Echo, 0.0, &impulse, 71);
    assert_eq!(echo[0], 1.0);
    assert!((echo[640] - 0.08).abs() < 0.00001);
    assert!((echo[1280] - 0.0016).abs() < 0.00001);
}

#[test]
fn rendering_is_continuous_across_microphone_and_mixer_buffer_sizes() {
    let mut input = vec![0.0; 8192];
    input[0] = 1.0;
    for id in [
        EffectId::Echo,
        EffectId::Reverb,
        EffectId::Flanger,
        EffectId::HighPass,
        EffectId::LowPass,
    ] {
        let full = render(id, 45.0, &input, input.len());
        let segmented = render(id, 45.0, &input, 79);
        assert!(
            full.iter()
                .zip(segmented)
                .all(|(a, b)| (a - b).abs() < 1e-5),
            "{id:?}"
        );
        assert!(full[1..].iter().any(|sample| sample.abs() > 1e-6), "{id:?}");
    }
}
