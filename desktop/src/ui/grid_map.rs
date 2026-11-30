//! Bounded floor-map painting and pointer coordinates share the same square viewport.
use super::browser;
use chatgrid::session::SessionState;
use serde_json::Value;
use wxdragon::prelude::*;

const MAX_CELLS: u64 = 41;
type Bounds = (f64, f64, f64, f64);

#[derive(serde::Deserialize)]
struct Marker {
    rgb: [u8; 3],
    letter: String,
}

static ITEM_MARKERS: std::sync::LazyLock<std::collections::HashMap<String, Marker>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../client/src/render/itemMarkers.json"))
            .expect("valid shared item marker definitions")
    });

#[derive(Clone, Copy, Debug)]
struct Viewport {
    left: f64,
    bottom: f64,
    x: f64,
    y: f64,
    side: f64,
    cell: f64,
    cells: f64,
}

impl Viewport {
    fn new(state: &SessionState, width: i32, height: i32) -> Option<Self> {
        let player = state.player.as_ref()?;
        let side = f64::from(width.min(height));
        if side <= 0.0 {
            return None;
        }
        let cells = state
            .welcome
            .as_ref()
            .and_then(|welcome| welcome["worldConfig"]["gridSize"].as_u64())
            .filter(|size| *size > 0)
            .unwrap_or(MAX_CELLS)
            .min(MAX_CELLS) as f64;
        let mut extent: Option<Bounds> = None;
        for platform in state.platforms.values().filter(|p| floor(p, "z", player.z)) {
            let (Some(x), Some(y), Some(end_x), Some(end_y)) = (
                number(platform, "startX"),
                number(platform, "startY"),
                number(platform, "endX"),
                number(platform, "endY"),
            ) else {
                continue;
            };
            if end_x < x || end_y < y {
                continue;
            }
            extent = Some(match extent {
                Some((min_x, min_y, max_x, max_y)) => (
                    min_x.min(x),
                    min_y.min(y),
                    max_x.max(end_x),
                    max_y.max(end_y),
                ),
                None => (x, y, end_x, end_y),
            });
        }
        let origin = |position: f64, bounds: Option<(f64, f64)>| {
            bounds.map_or(0.0, |(min, max)| {
                min.max((position - cells / 2.0).floor().min(max - cells + 1.0))
            })
        };
        Some(Self {
            left: origin(f64::from(player.x), extent.map(|p| (p.0, p.2))),
            bottom: origin(f64::from(player.y), extent.map(|p| (p.1, p.3))),
            x: (f64::from(width) - side) / 2.0,
            y: (f64::from(height) - side) / 2.0,
            side,
            cell: side / cells,
            cells,
        })
    }

    fn cell_at(self, x: i32, y: i32) -> Option<(i32, i32)> {
        let x = f64::from(x) - self.x;
        let y = f64::from(y) - self.y;
        if x < 0.0 || y < 0.0 || x >= self.side || y >= self.side {
            return None;
        }
        let world_x = self.left + (x / self.cell).floor();
        let world_y = self.bottom + self.cells - 1.0 - (y / self.cell).floor();
        if world_x < f64::from(i32::MIN)
            || world_x > f64::from(i32::MAX)
            || world_y < f64::from(i32::MIN)
            || world_y > f64::from(i32::MAX)
        {
            return None;
        }
        Some((world_x as i32, world_y as i32))
    }

    fn point(self, x: f64, y: f64) -> (i32, i32) {
        (
            (self.x + (x - self.left) * self.cell).round() as i32,
            (self.y + self.side - (y - self.bottom) * self.cell).round() as i32,
        )
    }

    /// Inclusive world cells are clipped before conversion to bounded device coordinates.
    fn rectangle(self, (x, y, end_x, end_y): Bounds) -> Option<(i32, i32, i32, i32)> {
        if end_x < x || end_y < y {
            return None;
        }
        let left = x.max(self.left);
        let bottom = y.max(self.bottom);
        let right = (end_x + 1.0).min(self.left + self.cells);
        let top = (end_y + 1.0).min(self.bottom + self.cells);
        if right <= left || top <= bottom {
            return None;
        }
        let (x, y) = self.point(left, top);
        let (right, bottom) = self.point(right, bottom);
        Some((x, y, (right - x).max(1), (bottom - y).max(1)))
    }
}

