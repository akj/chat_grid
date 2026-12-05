# Item Schema

## Independent duplication

The server accepts an item_duplicate request naming a ground item anywhere in the world or an item held by the caller. It creates a new caller-owned item at the caller's position from the source's current saved properties and copies a piano's saved song to a fresh song ID. Each copy starts at revision 1 with fresh audit fields and no carrier or active runtime state. The item.create permission, ownership quota, placement checks and shared item creation/deletion budget apply. The source may belong to another user.

## World Item (server-authoritative)

Runtime snapshots carry ordered `inspectFields` and `editorFields`. Each editor row carries the current value and its display text. These projections are rebuilt from the saved item and its current state. A map action query supplies `position: [x, y, z]`. Its reply contains `itemOrder` and actions for the matching targets.

A drop intent identifies the carried item. The grid translates its anchor and endpoints to the carrier's confirmed square and checks that the entire footprint fits. Item lists and list teleports use the same occupied cells and elevator stops. Teleport landing additionally requires a platform that permits arrival.

The optional integer fields `endX`, `endY` and `endZ` give compact inclusive per-instance bounds from `x`, `y` and `z`. An omitted endpoint equals its matching starting coordinate, preserving old point items. Widget edits send `width`, `depth`, or `height` as fields in `item_update.fieldEdit`. Each is a count of cells, including the anchor. The server converts each size to an inclusive endpoint (`start + size - 1`), validates span and platform support, and commits the whole change atomically. Sizes are derived from the stored bounds when the widget is displayed. Every current non-widget type retains its fixed catalog footprint. Fields persist through the shared live-world/checkpoint item serializer. Carrying saves use a supported resting location so a restart cannot strand a wide item at a narrow edge.

```json
{
  "id": "string",
  "type": "radio_station | dice | wheel | clock | widget | piano | elevator | teleporter | sign | whiteboard",
  "title": "string",
  "x": 0,
  "y": 0,
  "z": 0,
  "createdBy": "user-id",
  "createdByName": "username",
  "updatedBy": "user-id",
  "updatedByName": "username",
  "createdAt": 1735689600000,
  "updatedAt": 1735689600000,
  "version": 1,
  "capabilities": ["editable", "carryable", "deletable", "usable"],
  "useSound": "sounds/roll.ogg",
  "emitSound": "sounds/clock.ogg",
  "params": {},
  "carrierId": null,
  "occupiedOffsets": [{"x": 0, "y": 0}]
}
```

- `useSound`: optional one-shot sound defined by the item type. Ordinary items play it on successful use. Whiteboards play it when someone adds or replaces a message.
- Top-level `emitSound` is the type default. Types with shared emitter controls support an editable, persisted `params.emitSound` override. Empty text, `none`, and `off` disable playback.
- `capabilities`, `useSound`, and `emitSound` are derived from global item-type definitions at runtime (not stored per-instance in persisted state).
- `carrierId`: carrying connection ID or `null` when on the grid. Several items may reference one carrier, up to the server’s `items.max_carried_items` limit (default `2`). Carrying is separate from ownership and is cleared on disconnect/restart.
- Handing an item updates `carrierId`, position, update audit fields, and version without changing ownership. The server checks range, floor, online status, carrying capacity, and pickup permissions both when listing recipients and when handing it over. Ownership transfer applies to ground items anywhere in the world and items held by the sender. It leaves position and carrier unchanged. The recipient’s ownership quota applies independently of how many items they carry or where they are.
- `createdBy` / `updatedBy` are stable user IDs. `item_add` is rejected once the user owns `items.max_items_per_user` items by `createdBy` (default `500`).
- `createdByName` / `updatedByName` are display-name snapshots used for inspect/readout text.
- `useCooldownMs`: global per item type (`radio_station=1000`, `dice=1000`, `wheel=4000`, `clock=1000`, `widget=1000`, `piano=1000`), not per-instance editable.
- `emitRange`: global spatial range default per item type (`radio_station=10`, `dice=15`, `wheel=15`, `clock=10`, `widget=15`, `piano=15`).
  - `radio_station` can override this per instance via `params.emitRange` (`5..20`).
