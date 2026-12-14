# Item Schema

## Independent duplication

The server accepts an item_duplicate request naming a ground item anywhere in the world or an item held by the caller. It creates a new caller-owned item at the caller's position from the source's current saved properties and copies a piano's saved song to a fresh song ID. Each copy starts at revision 1 with fresh audit fields and no carrier or active runtime state. The item.create permission, ownership quota, placement checks and shared item creation/deletion budget apply. The source may belong to another user.

## Portable item template

The [Hi-Lo example](examples/hi-lo.json) is a single JSON object with `version` 1, limited to 65,536 bytes of UTF-8 and 16 levels of nesting. The base `type`, `title` and `params` follow the preset format. The optional `label` defaults to the title. If they differ, the preview names both. Each name holds 1 to 80 characters. The grid rejects unknown fields, duplicate keys and nonfinite numbers.

The grid supplies the defaults for the base type. If populated rule defaults would push an exported template over the size limit, export omits those default settings so a compact imported template can be shared again. For example, a hand-written piano template can supply an instrument and its envelope settings together. Omitted settings keep the base piano defaults. Only its authored editor settings, rules, variables and the stackable setting may travel in `params`. For types with editable footprints, `width`, `depth` and `height` are whole numbers from 1 to 1,000 measured from the new anchor. A stack starts at quantity one. The grid refuses a rule setting that names a specific item. An item setting left empty is valid, and the preview reports it for the new owner to fill in. The preview also reports fixed teleport coordinates.

A sound field on the item holds a shipped path such as `/sounds/spin.ogg`, an empty string for silence or a description such as `{"name":"Door bell","kind":"recording"}`. Play sound in a rule holds a description, an empty string, `{result}` or a declared `{var:name}`. A rule plays library sounds only, so a path there is refused. Export replaces every `sound:` reference, including a local ambiance, with its library name and kind (`recording`, `stream` or `playlist`). Raw library IDs and web or stream URLs are invalid in sound fields. The receiving grid looks for exactly one local sound with the same name and kind. It uses the match only if that field's own editor would accept the sound. A use sound or Play sound takes a recording or a playlist with a usable recording. An emitted sound also takes a stream. Otherwise it clears the field. The kind `playlist` covers a linked playlist and a playlist built in the sound library. Either is described by its name alone. No audio files, URLs, playlist entries or member IDs travel with the template, and a description with any other key is refused. A value chosen when the rule runs travels as written, and the receiving grid resolves a sound name against its own library.

Sound fields reject raw library IDs and use portable descriptions instead. Ordinary authored text, including titles, descriptions, rule messages and variable values, is preserved even when it contains text such as `Sound:Bell`, `ultrasound:x9` or `sound:x9`. If a rule later uses that text as a dynamic sound reference, the builder must check its meaning on the receiving grid. Templates do not analyze how rules assemble or pass text at run time.

The grid uses [the shipped sound paths](../server/app/builtin_sound_paths.json) because its own installation can have additional recordings or only part of the web app's sound directory. When adding or removing a bundled recording, update that list with its path relative to `client/public/`. Files installed on just one grid belong in its library.

In `params`, `ruleVariables` contains declarations and their `initial` values. `rules` uses the same triggers, conditions and actions as the rule editor. Rule IDs belong to the item and stay with the rules. They cannot contain `#`, which separates a rule from an action in once-per-person memory. Numbers must fit their fields even when written as strings. A literal minimum cannot exceed its maximum. A placeholder in a number field must name a built-in or declared variable. Write comma-separated choices on one line, quoting any choice that contains a comma. List variable arrays must also fit on one line in the Variables editor. Account IDs do not travel with them. The importing account becomes the rule author even if the text supplies an `authorId` such as `preset`.

For linked items, export reads the starting values in the shared definition. Editing a shown variable on one linked copy changes only its current value, so that edit stays behind. On an independent item the same edit also changes the starting value.

