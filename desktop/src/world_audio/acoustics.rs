//! The same unit-edge traversal used by the browser's wall acoustic presentation.

use super::{AudioPosition, SpatialMix};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AcousticWall {
    floor_z: f64,
    start_x: i64,
    start_y: i64,
    orientation: String,
    length: i64,
    sound_transmission: f32,
    occlusion_lowpass_hz: f32,
    #[serde(default)]
    doors: Vec<Door>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Door {
    offset: i64,
    is_open: bool,
}

impl AcousticWall {
    fn contains(&self, floor: f64, vertical: bool, x: i64, y: i64) -> bool {
        if self.floor_z != floor || (self.orientation == "vertical") != vertical {
            return false;
        }
        let offset = if vertical {
            if self.start_x != x {
                return false;
            }
            y - self.start_y
        } else {
            if self.start_y != y {
                return false;
            }
            x - self.start_x
        };
        offset >= 0
            && offset < self.length
            && !self
                .doors
                .iter()
                .any(|door| door.offset == offset && door.is_open)
    }
}

fn wall_at(
    walls: &[AcousticWall],
    z: f64,
    vertical: bool,
    x: i64,
    y: i64,
) -> Option<&AcousticWall> {
    walls
        .iter()
        .rev()
        .find(|wall| wall.contains(z, vertical, x, y))
}

fn apply(mix: &mut SpatialMix, wall: Option<&AcousticWall>, strength: f32) {
    if let Some(wall) = wall {
        mix.gain *= 1.0 - strength * (1.0 - wall.sound_transmission.clamp(0.0, 1.0));
        mix.lowpass_hz = mix.lowpass_hz.min(
            20_000.0 * (wall.occlusion_lowpass_hz.clamp(20.0, 20_000.0) / 20_000.0).powf(strength),
        );
    }
}

fn corner_side(
    vertical: Option<&AcousticWall>,
    horizontal: Option<&AcousticWall>,
    other_vertical: Option<&AcousticWall>,
    other_horizontal: Option<&AcousticWall>,
) -> SpatialMix {
    let closed = vertical.is_some() && horizontal.is_some();
    let mut mix = SpatialMix {
        output: super::OutputMode::Stereo,
        gain: 1.0,
        ..Default::default()
    };
    apply(
        &mut mix,
        vertical,
        if closed || other_vertical.is_some() {
            1.0
        } else {
            0.5
        },
    );
    apply(
        &mut mix,
        horizontal,
        if closed || other_horizontal.is_some() {
            1.0
        } else {
            0.5
        },
    );
    mix
}

pub(super) fn wall_mix(
    walls: &[AcousticWall],
    listener: &AudioPosition,
    source: &AudioPosition,
) -> SpatialMix {
    let mut mix = SpatialMix {
        output: super::OutputMode::Stereo,
        gain: 1.0,
        ..Default::default()
    };
    if listener.z != source.z {
        return mix;
    }
    let (mut x, mut y) = (
        (listener.x + 0.5).floor() as i64,
        (listener.y + 0.5).floor() as i64,
    );
    let (end_x, end_y) = (
        (source.x + 0.5).floor() as i64,
        (source.y + 0.5).floor() as i64,
    );
    let (dx, dy) = (end_x - x, end_y - y);
    let (sx, sy) = (dx.signum(), dy.signum());
    let (delta_x, delta_y) = (
        if dx == 0 {
            f64::INFINITY
        } else {
            1.0 / (dx.abs() as f64)
        },
        if dy == 0 {
            f64::INFINITY
        } else {
            1.0 / (dy.abs() as f64)
        },
    );
    let (mut next_x, mut next_y) = (delta_x / 2.0, delta_y / 2.0);
    while x != end_x || y != end_y {
        let corner = (next_x - next_y).abs() < 1e-10;
        if !corner && next_x < next_y {
            apply(
                &mut mix,
                wall_at(walls, listener.z, true, x + i64::from(sx > 0), y),
                1.0,
            );
            x += sx;
            next_x += delta_x;
        } else if !corner && next_y < next_x {
            apply(
                &mut mix,
                wall_at(walls, listener.z, false, x, y + i64::from(sy > 0)),
                1.0,
            );
            y += sy;
            next_y += delta_y;
        } else {
            let vertical = wall_at(walls, listener.z, true, x + i64::from(sx > 0), y);
            let horizontal = wall_at(walls, listener.z, false, x, y + i64::from(sy > 0));
            let other_vertical = wall_at(walls, listener.z, true, x + i64::from(sx > 0), y + sy);
            let other_horizontal = wall_at(walls, listener.z, false, x + sx, y + i64::from(sy > 0));
            let near = corner_side(vertical, horizontal, other_vertical, other_horizontal);
            let far = corner_side(other_vertical, other_horizontal, vertical, horizontal);
            mix.gain *= near.gain.min(far.gain);
            mix.lowpass_hz = mix.lowpass_hz.min(near.lowpass_hz).min(far.lowpass_hz);
            x += sx;
            y += sy;
            next_x += delta_x;
            next_y += delta_y;
        }
        if mix.gain <= 0.0 {
            break;
        }
    }
    mix
}
