//! Piano input state and presentation events shared by local and remote playback.

use crate::world_audio::AudioPosition;

/// One note-on with canonical server voice parameters and a stable source/key identity.
///
/// Local input uses the authenticated player ID; inbound live/playback packets retain
/// their server sender ID. Note-off uses the same sender, item and key tuple. MIDI
/// is 0..=127, envelope/brightness values are 0..=100, and emit_range is in world units.
#[derive(Clone, Debug)]
pub struct PianoNote {
    pub sender_id: String,
    pub item_id: String,
    pub key_id: String,
    pub midi: u8,
    pub instrument: String,
    pub voice_mode: String,
    pub attack: u8,
    pub decay: u8,
    pub release: u8,
    pub brightness: u8,
    pub position: AudioPosition,
    pub emit_range: f32,
}