fn number(value: &Value, key: &str) -> Option<f64> {
    value[key].as_f64().filter(|value| value.is_finite())
}
fn floor(value: &Value, key: &str, z: i32) -> bool {
    value[key].as_i64() == Some(i64::from(z))
}
fn bounds(value: &Value) -> Option<Bounds> {
    Some((
        number(value, "startX")?,
        number(value, "startY")?,
        number(value, "endX")?,
        number(value, "endY")?,
    ))
}
fn fill(dc: &AutoBufferedPaintDC, view: Viewport, bounds: Bounds, color: Colour) {
    if let Some((x, y, width, height)) = view.rectangle(bounds) {
        dc.set_pen(color, 1, PenStyle::Solid);
        dc.set_brush(color, BrushStyle::Solid);
        dc.draw_rectangle(x, y, width, height);
    }
}
fn item_shapes(item: &Value) -> Vec<Bounds> {
    let (Some(x), Some(y)) = (number(item, "x"), number(item, "y")) else {
        return vec![];
    };
    if ["endX", "endY", "endZ"]
        .iter()
        .any(|key| !item[*key].is_null())
    {
        return vec![(
            x,
            y,
            number(item, "endX").unwrap_or(x),
            number(item, "endY").unwrap_or(y),
        )];
    }
    match item["occupiedOffsets"].as_array() {
        Some(offsets) => offsets
            .iter()
            .filter_map(|offset| {
                let x = x + number(offset, "x")?;
                let y = y + number(offset, "y")?;
                Some((x, y, x, y))
            })
            .collect(),
        None => vec![(x, y, x, y)],
    }
}
fn object(dc: &AutoBufferedPaintDC, view: Viewport, x: f64, y: f64, color: Colour, name: &str) {
    if view.rectangle((x, y, x, y)).is_none() {
        return;
    }
    fill(dc, view, (x, y, x, y), color);
    let (px, py) = view.point(x + 0.5, y + 1.0);
    let (width, height) = dc.get_text_extent(name);
    dc.set_text_foreground(Colour::rgb(255, 255, 255));
    dc.draw_text(name, px - width / 2, py - height - 3);
}