- `directional`: global directional attenuation flag per item type (`radio_station=true`, others `false`). Types with shared emitter controls can override it per instance via `params.directional`.
- `z`: authoritative floor height. Ordinary items use `0` or `40`.
- `occupiedOffsets`: server-owned horizontal footprint relative to the item anchor. Elevators and existing items use one cell; the footprint model remains available for future larger objects.

## Persisted Item State (`server/runtime/items.json`)

```json
{
  "id": "string",
  "type": "radio_station | dice | wheel | clock | widget | piano | elevator | teleporter | sign | whiteboard",
  "title": "string",
  "x": 0,
  "y": 0,
  "z": 0,
  "createdBy": "user-id",
  "createdByName": "username",
  "updatedBy": "user-id",
  "updatedByName": "username",
  "createdAt": 1735689600000,
  "updatedAt": 1735689600000,
  "version": 1,
  "params": {},
  "carrierId": null
}
```

- Persisted state stores only instance data.
- Global/type-level properties are loaded from server registry in `server/app/item_catalog.py`.
- Footprints are derived from the item type when state loads and are not duplicated in persisted state.
- Per-type use/update validation and message behavior are implemented in per-item modules under `server/app/items/types/*/definition.py`, `validator.py`, and `actions.py`, discovered via plugins in `server/app/items/types/*/plugin.py`.
- Client-side add/edit metadata is consumed from `welcome.uiDefinitions` via `client/src/items/itemRegistry.ts` (no local fallback definitions).
- End-to-end add-item template: `docs/item-type-template.md`.

## Type Params

### Signs and whiteboards

The whiteboard's `useSound` is `sounds/whiteboard.ogg`. The server plays it once after accepting an addition or replacement. Opening the reader or editor, erasing a message, and rejected writes do not play it.

Signs store their text in `params.text`, initially an empty string, with a 1,000-character maximum. Whiteboards store an ordered `params.entries` list, initially empty. Each entry has a stable `id` and nonblank `text` of at most 255 characters. The server assigns the ID on append and erases by ID so concurrent changes cannot shift an erasure to another message. A board holds at most 20 entries.

### Shared emitter params (all types except `radio_station`, `sign`, and `whiteboard`)

The server composes these defaults and controls into eligible plugins: `emitSound` (type default: clock ticking, teleporter whirr, or empty), `emitVolume=100`, `emitRange` (type default), `emitSoundSpeed=50`, `emitSoundTempo=50`, `emitInitialDelay=0`, `emitLoopDelay=0`, `emitEffect="off"`, `emitEffectValue=50`, `directional` (type default), and `facing=0`. Authored type defaults take precedence. Loading saved items fills missing parameters from the current type defaults; explicit saved values, including empty sounds and zero volume, take precedence. Changing volume does not clear the sound.

Standard validation uses range `1..20`, volume `0..100`, speed/tempo `0..100` (50 normal), delays `0..300` seconds, effect amount `0..100`, and effects `reverb | echo | flanger | high_pass | low_pass | off`. Existing type restrictions still apply, such as piano range `5..20`. Sound references accept filenames under `sounds/` or full URLs.

Metadata hides dependent controls with `visibleWhen: {"emitSound": "!"}`. Facing also requires `directional=true`; effect amount also requires `emitEffect != off`. Disabling a sound preserves its stored settings. Piano range remains visible without an emitted sound because it also controls notes. Widget range remains visible because it applies to use sounds as well as emitted sounds. Radio keeps only its existing stream controls.

### `teleporter`

```json
{
  "destination": "0, 0, 0",
  "emitSound": "/sounds/whirr.ogg",
  "emitRange": 5
}
```

- `destination`: text containing exactly three integers, normalized to `x, y, z`; maximum 100 characters. When editing the destination and before use, the server checks that its platform permits teleport arrivals.
- The normal `title` field provides its editable name. Its own `x`, `y`, and `z` locate the device; they are separate from its destination.
- Capabilities: `editable`, `deletable`, `usable`. Cooldown: 1000 ms. No persistent per-item runtime state or custom client behavior is required.