Placement supplies the anchor, owner, item ID and audit fields. The new item starts with no carrier, contents, links, issuance authority, saved answers, variable changes, cooldown history, once-per-person memory or playlist positions. Selection settings such as `useSoundSelection` and a Play sound's `mode` are authored and travel. Where a Sequential or Shuffle order has reached does not. Whiteboard entries, piano song IDs, radio station metadata and playback positions belong to the original instance.

## World Item (server-authoritative)

Runtime snapshots carry ordered `inspectFields` and `editorFields`. Each editor row carries the current value and its display text. These projections are rebuilt from the saved item and its current state. A map action query supplies `position: [x, y, z]`. Its reply contains `itemOrder` and actions for the matching targets.

A drop intent identifies the carried item. The grid translates its anchor and endpoints to the carrier's confirmed square and checks that the entire footprint fits. Item lists and list teleports use the same occupied cells and elevator stops. Teleport landing additionally requires a platform that permits arrival.

The optional integer fields `endX`, `endY` and `endZ` give compact inclusive per-instance bounds from `x`, `y` and `z`. An omitted endpoint equals its matching starting coordinate, preserving old point items. Widget edits send `width`, `depth`, or `height` as fields in `item_update.fieldEdit`. Each is a count of cells, including the anchor. The server converts each size to an inclusive endpoint (`start + size - 1`), validates span and platform support, and commits the whole change atomically. Sizes are derived from the stored bounds when the widget is displayed. Every current non-widget type retains its fixed catalog footprint. Fields persist through the shared live-world/checkpoint item serializer. Held items keep their dimensions even when their footprint extends past the edge of the grid. The full footprint must fit within the coordinate limits and have platform support when placed.

