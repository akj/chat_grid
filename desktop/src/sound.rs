use rodio::{Decoder, DeviceSinkBuilder, MixerDeviceSink, Source};
use std::io::Cursor;

include!(concat!(env!("OUT_DIR"), "/sounds.rs"));

fn asset(name: &str) -> Option<&'static [u8]> {
    let name = name.strip_prefix("/sounds/").unwrap_or(name);
    let index = SOUNDS.binary_search_by_key(&name, |(key, _)| key).ok()?;
    Some(SOUNDS[index].1)
}

pub struct SoundPlayer(MixerDeviceSink);

impl SoundPlayer {
    pub fn new() -> Result<Self, String> {
        let mut sink = DeviceSinkBuilder::open_default_sink().map_err(|e| e.to_string())?;
        sink.log_on_drop(false);
        Ok(Self(sink))
    }

    pub fn play(&self, name: &str, gain: f32) -> Result<(), String> {
        let bytes = asset(name).ok_or_else(|| format!("Unknown bundled sound: {name}"))?;
        let decoder = Decoder::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
        self.0.mixer().add(decoder.amplify(gain.clamp(0.0, 1.0)));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_web_cues_decode_without_a_playback_device() {
        assert_eq!(asset("chat.ogg"), asset("/sounds/chat.ogg"));
        assert!(asset("../chat.ogg").is_none());
        for (name, bytes) in SOUNDS {
            assert!(
                Decoder::new(Cursor::new(*bytes)).unwrap().next().is_some(),
                "{name}"
            );
        }
    }
}