### `radio_station`

```json
{
  "streamUrl": "",
  "enabled": true,
  "mediaChannel": "stereo",
  "mediaVolume": 50,
  "mediaEffect": "off",
  "mediaEffectValue": 50,
  "stationName": "",
  "nowPlaying": "",
  "facing": 0,
  "emitRange": 10
}
```

- `streamUrl`: string, empty allowed until configured.
- `enabled`: boolean on/off flag.
  - UI behavior: in property menu, `Enter` toggles on/off directly.
- `mediaVolume`: integer, range `0-100`, default `50`.
- `mediaChannel`: one of `stereo | mono | left | right`, default `stereo`.
- `mediaEffect`: one of `reverb | echo | flanger | high_pass | low_pass | off`, default `off`.
- `mediaEffectValue`: number, range `0-100`, precision `0.1`.
- UI visibility: `mediaEffectValue` is shown only when `mediaEffect != off` (`visibleWhen: {"mediaEffect": "!off"}`).
- `stationName`: server-managed station label derived from ICY metadata when available.
- `nowPlaying`: server-managed stream title derived from ICY metadata when available.
- `facing`: number, range `0-360`, step `1` (used when `directional=true`).
- UI visibility: `facing` is shown only when `directional=true` (`visibleWhen` metadata).
- `emitRange`: integer, range `5-20`, default `10`.

### `dice`

```json
{
  "sides": 6,
  "number": 2
}
```

- `sides`: integer, range `1-100`.
- `number`: integer, range `1-100`.

### `wheel`

```json
{
  "spaces": "yes, no"
}
```

- `spaces`: comma-delimited string of values.
- Server validation:
  - must include at least 1 value
  - max 100 values
  - each value max 80 chars

### `clock`

```json
{
  "timeZone": "America/Detroit",
  "use24Hour": false,
  "topOfHourAnnounce": true,
  "alarmEnabled": false,
  "alarmTime": "12:00 AM"
}
```

- `timeZone`: one of the representative IANA zones in `CLOCK_TIME_ZONE_OPTIONS`, including zones with distinct daylight-saving schedules.
  The concise menu covers every modern standard UTC offset globally and at least one
  city or region for each standard offset used within Africa, Asia, Europe, North
  America, South America, and Australia/Oceania. Antarctica is represented by its
  research-station zones. `Etc/GMT+12` covers UTC−12 because that offset has no
  inhabited representative city. Daylight-saving changes are supplied by each IANA
  zone rather than listed as separate offsets.
- `use24Hour`: boolean (or `on/off` in updates), default `false`.
- `topOfHourAnnounce`: boolean (or `on/off` in updates), default `true`.
- `alarmEnabled`: boolean (or `on/off` in updates), default `false`.
- `alarmTime`: default `12:00 AM`; accepts `HH:MM` (24-hour mode) or `H:MM AM/PM` (12-hour mode).
- UI visibility: `alarmTime` is shown only when `alarmEnabled=true` (`visibleWhen` metadata).
- Global defaults: `useSound=none`, `emitSound=sounds/clock.ogg`.
- Clock speech announcement audio is emitted via `item_clock_announce` packets using `/sounds/clock/el640/*.ogg`.

### `widget`

```json
{
  "enabled": true,
  "directional": false,
  "facing": 0,
  "emitRange": 15,
  "emitVolume": 100,
  "emitSoundSpeed": 50,
  "emitSoundTempo": 50,
  "emitInitialDelay": 0,
  "emitLoopDelay": 0,
  "emitEffect": "off",
  "emitEffectValue": 50,
  "useSound": "",
  "emitSound": ""
}
```