/// Paint only the player's current floor; this view never changes authoritative world state.
pub(super) fn draw(panel: Panel, state: &SessionState) {
    let dc = AutoBufferedPaintDC::new(&panel);
    dc.set_background(Colour::rgb(15, 23, 42));
    dc.clear();
    let size = panel.get_client_size();
    let Some(view) = Viewport::new(state, size.width, size.height) else {
        return;
    };
    let Some(player) = &state.player else {
        return;
    };
    dc.set_clipping_region(
        view.x.round() as i32,
        view.y.round() as i32,
        view.side as i32,
        view.side as i32,
    );
    let font = Font::builder()
        .with_point_size(8)
        .with_family(FontFamily::Modern)
        .build();
    if let Some(font) = font {
        dc.set_font(&font);
    }
    for platform in state.platforms.values().filter(|p| floor(p, "z", player.z)) {
        if let Some(bounds) = bounds(platform) {
            fill(&dc, view, bounds, Colour::rgb(30, 41, 59));
        }
    }
    for ambiance in state
        .ambiances
        .values()
        .filter(|a| floor(a, "floorZ", player.z))
    {
        // Blend the web's translucent teal with the normal platform background.
        if let Some(bounds) = bounds(ambiance) {
            fill(&dc, view, bounds, Colour::rgb(32, 62, 75));
        }
    }
    for belt in state
        .travelators
        .values()
        .filter(|b| floor(b, "floorZ", player.z))
    {
        let Some((x, y, end_x, end_y)) = bounds(belt) else {
            continue;
        };
        fill(
            &dc,
            view,
            (x.min(end_x), y.min(end_y), x.max(end_x), y.max(end_y)),
            Colour::rgb(54, 84, 120),
        );
        if view.rectangle((x, y, x, y)).is_some() {
            let arrow = if x == end_x {
                if end_y > y { "\u{2191}" } else { "\u{2193}" }
            } else if end_x > x {
                "\u{2192}"
            } else {
                "\u{2190}"
            };
            let (px, py) = view.point(x + 0.1, y + 0.9);
            dc.set_text_foreground(Colour::rgb(255, 255, 255));
            dc.draw_text(arrow, px, py);
        }
    }
    dc.set_pen(Colour::rgb(55, 65, 81), 1, PenStyle::Solid);
    for index in 0..=view.cells as i32 {
        let (x, _) = view.point(view.left + f64::from(index), view.bottom);
        let (_, y) = view.point(view.left, view.bottom + f64::from(index));
        dc.draw_line(
            x,
            view.y.round() as i32,
            x,
            (view.y + view.side).round() as i32,
        );
        dc.draw_line(
            view.x.round() as i32,
            y,
            (view.x + view.side).round() as i32,
            y,
        );
    }
    for wall in state
        .structures
        .values()
        .filter(|w| floor(w, "floorZ", player.z))
    {
        let (Some(x), Some(y), Some(length)) = (
            number(wall, "startX"),
            number(wall, "startY"),
            number(wall, "length"),
        ) else {
            continue;
        };
        let horizontal = wall["orientation"] == "horizontal";
        let start = if horizontal { x } else { y };
        let origin = if horizontal { view.left } else { view.bottom };
        let first = (origin - start).floor().max(0.0).min(length.max(0.0)) as i64;
        let last = (origin + view.cells - start)
            .ceil()
            .max(0.0)
            .min(length.max(0.0)) as i64;
        for offset in first..last {
            let door = wall["doors"].as_array().and_then(|doors| {
                doors
                    .iter()
                    .find(|door| door["offset"].as_i64() == Some(offset))
            });
            let open = door.is_some_and(|door| door["isOpen"] == true);
            let color = if door.is_some() {
                if open {
                    Colour::rgb(52, 211, 153)
                } else {
                    Colour::rgb(245, 158, 11)
                }
            } else {
                Colour::rgb(243, 244, 246)
            };
            let x = x + if horizontal { offset as f64 } else { 0.0 };
            let y = y + if horizontal { 0.0 } else { offset as f64 };
            let span = if open { 0.22 } else { 1.0 };
            let (px, py) = view.point(x, y);
            let (end_x, end_y) = view.point(
                x + if horizontal { span } else { 0.0 },
                y + if horizontal { 0.0 } else { span },
            );
            dc.set_pen(
                color,
                (view.cell * 0.12).round().max(2.0) as i32,
                PenStyle::Solid,
            );
            dc.draw_line(px, py, end_x, end_y);
        }
    }
    for peer in state.users.values().filter(|p| floor(p, "z", player.z)) {
        if let (Some(x), Some(y)) = (number(peer, "x"), number(peer, "y")) {
            object(
                &dc,
                view,
                x,
                y,
                Colour::rgb(248, 113, 113),
                peer["nickname"].as_str().unwrap_or_default(),
            );
        }
    }
    for item in state
        .items
        .values()
        .filter(|item| browser::item_on_floor(item, player.z))
    {
        let marker = ITEM_MARKERS
            .get(item["type"].as_str().unwrap_or_default())
            .unwrap_or_else(|| &ITEM_MARKERS["default"]);
        let [red, green, blue] = marker.rgb;
        let color = Colour::rgb(red, green, blue);
        let letter = &marker.letter;
        for shape in item_shapes(item) {
            if view.rectangle(shape).is_none() {
                continue;
            }
            fill(&dc, view, shape, color);
            let (x, y) = view.point(shape.0 + 0.5, shape.1 + 1.0);
            let (width, _) = dc.get_text_extent(letter);
            dc.set_text_foreground(Colour::rgb(17, 24, 39));
            dc.draw_text(letter, x - width / 2, y + 1);
        }
    }
    object(
        &dc,
        view,
        f64::from(player.x),
        f64::from(player.y),
        Colour::rgb(52, 211, 153),
        &player.nickname,
    );
}

