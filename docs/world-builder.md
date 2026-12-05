# World Builder And Structures

World Builder edits server-authoritative world geometry separately from runtime items. A wall run can contain doors along individual edges. A closed door inherits the current sound transmission and low-pass cutoff of its parent wall, including custom values. An open door allows sound through its edge. Both adjacent sides hear the opening and closing cues.

Platforms have a **Footsteps** property using the shared option controls. The server discovers nonempty Ogg sample folders under `client/public/sounds/steps/` at startup. Folder names identify sets and may contain letters, digits, underscores and hyphens. The shipped `default` folder contains the original eleven step samples. Add real sample folders before restarting the server and publishing the matching client assets. A saved choice whose folder is unavailable falls back to the default sound, and other platform properties remain editable.

**Travel time per square (ms)** controls walking on the platform. Enter any whole number from 100 to 1000. At the default of 200 ms, a held arrow moves five squares per second.

## Wall Runs

A wall lives on grid edges and does not consume either neighboring cell. Its canonical persisted geometry is a first unit-edge anchor (`startX`, `startY`, `floorZ`), horizontal or vertical orientation, and a positive unit-edge count (`length`). It also has a title, movement rule, sound-transmission value, height, preset id, and contact sound.

The server expands each run into canonical unit edges for collision checks. The editor reports the first and last occupied edge anchors inclusively: the last anchor is `start + length - 1` along the run axis, so a one-edge wall has matching start and end coordinates. This editor contract is deliberately distinct from the geometric boundary immediately after the final edge. Overlapping edges are rejected. Each wall edge needs a platform on at least one side. A door needs playable cells on both sides. Resizing changes one end of the complete run; editing only a middle portion requires splitting/replacing the wall in a later workflow.

Cardinal movement is rejected when its crossed edge has a movement-blocking wall. For a diagonal, the server considers both possible two-step routes around the shared corner and rejects the move when each route contains a blocking wall. This makes collision direction-independent while still allowing movement past a single wall endpoint. The browser client sends the intended step and presents the server's result.

## Presets

Wall presets are configured under `world.structure_presets` in `server/config.toml`. The shipped defaults are:

- `brick`: title `Brick`, height `40`, sound transmission `0`, movement blocked, contact sound `/sounds/wall.ogg`.
- `curtain`: title `Curtain`, height `40`, sound transmission `0.5`, movement allowed, contact sound `/sounds/curtain.ogg`.
- `glass`: title `Glass`, height `40`, sound transmission `0.35`, movement blocked, contact sound `/sounds/glass.ogg`.
- `fence`: title `Fence`, height `40`, sound transmission `0.7`, movement blocked, contact sound `/sounds/fence.ogg`.

Preset values are copied into each wall when it is created. Later preset edits therefore do not silently rewrite existing structures. Height is stored for future geometry but does not change ordinary floor movement while jumping and flying are deferred.

For same-floor positional audio, the client traces the center-to-center listener/source ray and multiplies every crossed wall's sound transmission into distance gain. This covers voice, radios, item emitters, elevator landing audio, footsteps, teleports, clocks, piano, and positional item-use sounds. Standard and HRTF modes use the same wall gain and low-pass filtering; turning does not change which walls the source-to-listener ray crosses. Exact diagonal corner checks consider walls on both sides of the corner, without counting a continuous wall twice. Three-dimensional hearing range and cabin connectivity govern LiveKit subscriptions; wall changes affect local gain without restarting or resubscribing continuous audio.

## Persistence And Authorization

Structures persist in `structures.json` beside the configured item state file. They are included in the initial welcome snapshot and broadcast as full upserts/removals when edited live.

The `world.structure.edit` permission gates every server mutation and World Builder visibility. It is granted by default to the built-in `editor` and `admin` roles. `Shift+W` opens World Builder, and the same menu flow is available through touch controls and the command palette.

Adding a wall selects its preset and the north, south, east, or west edge of the builder's current square, then opens that new wall in the same editor used for existing walls. Side is only a creation concept; orientation, inclusive start/end anchors, and perpendicular slide controls fully describe later placement. Type is a top-level wall action, while the properties submenu contains the detailed acoustic fields.

All users can press `C` to hear walls bordering their current square, including each wall's title and direction.

Hitting a blocking wall or crossing a passable wall plays its `contactSound` immediately for the mover. The server validates the attempted move and broadcasts the same sound positionally to other nearby users through the world-audio layer.

## Ambiances

World Builder's **Ambiances** list requires `world.structure.edit`. Its first entry, **Add ambiance**, creates a one-square ambiance at the builder's current position. The remaining entries list existing ambiances across all elevations. Creating or selecting an ambiance opens its editor with Type first.

Ambiances occupy inclusive rectangular areas on one floor. Each has a user-editable name, sound type, start/end X and Y coordinates, volume, and Fade distance. The default name is Ambiance, the default volume is 25 percent, and the default Fade distance is five squares. Regions may overlap and their loops play together. They do not block movement or occupy item slots.