- `enabled`: boolean (or `on/off` in updates), default `true`.
- `directional`: boolean (or `on/off` in updates), default `false`.
- `facing`: number, range `0-360`, step `1`.
- UI visibility: `facing` is shown only when `directional=true` (`visibleWhen` metadata).
- `emitRange`: integer, range `1-20`, default `15`.
- `emitVolume`: integer, range `0-100`, default `100`.
- `emitSoundSpeed`: integer, range `0-100`, default `50`; controls emitted sound speed/pitch (`0=0.5x`, `50=1.0x`, `100=2.0x`).
- `emitSoundTempo`: integer, range `0-100`, default `50`; controls emitted sound tempo (`0=0.5x`, `50=1.0x`, `100=2.0x`).
- `emitInitialDelay`: number, range `0-300`, precision `0.1`, default `0`; delay in seconds before emitted audio starts after enable.
- `emitLoopDelay`: number, range `0-300`, precision `0.1`, default `0`; delay in seconds between each emitted playback.
- `emitEffect`: one of `reverb | echo | flanger | high_pass | low_pass | off`, default `off`.
- `emitEffectValue`: number, range `0-100`, precision `0.1`, default `50`.
- `useSound`: empty, filename (assumed under `sounds/`), or full URL.
- `emitSound`: empty, filename (assumed under `sounds/`), or full URL.

### `piano`

```json
{
  "instrument": "piano",
  "voiceMode": "poly",
  "octave": 0,
  "attack": 15,
  "decay": 45,
  "release": 35,
  "brightness": 55,
  "emitRange": 15
}
```

- `instrument`: one of
  `piano | electric_piano | guitar | organ | bass | violin | synth_lead | brass | nintendo | drum_kit`.
- `voiceMode`: one of `poly | mono`.
- `octave`: integer, range `-2..2` (default `0`; bass defaults to `-1`).
- Selecting a new instrument resets `voiceMode`/`octave`/`attack`/`decay`/`release`/`brightness` to that instrument's defaults.
- `attack`: integer, range `0-100`, default `15`.
- `decay`: integer, range `0-100`, default `45`.
- `release`: integer, range `0-100`, default `35`.
- `brightness`: integer, range `0-100`, default `55`.
- `emitRange`: integer, range `5-20`, default `15`.
- `songId`: server-managed song reference used for piano demo/playback content.
- Piano sound uses the live item coordinates and acoustic zone throughout notes and release tails. HRTF is a listener preference, not an item parameter.
- Recorded/demo song payload is stored in server song registry (`runtime/piano_songs.json`) using compact format:
  - `meta`: shared synth parameters
  - `keys`: keyId dictionary
  - `states`: parameter-state dictionary (for mid-song instrument/param changes)
  - `events`: `[t, keyIndex, midi, on, stateIndex]`

### `elevator`

```json
{
  "floorZs": [0, 40],
  "currentZ": 0,
  "targetZ": null,
  "requestedZs": [],
  "state": "idle",
  "doorOpen": false,
  "doorOpenSeconds": 5,
  "speed": 10,
  "directional": false,
  "facing": 0,
  "emitRange": 15,
  "emitVolume": 100,
  "emitSoundSpeed": 50,
  "emitSoundTempo": 50,
  "emitInitialDelay": 0,
  "emitLoopDelay": 0,
  "emitEffect": "off",
  "emitEffectValue": 50,
  "emitSound": ""
}
```

- Stops (`floorZs`), `speed`, `doorOpenSeconds`, the display title and standard emitter properties are editable. The server owns the current stop, target, request queue and door fields. Stop lists use comma-delimited signed integers in the editor and an ascending integer array in persisted parameters.
- Each elevator is an independent object; more than one may be placed.
- The shaft occupies its anchor X/Y at every configured stop. At least one stop must have a platform at that cell. Other stops may open into air.
- Runtime `state` is one of `idle`, `opening`, `door_open`, `closing`, `moving`, or `arriving`; `doorOpen` becomes true only after the opening sound has finished.
- The full standard emitter control set is editable. It emits from the shaft object's anchor on configured stops.
- `doorOpenSeconds` accepts `0..300` with default 5. `speed` accepts `0.1..1000` Z units per second with default 10. Both use tenths. The open dwell begins after opening audio finishes. Travel begins after closing audio finishes and takes the absolute elevation difference divided by speed.
- Door transitions play `/sounds/elevator_open.ogg` and `/sounds/elevator_close.ogg` spatially. Entry and exit are rejected during either transition.
- Each opening plays `/sounds/elevator_up.ogg` (single ding) or `/sounds/elevator_down.ogg` (double ding) immediately before the door clip. The next queued stop determines the direction. With no request, the single ding plays except at the highest configured stop, where the double ding plays.
- `/sounds/elevator_inside.ogg` loops from a randomized offset for passengers and is spatially audible to nearby users only through a fully open door.
- Elevator runtime timers are not resumed after a server restart. A loaded elevator returns to a closed, idle state at its last completed floor.
- `requestedZs` stores distinct pending destinations in acceptance order. Transient requests clear on restart. A rider choosing a stop adds it through `elevator_select_floor`.
- Exiting without platform support lands the rider and carried items at the highest supported elevation below the shaft. With no lower platform the rider stays aboard. Forced disconnect or restart recovery can use the world fallback.

