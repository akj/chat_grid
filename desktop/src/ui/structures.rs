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

pub(super) fn descriptions(state: &SessionState) -> Vec<String> {
    adjacent(state)
        .into_iter()
        .map(|edge| {
            if let Some(door) = edge.door {
                format!(
                    "{}, {}, {}, {}",
                    browser::text(door, "title"),
                    edge.direction,
                    if door["isOpen"] == true {
                        "open"
                    } else {
                        "closed"
                    },
                    if door["isLocked"] == true {
                        "locked"
                    } else {
                        "unlocked"
                    }
                )
            } else {
                format!("{} {}", browser::text(edge.wall, "title"), edge.direction)
            }
        })
        .collect()
}

pub(super) fn coordinate_readout(state: &SessionState) -> Option<(String, bool)> {
    let location = browser::location_description(state)?;
    let edges = descriptions(state);
    let nearby = !edges.is_empty();
    Some((
        if nearby {
            format!("{location}. Structures: {}.", edges.join(", "))
        } else {
            format!("{location}.")
        },
        nearby,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn state() -> SessionState {
        SessionState {
            player: Some(chatgrid::session::Player {
                x: 3,
                y: 4,
                z: 40,
                ..Default::default()
            }),
            ..Default::default()
        }
    }
    #[test]
    fn c_reads_its_current_square_and_describes_adjacent_edges_in_compass_order() {
        let mut state = state();
        assert_eq!(
            coordinate_readout(&state),
            Some(("3, 4, 40.".into(), false))
        );
        state.structures.insert("north".into(),json!({"title":"Glass","floorZ":40,"startX":2,"startY":5,"orientation":"horizontal","length":3,"doors":[]}));
        state.structures.insert("west".into(),json!({"title":"Brick","floorZ":40,"startX":3,"startY":3,"orientation":"vertical","length":2,"doors":[]}));
        state.structures.insert("above".into(),json!({"title":"Above","floorZ":41,"startX":3,"startY":4,"orientation":"horizontal","length":1,"doors":[]}));
        assert_eq!(
            coordinate_readout(&state),
            Some((
                "3, 4, 40. Structures: Glass north, Brick west.".into(),
                true
            ))
        );
        state.player.as_mut().unwrap().x = 5;
        assert_eq!(
            coordinate_readout(&state),
            Some(("5, 4, 40.".into(), false))
        );
    }
    #[test]
    fn a_door_replaces_its_wall_description_and_keeps_public_open_and_lock_state() {
        let mut state = state();
        state.structures.insert("wall".into(),json!({"id":"wall","title":"Brick","floorZ":40,"startX":3,"startY":4,"orientation":"vertical","length":1,"doors":[{"id":"door","title":"Studio","offset":0,"isOpen":false,"isLocked":true}]}));
        assert_eq!(descriptions(&state), vec!["Studio, west, closed, locked"]);
        state.structures.get_mut("wall").unwrap()["doors"][0]["isOpen"] = json!(true);
        state.structures.get_mut("wall").unwrap()["doors"][0]["isLocked"] = json!(false);
        assert_eq!(descriptions(&state), vec!["Studio, west, open, unlocked"]);
        assert_eq!(
            browser::adjacent_doors(&state)[0].label,
            "Door west (Studio)"
        );
    }
}