The editor reuses list navigation, option selection, numeric controls, text entry, Space tooltips, and delete confirmation. Left/Right adjusts the selected edge or slides the whole region along the chosen axis. The server rejects resizing below one square or moving outside the grid. Volume and Fade distance can also be entered directly. Zero Fade distance makes the sound audible only inside the region.

Inside a region its sound is centered. Outside, the nearest point on the rectangle determines the sound direction; volume follows a strong squared fade to silence at the configured Fade distance. With the default five-square distance, one square outside plays at 64 percent of the configured volume, two squares at 36 percent, three squares at 16 percent, four squares at 4 percent, and five squares is silent. Gain and direction use the same 0.2-second smoothing as other positional sounds, including a fade to silence before an out-of-range loop is released. Ambiances use the World audio layer, master volume, shared standard/HRTF renderer, and wall/acoustic-zone transmission. The rectangles are lightly shaded on the visual grid.

The server discovers sound types from `client/public/sounds/ambiances/` at startup and sends their IDs, titles, and web URLs in the welcome catalog. The supplied types are City, Dark, Forest, Nighttime, Ocean, and Waterfall. Add supported audio files to that folder, deploy the client assets, and restart the server to expose new types; no client code list needs editing. Regions persist in `ambiances.json` beside the configured item state file. A missing sound file leaves the region editable but silent until a valid type is selected or the file is restored.

## Inclines

An incline is a straight walkable slope, such as stairs or a ramp, that joins a platform at one elevation to a platform at a higher one. World Builder's **Inclines** list requires `world.structure.edit`. **Add incline** opens an unsaved draft whose lower endpoint is the builder's square, running east (or west, when east would pass the coordinate limit) for 10 squares with a rise of 1 per square. Selecting an existing incline opens the same editor.

Each incline has a Name, a lower endpoint (Lower X, Lower Y and Lower elevation), an Uphill direction (north, east, south or west), a Length in whole squares from 1 to 1000, and a Rise per square from 0.1 to 100 in steps of 0.1. Platforms and inclines both have **Travel time per square (ms)**, from 100 ms (fastest) to 1000 ms (slowest), with a default of 200 ms. Climbing uses the incline’s own time starting with the first step. **Upper endpoint** is a read-only row calculated from those values. For example, 10 squares at 0.1 rise one elevation, and 20 squares at 2 rise 40. A draft may show a fractional upper elevation such as `15, 5, 1.5` while you adjust it.

**Create incline** checks that the upper endpoint reaches a whole elevation and that both endpoints stand on platforms at their elevations. Two inclines cannot start from the same endpoint in the same direction; crossing flights are allowed. Saved inclines edit live with the same checks, so a change that keeps both endpoints supported succeeds and any other change is rejected with the reason. Nobody may change the geometry of, or delete, an incline someone is standing on, but its name and travel time can be edited while occupied. Platform edits and checkpoint restores that would leave an endpoint without its platform are rejected.

Press `PageUp` to climb and `PageDown` to descend. Standing on a landing, `PageUp` steps onto the incline whose lower end is your square and `PageDown` onto the one whose upper end is your square; on the incline, they step uphill and downhill whichever way you face. If several flights go the requested way, use Q or E to face the announced compass direction and press the page key again. Arrows and WASD walk across the landing, including along the axis of the incline. On the incline, use the page keys to continue or reverse. The final step places you on the destination platform, free to walk in any direction. Your elevation is recalculated from the squares walked each time, so reversing gives the same heights on the same squares. Location readouts include tenths when needed.

Stepping onto either end of an incline announces it as an entrance with its direction, such as “West stairs, up east” at the bottom or “West stairs, down west” at the top. Entering an incline announces its name, and arriving at either end announces the landing platform instead of that incline's entrance; other inclines starting at the same square follow the landing. While on an incline, `C` reports the coordinates, any regions on its lower floor and the incline name. Walls belong to platforms, so the only walls an incline meets are on the edges where it joins its landings, on each landing's floor. Those walls block or are crossed as usual, and on the square next to a landing `C` reports them and a door there is announced and can be used. A one-square step joins its two landings with a single edge, so a wall or door on that edge, on either floor, applies from both landings. Elsewhere on an incline no walls, doors or floor items are within reach, and items can't be dropped or placed until you step off. Inclines use the default footsteps and never carry you onto a travelator. Ambiances play only at their own elevation, so a floor's ambiance fades out once a climb leaves that elevation and returns at a landing on that floor, as it does between elevator stops. Teleporting to someone on an incline takes you to its nearest endpoint.

Inclines persist in `inclines.json` beside the other world files and are included in world checkpoints. A player who disconnects on an incline returns at its nearest endpoint, and items carried on an incline are saved at that endpoint. The users list says “here” only for someone in the same place. It says “same square” for someone on a different surface at your square and exact height, such as where two ramps cross, and “directly above” or “directly below” for someone on a ramp over, or on the floor under, your square at the same whole-number elevation; at a different whole-number elevation it says “different floor”. Locate and the users list describe riders on the same incline by compass direction, horizontal distance and whether the other rider is uphill or downhill, even across whole elevations. A wide staircase made of parallel inclines with the same name announces its entrance once along its foot.