```json
{
  "id": "string",
  "type": "radio_station | clock | widget | piano | whiteboard",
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
- Inventory acquisitions use the shared `/sounds/item_pickup.ogg` cue after the grid commits the acquisition.
- Top-level `emitSound` is the type default. An editable `params.emitSound` stores the assigned `sound:<id>` from the grid's library. An empty value disables playback. Existing stored paths and URLs resolve directly.
- `soundPlayback` is a server projection of the current resolved sound. For a playlist it carries the selected URL, entry type and name, elapsed milliseconds, sequence, repeat, and shuffle. Playlist playheads are runtime state.
- `version` advances for explicit authoring/content edits and accepted actions that change currently editable authored values. Full effect chains are compared by value, including in-place changes. Runtime-only radio metadata and elevator motion do not invalidate an open property draft. An absolute edit made against an older version is denied; the browser preserves the draft for review and resubmission.
- `capabilities`, `useSound`, and `emitSound` are derived from global item-type definitions at runtime (not stored per-instance in persisted state).
- Packages composing the destination capability store `params.destination` in canonical `x, y, z` form. The grid normalizes the coordinates on edit and restore. A valid destination can be saved while its landing is still under construction.
- `carrierId`: carrying connection ID or `null` when on the grid. Several items may reference one carrier, up to the server’s `items.max_carried_items` limit (default `50`). Carrying is separate from ownership. The saved dataset records a held item's account as `holderId` instead of the connection: while that account is offline the item is kept out of the world, and it returns to the account's hands, with its quantity, variables and resources, when the account next enters the world. A record with only a legacy connection `carrierId` is placed on a fitting platform on load. If the account named by `holderId` is missing on load or checkpoint restore, the grid places the item on supported ground and clears `holderId`. An item that fits nowhere keeps its `holderId` and remains available for administrative recovery.
- `parentItemId` in a saved item record locates the item inside its direct container. It cannot coexist with `carrierId` or `holderId`. The stored coordinates retain the item's footprint for later placement. Contained items are absent from world snapshots, still count toward their owners' quotas, and retain their IDs across saves and checkpoints. The grid validates the parent chain before loading or moving the item.
- `stock` is the optional saved nonnegative count of copies available from a contained source. An omitted value means Unlimited. Zero keeps the source and its references available for restocking. Stock is independent of the object's stack quantity and stays with the source when it moves.
- `copyAuthority` is private saved metadata for items issued as a subtree. It lets an original rule author use the copied source from within that same authorized subtree while the source and rule item remain under the same owner. External rules still use the ordinary source ownership check.
- **Move item** changes the existing item's location fields and leaves its descendants linked by `parentItemId`. A whole move retains `sourceId`, `stock`, rule state and owned resources. A partial move adjusts stack quantities. A newly split stack keeps `sourceId`, while `stock` and `copyAuthority` stay on the original item.
- Handing an item updates `carrierId`, position, update audit fields, and version without changing ownership. The server checks range, floor, online status, carrying capacity, and pickup permissions both when listing recipients and when handing it over. Ownership transfer applies to ground items anywhere in the world and items held by the sender. It leaves position and carrier unchanged. The recipient’s ownership quota applies independently of how many items they carry or where they are.
- `createdBy` / `updatedBy` are stable user IDs. `item_add` is rejected once the user owns `items.max_items_per_user` items by `createdBy` (default `500`).
- `createdByName` / `updatedByName` are display-name snapshots used for inspect/readout text.
- `useCooldownMs`: per item type (`radio_station=1000`, `clock=1000`, `widget=1000`, `piano=1000`). A widget stores its own in `params.useCooldownMs`, editable as **Use cooldown**, 0 to 60,000 milliseconds in steps of 100.
- `emitRange`: global spatial range default per item type (`radio_station=10`, `clock=10`, `widget=15`, `piano=15`).
  - `radio_station` can override this per instance via `params.emitRange` (`5..20`).
- `directional`: global directional attenuation flag per item type (`radio_station=true`, others `false`). Types with shared emitter controls can override it per instance via `params.directional`.
- `z`: authoritative floor height. Ordinary items use `0` or `40`.
- `occupiedOffsets`: server-owned horizontal footprint relative to the item anchor. Existing items use one cell; the footprint model remains available for future larger objects.

## Persisted Item State (`server/runtime/items.json`)

```json
{
  "id": "string",
  "type": "radio_station | clock | widget | piano | whiteboard",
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
  "carrierId": null,
  "ruleState": {"vars": {"count": 3}, "seen": {"rule-id": {"user-id": 1735689600000}}},
  "protection": {"authorityId": "user-id", "authorityName": "username", "edit": true, "duplicate": true, "handDrop": false, "transfer": true},
  "sourceId": "item-id",
  "quantity": 5,
  "stackable": true
}
```

- `quantity` is a whole number from 1 to 2^53 − 1, enforced on packets and when loading. `quantity` and `stackable` are saved only for stack items (see item-types Stacks). `quantity` is sent to clients on every item, 1 when absent; `stackable` is shown as the `stackable` editor row of carryable items.
- `sourceId` is the item a **Create item** rule copied this one from. It is set only by issuing, never by Duplicate, is omitted otherwise and never sent to clients.
- `protection` is omitted for an unprotected item and never sent to clients. Players see it as the `lockEdit`, `lockDuplicate`, `lockHandDrop` and `lockTransfer` editor rows of carryable items, and as the `protection` inspect row. Changing a lock bumps `version`. Duplicates copy it, authority included.

- `ruleState` holds rule variable values and saved once-per-person memory. It is omitted when empty, is never sent to clients and does not change `version`. Duplicates start without it.

- Worlds with linked items save an item dataset with `items` and `definitions`. Each definition stores its stable ID, revision, authoring owner, type, title, authored parameters and relative bounds once. A linked item stores its `definitionId`, position, ownership, stock, provenance, quantity, rule state and any instance-owned parameters. The grid resolves its effective properties before sending the usual item projection. Older item lists and records without a `definitionId` load as independent items.
- Global/type-level properties are loaded from server registry in `server/app/item_catalog.py`.
- Footprints are derived from the item type when state loads and are not duplicated in persisted state.
- Per-type use/update validation and message behavior are implemented in per-item modules under `server/app/items/types/*/definition.py`, `validator.py`, and `actions.py`, discovered via plugins in `server/app/items/types/*/plugin.py`.
- Client-side add/edit metadata is consumed from `welcome.uiDefinitions` via `client/src/items/itemRegistry.ts` (no local fallback definitions).
- End-to-end add-item template: `docs/item-type-template.md`.

## Type Params

### Signs and whiteboards

The whiteboard's `useSound` is `sounds/whiteboard.ogg`. The server plays it once after accepting an addition or replacement. Opening the reader or editor, erasing a message, and rejected writes do not play it.

A sign is a widget preset that keeps its text in the shown `text` rule variable. Whiteboards store an ordered `params.entries` list, initially empty. Each entry has a stable `id` and nonblank `text` of at most 255 characters. The server assigns the ID on append and erases by ID so concurrent changes cannot shift an erasure to another message. A board holds at most 20 entries.

No item type has use text; rules report uses.

Only `{actor}`, `{item}` and `{result}` are replaced. Rendered text is capped at 500 characters.

### Description, tags and rules (all types)

| Param | Default | Validation |
| --- | --- | --- |
| `description` | `""` | String, up to 1,000 characters. |
| `tags` | `""` | Up to 8 comma-separated tags of `a-z`, `0-9` and `-`, 32 characters each. Lowercased and deduplicated. |
| `rules` | `[]` | Up to 50 rules. Edited only through `item_rules_authoring`. |
| `ruleVariables` | `[]` | Up to 16 declarations. Edited only through `item_rules_authoring`. |

A rule is `{"id", "enabled", "when", "conditions", "actions", "cooldownMs", "authorId"}`. `when` and each condition or action is `{"kind", "args"}`; conditions may add `"negate": true`, and an action may add `"conditions"`, a list of up to 5 conditions checked just before it (omitted when empty; conditions hold no conditions), and `"label"`, up to 32 characters, unique in its rule without regard to case. A `go_to` action's only arg is `target`, a label; saving keeps a target with no matching label, which World issues reports. Each kind's `args` are validated against its field metadata in `server/app/item_rules/kinds/`, with defaults filled in. A part whose kind is unknown is kept unchanged. A `say` action's args are `text`, `who` (`actor`, `others` or `everyone`, default `everyone`) and `where` (`nearby`, `region` or `grid`, default `nearby`; ignored for `actor`). A radio starts with a `switch` rule that flips `enabled`, says `You turn {result} {item}.` to the actor and `{actor} turns {result} {item}.` to others on the grid. `cooldownMs` is 0 to 3,600,000. `authorId` is the account that last saved the rule, or `"preset"` for a rule shipped with a preset, which runs without an author's permission.

The `roll` (**Random number**) action stores `count` (1–100, default 1), `minimum` (-1,000,000–1,000,000, default 1) and `sides` (**Maximum**, the same signed range, default 100). Each accepts a number or a rendered variable. Runtime values are clamped to their field ranges, and a minimum above the maximum skips the action. `{result}` contains the picked number, or the comma-separated numbers followed by their total for multiple picks.

A variable is `{"name", "valueType", "initial"}` with `valueType` `number` (optional `min`, `max`), `text` (80 characters), `boolean` or `list` (`options`: 1 to 100 choices, accepted as a list or as quoted comma-separated text). Names start with a letter and use letters, digits and underscores, up to 32 characters.

Rule templates replace `{actor}`, `{item}`, `{result}` and `{var:name}`.

### Shared emitter params (all types except `radio_station` and `whiteboard`)

The server composes these defaults and controls into eligible plugins: `emitSound` (type default: clock ticking, or empty), `emitVolume=100`, `emitRange` (type default), `emitSoundSpeed=50`, `emitSoundTempo=50`, `emitInitialDelay=0`, `emitLoopDelay=0`, `emitEffects=[]`, `directional` (type default), and `facing=0`. Authored type defaults take precedence. Loading saved items fills missing parameters from the current type defaults; explicit saved values, including empty sounds and zero volume, take precedence. Changing volume does not clear the sound.

Standard validation uses range `1..20`, volume `0..100`, speed/tempo `0..100` (50 normal), delays `0..300` seconds, and up to 12 ordered effect stages. Existing type restrictions still apply, such as piano range `5..20`. Sound references accept filenames under `sounds/` or full URLs.

`useSoundSelection` on a widget and `mode` on a Play sound action accept `random` (default), `sequential` or `shuffle`. The grid offers this choice on playlists and dynamic Play sound templates. A template can use `{result}` or `{var:name}` to supply a stable reference or a unique case-insensitive library name. It saves the widget position in `ruleState.useSound` and each action position in `ruleState.picks` by rule ID and action index. A completed round needs no stored position. Resetting rule memory leaves the independent widget position alone.

Metadata hides dependent controls with `visibleWhen: {"emitSound": "!"}`. Facing also requires `directional=true`. Disabling a sound preserves its stored settings. Piano range remains visible without an emitted sound because it also controls notes. Widget range remains visible because it applies to use sounds as well as emitted sounds. Radio shares the emitted sound and effect chain and retains its channel and transport controls.

### `radio_station`

```json
{
  "emitSound": "",
  "enabled": true,
  "mediaChannel": "stereo",
  "emitVolume": 50,
  "emitEffects": [],
  "stationName": "",
  "nowPlaying": "",
  "facing": 0,
  "emitRange": 10
}
```

- `emitSound`: choose a recording, stream, or playlist from the sound library. An ordinary emitter repeats the entire playlist while enabled. Each radio has independent repeat and order settings. The item menu exposes Random and Shuffle for radios only. Both off means sequential playback.
- `enabled`: boolean on/off flag.
  - UI behavior: in property menu, `Enter` toggles on/off directly.
- `emitVolume`: integer, range `0-100`, default `50`.
- `mediaChannel`: one of `stereo | mono | left | right`, default `stereo`.
- `emitEffects`: the same ordered effect stages as other emitter types.
- `stationName`: server-managed station label derived from ICY metadata when available.
- `nowPlaying`: server-managed stream title derived from ICY metadata when available.
- `facing`: number, range `0-360`, step `1` (used when `directional=true`).
- UI visibility: `facing` is shown only when `directional=true` (`visibleWhen` metadata).
- `emitRange`: integer, range `5-20`, default `10`.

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

- `timeZone`: one of the representative IANA zones in the clock package's `TIME_ZONE_OPTIONS`, including zones with distinct daylight-saving schedules.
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
  "emitEffects": [],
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
- `emitEffects` holds up to 12 ordered stages and defaults to an empty list.
- `useSound` and `emitSound` store the chosen library reference. Existing filenames and URLs also play.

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


An `item_update` can target a ground item anywhere in the world or an item held by the caller. The server checks the current carrier, ownership and edit permissions on each request.

Item catalog entries may include `interactionMetadata` for controls outside the property editor. `secondaryUse` reports whether an item plugin has a secondary-use handler. Whiteboards expose `maxEntries` and `maxMessageLength` from their authoritative item definition. The browser client uses these values for add availability and text entry limits. The server validates every operation against the same definition.


Ordinary item interaction views are runtime presentation, not persisted item
properties. Plugins author list/text/confirm views and opaque actions; whiteboard
entries remain `{id, text}` records in `params.entries` with stable IDs. Authoring
limits and conflict checks remain server-owned even when a client bypasses UI.

Piano action controls are per-client runtime status data and derive from recording ownership, saved songs and current item permissions.


Coordinate fields use the shared transactional editor for complete tuple entry and individual axes; axis draft edits never mutate persisted state before Save.