## Packet Shapes

- `item_upsert`:

```json
{
  "type": "item_upsert",
  "item": { "..." : "World Item" }
}
```

- `item_remove`:

```json
{
  "type": "item_remove",
  "itemId": "item-id"
}
```

- `item_action_result`:

```json
{
  "type": "item_action_result",
  "ok": true,
  "action": "add | pickup | drop | delete | transfer | hand | use | secondary_use | update",
  "message": "human-readable status",
  "itemId": "optional-item-id"
}
```

- `item_use_sound`:

```json
{
  "type": "item_use_sound",
  "itemId": "item-id",
  "sound": "sounds/roll.ogg",
  "x": 12,
  "y": 8,
  "z": 0,
  "acousticZoneId": "floor:0"
}
```

- `item_clock_announce`:

```json
{
  "type": "item_clock_announce",
  "itemId": "item-id",
  "sounds": ["/sounds/clock/el640/its.ogg", "/sounds/clock/el640/2.ogg", "/sounds/clock/el640/PM.ogg"],
  "x": 12,
  "y": 8,
  "z": 0,
  "acousticZoneId": "floor:0"
}
```

- `item_piano_note`:

```json
{
  "type": "item_piano_note",
  "itemId": "item-id",
  "senderId": "user-id",
  "keyId": "KeyA",
  "midi": 60,
  "on": true,
  "instrument": "piano",
  "voiceMode": "poly",
  "octave": 0,
  "attack": 15,
  "decay": 45,
  "release": 35,
  "brightness": 55,
  "x": 12,
  "y": 8,
  "z": 0,
  "emitRange": 15
}
```

- `item_elevator_status` is sent only to a rider and reports `entered`, `moving`, `arrived`, or `exited`, with the current or intermediate `z`. It may include a user-facing `message`; arrival uses it to name the destination floor and open door.

An `item_update` can target a ground item anywhere in the world or an item held by the caller. The server checks the current carrier, ownership and edit permissions on each request.

Item catalog entries may include `interactionMetadata` for controls outside the property editor. `secondaryUse` reports whether an item plugin has a secondary-use handler. Whiteboards expose `maxEntries` and `maxMessageLength` from their authoritative item definition. The browser client uses these values for add availability and text entry limits. The server validates every operation against the same definition.


Outbound elevator items may include `elevatorAcousticPhase`, with the server's
phase `id`, `state`, sampled `elapsedMs` and total `durationMs`. This transient
presentation data is excluded from persisted items and checkpoint data. The
server refreshes it for full world snapshots and item upserts. Clients use it to
continue cabin transmission fades across late joins and reconnects.
Ordinary item interaction views are runtime presentation, not persisted item
properties. Plugins author list/text/confirm views and opaque actions; whiteboard
entries remain `{id, text}` records in `params.entries` with stable IDs. Authoring
limits and conflict checks remain server-owned even when a client bypasses UI.

`elevatorControls` is a transient outbound projection of destination labels, ordering and automatic selector opening. It is excluded from persisted items and checkpoint data. Piano action controls are per-client runtime status data and derive from recording ownership, saved songs and current item permissions.


Elevator snapshots may carry `elevatorTravelZ`, the transient server height during travel. It is excluded from persisted item records and checkpoints. The saved `params.currentZ` continues to identify the last completed stop for recovery.