/// Resolve client pixels through the exact viewport used for painting; letterbox pixels are empty.
pub(super) fn cell_at(panel: Panel, state: &SessionState, x: i32, y: i32) -> Option<(i32, i32)> {
    let size = panel.get_client_size();
    Viewport::new(state, size.width, size.height)?.cell_at(x, y)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn state() -> SessionState {
        let mut state = SessionState::default();
        state.apply(&json!({"type":"welcome","player":{"id":"me","nickname":"Me","x":0,"y":0,"z":40,"facingDeg":0,"acousticZoneId":"floor:40"},"platforms":[{"id":"p","startX":-12,"endX":28,"startY":-20,"endY":20,"z":40}]})).unwrap();
        state
    }
    #[test]
    fn negative_coordinates_top_bottom_and_exclusive_edges_match_painting() {
        let view = Viewport::new(&state(), 410, 410).unwrap();
        assert_eq!(view.cell_at(0, 0), Some((-12, 20)));
        assert_eq!(view.cell_at(409, 409), Some((28, -20)));
        assert_eq!(view.cell_at(10, 10), Some((-11, 19)));
        for (x, y) in [(-1, 0), (0, -1), (410, 0), (0, 410)] {
            assert_eq!(view.cell_at(x, y), None);
        }
        assert_eq!(
            view.rectangle((-12.0, -20.0, 28.0, 20.0)),
            Some((0, 0, 410, 410))
        );
        assert_eq!(
            view.rectangle((-100.0, -100.0, 100.0, 100.0)),
            Some((0, 0, 410, 410))
        );
    }
    #[test]
    fn letterbox_and_expanded_platform_follow_the_same_clamped_origin() {
        let mut state = state();
        let view = Viewport::new(&state, 510, 410).unwrap();
        assert_eq!(view.cell_at(49, 0), None);
        assert_eq!(view.cell_at(50, 0), Some((-12, 20)));
        assert_eq!(view.cell_at(459, 409), Some((28, -20)));
        assert_eq!(view.cell_at(460, 0), None);
        state.platforms.get_mut("p").unwrap()["startX"] = json!(-100);
        state.platforms.get_mut("p").unwrap()["endX"] = json!(100);
        state.player.as_mut().unwrap().x = 90;
        assert_eq!(Viewport::new(&state, 410, 410).unwrap().left, 60.0);
        state.player.as_mut().unwrap().x = -90;
        assert_eq!(Viewport::new(&state, 410, 410).unwrap().left, -100.0);
        assert!(Viewport::new(&state, 0, 410).is_none());
        assert!(Viewport::new(&SessionState::default(), 410, 410).is_none());
    }
    #[test]
    fn small_server_grid_uses_its_reported_view_size() {
        let mut state = state();
        state.welcome.as_mut().unwrap()["worldConfig"] = json!({"gridSize":5});
        let view = Viewport::new(&state, 50, 50).unwrap();
        assert_eq!(view.cell_at(0, 0), Some((-3, 1)));
        assert_eq!(view.cell_at(49, 49), Some((1, -3)));
    }
    #[test]
    fn rectangular_volume_and_offset_items_keep_their_full_geometry() {
        assert_eq!(
            item_shapes(
                &json!({"x":-2,"y":3,"endX":1,"endY":5,"endZ":8,"occupiedOffsets":[{"x":99,"y":99}]})
            ),
            vec![(-2.0, 3.0, 1.0, 5.0)]
        );
        assert_eq!(
            item_shapes(&json!({"x":2,"y":3,"occupiedOffsets":[{"x":0,"y":0},{"x":1,"y":0}]})),
            vec![(2.0, 3.0, 2.0, 3.0), (3.0, 3.0, 3.0, 3.0)]
        );
        assert_eq!(
            item_shapes(&json!({"x":2,"y":3})),
            vec![(2.0, 3.0, 2.0, 3.0)]
        );
    }
}
