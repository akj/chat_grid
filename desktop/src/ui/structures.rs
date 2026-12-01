//! Read-only unit-edge presentation shared by C and nearby-door interaction.
use super::browser;
use chatgrid::session::SessionState;
use serde_json::Value;

pub(super) struct Adjacent<'a> {
    pub wall: &'a Value,
    pub door: Option<&'a Value>,
    pub direction: &'static str,
}

pub(super) fn adjacent(state: &SessionState) -> Vec<Adjacent<'_>> {
    let Some(player) = &state.player else {
        return vec![];
    };
    let (x, y, z) = (
        i64::from(player.x),
        i64::from(player.y),
        i64::from(player.z),
    );
    [
        ("north", true, x, y + 1),
        ("south", true, x, y),
        ("east", false, x + 1, y),
        ("west", false, x, y),
    ]
    .into_iter()
    .filter_map(|(direction, horizontal, line_x, line_y)| {
        state.structures.values().find_map(|wall| {
            if wall["floorZ"].as_i64() != Some(z)
                || (wall["orientation"] == "horizontal") != horizontal
            {
                return None;
            }
            let (start_x, start_y, length) = (
                wall["startX"].as_i64()?,
                wall["startY"].as_i64()?,
                wall["length"].as_i64()?,
            );
            let offset = if horizontal {
                if start_y != line_y {
                    return None;
                }
                line_x - start_x
            } else {
                if start_x != line_x {
                    return None;
                }
                line_y - start_y
            };
            if offset < 0 || offset >= length {
                return None;
            }
            let door = wall["doors"].as_array().and_then(|doors| {
                doors
                    .iter()
                    .find(|door| door["offset"].as_i64() == Some(offset))
            });
            Some(Adjacent {
                wall,
                door,
                direction,
            })
        })
    })
    .collect()
}
