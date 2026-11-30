//! Present the server's nearest discovery result using the same readout as C.
use super::{App, browser};
use crate::sound::UiCue;
use chatgrid::world_audio::AudioPosition;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Target {
    id: String,
    x: i32,
    y: i32,
    z: i32,
}

impl App {
    pub(super) fn locate_result(&mut self, packet: &Value) {
        let item = packet["kind"] == "item";
        let Some(player) = &self.state.player else {
            return;
        };
        let found = serde_json::from_value::<Target>(packet["target"].clone())
            .ok()
            .and_then(|target| {
                let label = if item {
                    let object = self.state.items.get(&target.id)?;
                    let definition = browser::item_type(&self.state, object);
                    let kind = definition
                        .and_then(|d| d["label"].as_str())
                        .unwrap_or_else(|| browser::text(object, "type"));
                    format!("{} ({kind})", browser::text(object, "title"))
                } else {
                    browser::text(self.state.users.get(&target.id)?, "nickname").to_owned()
                };
                Some((target, label))
            });
        let Some((target, label)) = found else {
            self.say(
                if item {
                    "No items to locate."
                } else {
                    "No users to locate."
                },
                true,
            );
            self.ui_cue(UiCue::Cancel);
            return;
        };
        let mut position = AudioPosition::from(player);
        position.x = target.x.into();
        position.y = target.y.into();
        position.z = target.z.into();
        if self.preferences.sounds_enabled
            && let Some(audio) = &self.sounds
        {
            audio.play_locate(position);
        }
        let direction = distance_direction(
            f64::from(target.x) - f64::from(player.x),
            f64::from(target.y) - f64::from(player.y),
        );
        let place = browser::location_at(&self.state, target.x, target.y, target.z);
        let titles: Vec<_> = self
            .state
            .items
            .values()
            .filter(|i| !item && i["carrierId"] == target.id)
            .filter_map(|i| i["title"].as_str())
            .collect();
        let carrying = match titles.as_slice() {
            [] => String::new(),
            [one] => format!(", carrying {one}"),
            [first, last] => format!(", carrying {first} and {last}"),
            [rest @ .., last] => format!(", carrying {}, and {last}", rest.join(", ")),
        };
        self.say(&format!("{label}, {direction}, {place}{carrying}"), true);
    }
}

fn distance_direction(dx: f64, dy: f64) -> String {
    let distance = dx.hypot(dy).round();
    let direction = if dx == 0.0 && dy == 0.0 {
        return "here".into();
    } else if dx == 0.0 {
        if dy > 0.0 {
            "directly north"
        } else {
            "directly south"
        }
    } else if dy == 0.0 {
        if dx > 0.0 {
            "directly east"
        } else {
            "directly west"
        }
    } else {
        let octant = (dy.atan2(dx) / std::f64::consts::FRAC_PI_4).round() as i32;
        [
            "east",
            "northeast",
            "north",
            "northwest",
            "west",
            "southwest",
            "south",
            "southeast",
        ][octant.rem_euclid(8) as usize]
    };
    let unit = if distance == 1.0 { "square" } else { "squares" };
    format!("{distance} {unit} {direction}")
}

#[cfg(test)]
mod tests {
    use super::distance_direction;

    #[test]
    fn locator_uses_compass_octants_and_rounded_grid_distance() {
        assert_eq!(distance_direction(0.0, 0.0), "here");
        assert_eq!(distance_direction(-1.0, 0.0), "1 square directly west");
        assert_eq!(distance_direction(0.0, 3.0), "3 squares directly north");
        assert_eq!(distance_direction(3.0, -4.0), "5 squares southeast");
    }
}
