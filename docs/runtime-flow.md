# Runtime Flow

## Where shared behavior lives

The server decides what occupies a square, which actions a user can take, and what changes when
an intent succeeds. It supplies editable properties, choices, bounds, help text, and the result
of each world edit. Use the same server operation for a keyboard shortcut, menu, or touch action.
Recheck permission and world state when applying the operation because either can change while a
menu is open.

The grid sends each connected player's normal command grants at welcome and replaces them when eligibility changes. A shortcut or touch button can therefore give the grid's denial immediately. Opening a target menu asks the grid for current choices. The browser exposes playback preferences and help before connection.

| Client responsibility | Reason it belongs on the device |
| --- | --- |
| Physical keys, touch, focus, and screen-reader output | Browser input and accessibility APIs dispatch the selected action and present its result. |
| Draft text, selection, and error focus | A user can keep typing while a request is in flight and can correct an entry after a rejection. A draft becomes world state only when the server accepts it. |
| Audio devices, HRTF, panning, fades, and piano synthesis | Playback uses the device clock, listener preferences, and audio buffers. The grid supplies sources, geometry, hearing range, and instrument state. |
| Device preferences and connection recovery | The browser stores local audio and control preferences and recovers when it cannot reach the grid. |

The browser's interface state owns its current mode, draft text and cursor,
and held keys. Keyboard and touch work against the same state. Field editors
apply their own projected constraints to that draft. The canvas derives cursor
blink from the device clock when it draws.

### Testing a grid rule from the browser

Consider a player who has room for one more item. The grid offers **Add item**. Once the player places that item, the grid withdraws the offer and supplies a reason. A shortcut pressed afterward should announce that reason. A request sent from a menu opened before the quota changed must also be rejected by the server.

The [server test](../server/tests/test_command_palette.py) places the item, checks the updated menu and grant, then submits another placement. The [browser test](../client/src/network/messageHandlers.test.ts) consumes the [grant and denial](../client/src/input/commandAccess.fixture.json). The grid remains responsible for item-counting rules.

The [editor browser test](../client/e2e/editor.spec.ts) runs this pattern end to end against a disposable grid: one admin opens the start-square editor, another changes settings, and the stale save is refused before the retry is accepted.

Use this pattern when reviewing a shared feature. Change what the server offers while keeping the client input the same. Check what the player can select, what intent the client sends, and what the player hears or sees if the world changes before submission. Include each shortcut, menu or touch control that can reach the action. A client may skip controls it cannot render. An empty server offer stays empty.

World Builder follows the same rule at the submenu level. The grid sends available rows and their executors in `welcome.uiDefinitions.builderCatalog.root` and replaces that list in `auth_permissions.builderMenu`. The browser presents the offered rows and runs the corresponding local editor or grid interaction. Structure lists preserve entity selection as the offered actions change. Checkpoint previews can offer server interactions alongside their readout and restore confirmation. The server checks permission again when it receives an edit.

### Tracing a shared decision

| Player intent | Where the grid decides | What the client supplies |
| --- | --- | --- |
| Walk, turn, teleport or ride | The movement handler validates relative input, resolves terrain and publishes the confirmed pose. The audio event names the recording. | A key direction, a target ID, or a local listening preference. |
| Select an item on the map | An item action query resolves the square against live footprints, elevation, order and the player's grants. Item snapshots carry ordered inspection and editor rows. | A grid cell or target ID, then the offered action or field edit. |
| Open a user's Actions or press Enter in the user list | The grid projects the selected connection's actions in order and supplies the Enter action or reason travel is unavailable. It checks the same connection and current landing when applying travel. | The selected connection ID, then the offered opaque action for travel. Voice preferences and the message composer open on the device. |
| Edit a landmark from its context menu | The landmark readout supplies the offered actions. The grid checks the current permission and entity before handing the client the editor target. | The selected landmark ID and the offered opaque action. Drafts and editor focus stay on the device. |
| Build a wall, door, region, ambiance, platform, travelator or incline | The builder catalog and entity inspections supply the action executors, fields, values and delete prompt. The mutation checks current grants and geometry. | The selected executor, a typed value or adjustment, and the revision for a saved edit. |
| Save, browse or restore a checkpoint | The grid supplies the actions for each page, the label field and confirmation choices. The restore intent carries the previewed checkpoint and revision. The grid checks current grants and compares that revision with the live world. | A request ID, the offered intent and, when saving, the draft label. |
| Create, edit, assign or delete a role, or delete an account | The account service offers eligible actions and selection rows, including permission toggles and replacement roles, and rechecks eligibility and the displayed permission value on submission. | A request ID, the offered account or role action, and the drafted name for creation. |
| Publish, edit or delete a library sound | The Sound Library offers source actions, Link types, field prompts, replacement choices and delete confirmation. The grid checks the current grant, reviewed resource and assignments before writing. | An offered action and the user's draft. Audition, picker navigation and file selection stay on the device. |
| Capture voice | Session packets carry the effective capture grant. The server also enforces publishing rights when issuing media credentials. | Device choice and local mute. |

Regression cases for these boundaries live in the [movement protocol tests](../server/tests/test_models.py), [item action tests](../server/tests/test_item_actions.py), [checkpoint tests](../server/tests/test_checkpoints.py) and [role editor tests](../server/tests/test_role_permission_edits.py). Browser tests also consume the same [checkpoint](../client/src/input/checkpointUi.fixture.json), [builder](../client/src/input/builderPresentation.fixture.json) and [map](../client/src/items/fixtures/map-items.json) examples.

The [user context action tests](../server/tests/test_user_context_actions.py) cover the projection and stale targets. The [user actions browser test](../client/e2e/user-actions.spec.ts) selects an offered action after its target moves and tries travel again through the user list's Enter key.

## Walkable platforms

Platforms are flat rectangles in shared world coordinates. Both corners are inclusive. A new default world starts with two 41-by-41 platforms at elevations 0 and 40. The configured grid size sets the dimensions used when seeding an older world. Builders can add connected rooms, narrow bridges, or detached islands at signed coordinates. Rectangles at one elevation may share an edge, and rectangles at different elevations may cover the same horizontal space.

The server checks the destination cell for each walking intent. A diagonal step also requires both neighboring orthogonal cells. Wall and door checks apply across a platform seam. A platform introduces no acoustic boundary on its own. Both lists send the selected user or item ID even when cached positions coincide. The server chooses its landing and timing. The client animates the trip without publishing intermediate standing positions, including across gaps. Teleporters can connect different elevations. Elevators can connect configured stop elevations and open-air stops.

Location announcements use the name of the platform under the reported position. The canvas follows the local player on larger maps. A platform checkpoint restores its geometry together with the objects that depend on it.

Platforms accept teleport arrivals by default. Disabling **Teleportable** blocks incoming item teleports and user-list or item-list travel, including trips within that platform. Walking, elevators, falls, and teleport departures keep their usual rules. User and item lists include targets on all elevations. For an item spanning multiple platforms, list travel chooses the closest occupied cell that permits teleport arrivals, using three-dimensional distance. Elevator landings remain limited to configured stops. During list travel, the audio listener follows the route in three dimensions. Radios and emitting items come into earshot as the listener passes them, when the trip stays near them long enough to hear (see [Teleport audio preparation](#teleport-audio-preparation)). The grid announces discoveries at the destination after travel completes. The accepted destination is frozen during travel, and the grid rechecks that platform's teleport permission before arrival.

Set `start_square = [x, y, z]` under `[world]` in `server/config.toml` to pick the grid's default standing square. The server uses it for new accounts and accounts whose saved positions are missing or unsupported. Returning players with a supported saved square resume there. When the configured square is absent or unsupported, the grid tries `0, 0, 0`, then the lowest X/Y corner of the first platform.

Shift+Z → **Grid settings** can override the start square, grid title, pre-login description, and message of the day while the grid is running. The grid persists edited fields in `grid_settings.json` beside the configured state file. Untouched fields follow their TOML defaults. World checkpoint restores preserve these settings.

Deleting or shrinking a platform moves anyone whose square loses support to the grid's default standing square. People on retained squares stay in place. The server saves and broadcasts corrected positions. Item support and required landings may block the change, and the final platform must remain. Pending list travel rechecks its starting square and destination before arrival. Cancellation preserves any relocation already applied by a platform edit.

## Travelators

A travelator occupies a straight, one-square-wide path at one elevation. The ordered endpoints define the direction. Stepping or teleporting onto the entrance plays the entrance cue and leaves the player there until they move forward. Entering any other belt square starts the ride, including arrival by teleport. The start cue and the repeating slide sound begin together. Leaving the belt stops the slide.

Each travelator sets its own time per square, from 0.05 to 1.00 seconds in increments of 0.01. New belts and older saves default to 0.10 seconds per square. Riders use the current setting each step. Manual steps keep their usual cadence. The next belt step uses the same platform, door and wall passage rules as a walking step. A blocked rider stays on the belt and can use a door, enter a PIN, step sideways or teleport. A clear exit carries the rider one square past the endpoint.

## Inclines

Builders lay out an incline with a compass direction, a step count, a horizontal step length and a signed height change per step. The horizontal step length ranges from 0 to 10 squares in tenths and defaults to 1. Zero makes a vertical ladder whose step count still controls how many Page key presses it takes. The server calculates exact X/Y and elevation in integer tenths and keeps each rider's progress on the incline. Published cells use integer coordinates. The server trusts incline membership only while the rider's position matches that progress. Teleports, elevator boarding, restores and disconnects also clear it. Saved endpoints require whole X/Y coordinates. Fractional endpoint elevation is allowed as unfinished work and appears in World issues. Boarding and platform attachment require an exact whole elevation.

Page Up and Page Down send `climb` instead of `move`. The incline service turns it into the step uphill or downhill on the player's incline, or onto the one incline whose entrance at their landing goes that way, so climbing is direction-free. The grid uses the enabled entrances for both navigation cues and boarding. On a one-way flight it checks the travel direction on every step. A timed step rechecks a changed entry rule before publishing arrival. Closing all entrances still lets existing riders finish. Arrows walk normally from a landing. At a whole X/Y position and elevation on an incline, arrows can leave for a directly reachable platform. If several flights go the requested way, use Q or E to face the announced compass direction and press the page key again. With no matching incline the grid explains why.

The page keys and keyboard and touch command palettes request the same climb
intent. The movement controller queues one step until the current movement
cadence permits sending it and applies the live command grant at that point.
Holding a page key repeats at the published cadence while the grid has focus.

Incline steps share the walking path: the movement budget, wall rules, position publication, footsteps and carried items. The grid checks each edge crossed between the step's exact endpoints, interpolating elevation at the edge. It also checks each landing edge at the landing's elevation when the step crosses that plane. A landing door controls its wall for this stair crossing. A different wall or door at the interpolated elevation still applies. A one-square incline's single edge is walled on both endpoint floors, so a traveler on either endpoint also reaches that edge on the other floor. Listeners hear a wall contact at its crossing elevation and a door at its own elevation. The mover hears local feedback at their own position. The incline service supplies reachable edges for `C`, door discovery and door use, including the landing door next to a rider. The `C` readout also checks the paths of the next climb steps for walls. Interior steps play the default footsteps. Like an elevator cabin, an incline interior reaches only carried items, and drop and item placement are refused. Incline riders never board travelators. The arrival projection names each incline entrance (“<name>, up <direction>” or “<name>, down <direction>”) when a traveler arrives on an endpoint square, leaving out the incline they just left, and `C` and the users list name the incline with the regions of its lower floor. The spoken elevation includes tenths. Voice range and playback use the exact positions of both people, even when they share an integer cell.

`app/movement_runtime.py` owns that shared path. `MovementRuntime.step` handles walking, incline climbs and travelator pushes, and registers the `move`, `turn` and `climb` handlers. Each step carries a `Motion` with two independent choices. The driver is the player, who spends the walking budget, or a belt, which the travelator runtime paces. The surface is flat ground or an incline. Support, cadence, walls, contact sounds, boarding, persistence and publication are decided once for every combination, so an inclined travelator would be a belt-driven step on an incline rather than a new path. A player's incline step finishes after the incline's travel time; a belt's step commits at once because the belt already paced it. `movement.py` keeps the pure compass and turning math.

A player's saved position on an incline is its nearest supported whole endpoint, with ties going to the lower end. If neither endpoint is supported, saving, carried items, disconnect recovery and checkpoint restoration use the grid start. A disconnecting rider is moved there before carried items are stowed. A checkpoint restore first moves each rider to the nearest supported endpoint of the incline they were on, then applies the usual platform check. Platform edits can remove support at an incline endpoint. Riders can return to a supported endpoint. Removing the last supported landing relocates remaining riders to the grid start. Reopening World issues checks the resulting geometry.

## Connect Flow

1. User clicks connect.
2. Client validates auth form and sets up local media.
3. Client connects signaling websocket from the configured app origin.
4. The server checks the grid's websocket path and browser origin. When the user submits credentials, the browser opens the socket with `?auth=credentials`. Other connections can resume using the grid's cookie if the account has no live connection.
5. If resume does not authenticate, server sends `auth_required`.
   - includes `gridName` and the current `welcomeMessage` for pre-login branding. The web page reads the current public title and greeting from `auth/session/branding` under the grid mount. An omitted or blank setting leaves the greeting empty.
   - includes the shared `serverVersion` for stale-browser detection before login.
   - includes `authPolicy` limits for username/password.
6. Login and registration send `auth_login` or `auth_register`. A deliberate Connect may submit `auth_reconnect` with the grid's single-use reconnect credential. Automatic resume uses the ordinary session cookie or `auth_resume`.
7. Server sends `auth_result`.
   - includes the account role and the effective voice capture grant.
8. The browser saves the grid's `HttpOnly` cookie via `GET <base_path>auth/session/set` (`Authorization: Bearer <sessionToken>`, `X-Chgrid-Auth-Client: 1`). Explicit logout clears it via `GET <base_path>auth/session/clear`. A displaced tab returns to Connect and leaves the shared cookie available to the winning tab.
   - the optional PHP media proxy validates that same cookie through `GET <base_path>auth/session/check` before relaying media
9. Server sends a lightweight `welcome` with `preflight: true` and release metadata. The browser checks the release version and sends `welcome_ready` only after accepting it. This preflight does not apply world data, announce connection or start gameplay. Admission rechecks the account, permissions and starting square, then captures a fresh complete `welcome` with `preflight: false` under the exclusive world gate. The player becomes a pending broadcast recipient. A barrier for that recipient reserves the snapshot ahead of live updates. The network write happens after releasing the gate, so a slow joining socket does not hold the world gate. The normal socket send timeout bounds that write. Successful delivery synchronously moves the player to the active roster before releasing queued updates. Failed delivery drops the pending admission, keeping it out of player lists and other join snapshots. Presence announcements and the optional `livekit_token` follow success. Repeated ready acknowledgments have no effect.
   - `livekit.room_name` is a deployment setting in `server/config.toml`.
   - `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` are required server environment values.
   - Server startup fails with a clear configuration error when any of these values is absent.
10. Client:
   - applies `welcome.platforms` for walkability and map rendering
   - applies `welcome.worldConfig.floors` for floor names and elevations
   - paces held input from `welcome.worldConfig.movementPolicy` and subsequent `movement_policy` updates. The grid independently enforces the cadence
   - applies `welcome.worldConfig.movementMaxStepsPerTick` for movement-rate parity
   - applies `welcome.worldConfig.structurePresets` and the canonical wall snapshot for World Builder and rendering
   - uses `welcome.player` as authoritative starting position and `facingDeg` (restored from account state on reconnect; new accounts start facing north)
   - records `welcome.serverInfo` (`instanceId`, `serverVersion`, `gridName`, `welcomeMessage`, `motd`) for restart detection, branding, and the login announcement
   - compares `welcome.serverInfo.serverVersion` with the browser release and attempts one cache-busted reload if they differ
   - applies `welcome.uiDefinitions` for item menus/properties/options, server-backed command metadata, item-management metadata, and admin menu labels/order
   - completes the connection only when the final admission snapshot is applied, with one connection announcement and one MOTD entry
   - creates peer runtimes for known users
   - joins the LiveKit room with the server-issued token and publishes the processed microphone track
   - syncs item runtimes (`radio`, `emit`)
   - applies audio layer state
   - starts signaling heartbeat monitor
   - starts game loop

## Main Loop

Animation frames handle local movement input and draw the canvas. Walking sends relative intents. The grid's response updates the position and supplies step or collision cues.

Playback follows accepted position and acoustic changes, layer and volume adjustments, and new audio sources. Changes in the same dispatch share one update. All active voices, world sounds and item packages use the same listener pose. During travel and moving door phases, the browser samples the projected motion about every 33 ms and uses elapsed time so a late tick catches up. Web Audio smooths changes between updates.

Delayed loops, retries and ambiance fade cleanup request a wake-up when due. These updates leave paused recordings and radios alone. A live stream can reconnect when it ends. The earliest pending deadline drives one timer. A stationary scene with no pending work needs no timer. Disconnect and world replacement cancel pending updates.

The grid checks the ray's elevation at each wall edge. Edges outside the wall's inclusive vertical range and open doorways at the crossing elevation let sound through. The grid multiplies the remaining transmission gains and supplies the lowest crossed low-pass cutoff. A ray grazing the actual endpoint of a wall run applies half-strength occlusion. Exact corners inside a continuing run or formed by two walls remain fully occluded. Corner checks inspect edges on both sides of the vertex so attenuation and muffling are consistent when source and listener are exchanged.

While connected to the grid, the client's 10-second heartbeat refreshes its server-owned last-seen timestamp. Database writes are debounced to 30 seconds, with immediate updates on grid activation and disconnect.

Radio metadata polling is limited to stations near a listener, deduplicated by stream URL, and uses bounded concurrent fetches. A failed standalone station fetch preserves the last known title. The grid can advance a playlist after confirming a source failure. Requesting now-playing triggers one immediate fetch when no metadata has been collected yet.

Library playlists store ordered member IDs in checkpoints. The grid resolves recordings and streams from the current catalog, applies each member's volume together with the list volume and skips unavailable entries. A builder's draft stays on the connection until saved or replaced. The grid rechecks current permissions, the original list and its members on save. Ordinary emitters wrap at the last entry while enabled. Radios use their own repeat mode.

The grid projects each playlist's current entry, elapsed time, repeat mode, and shuffle state on its item snapshot. A radio's item action list projects its order controls. Random and Shuffle are mutually exclusive. The other continuous sources loop in order and have no transport controls. The apply handler checks the operator's present permission, proximity, and action revision. All playback-capable packages share one 250 ms grid clock. An emitter's finite playlist advances even when the radio package is absent or no listeners are connected. The clock uses a declared or server-measured recording duration. When neither is available, the current selection remains available for manual Next or Previous. Clients seek to the projected finite playhead when entering range and after buffering. A browser playback failure can be retried locally.

Ambiances and each elevator's interior and exterior fields have independent playlist positions. Their snapshots and upserts carry the selected track and elapsed time. Only active playlists participate in the shared grid clock. For linked recordings of unknown length the grid can measure a bounded file once for simultaneous listeners. Live streams and recordings with no measurable duration stay selected. Fixed elevator door and direction cues remain separate from the two configurable emitters.

One-shot assignments on **Use sound** and **Play sound** can target a recording or a playlist. The grid filters out streams and unavailable playlist members, reports the usable recording count in the picker, and rechecks eligibility when the assignment is saved and when it plays. Random is the default; Sequential wraps in list order, and Shuffle plays every eligible entry once per round. The grid tracks each item field and rule action independently, chooses one entry per event, and broadcasts the resolved recording URL and combined library, member, and action gain to nearby listeners. Saved worlds and checkpoints retain Sequential and Shuffle progress for each placement and action. A change of playlist, mode or eligible entries restarts that consumer's sequence. A completed round leaves no selection data to split otherwise identical stacks. Private previews leave this order untouched. Radio and emitter playheads remain independent.

The browser's item behavior registry refreshes nearby sources on movement, authoritative item changes, and audio-layer changes. The radio package owns shared stations on the media layer. The common emitter supplies playback for types without a custom playback owner. Restore and disconnect release package resources and cancel pending refreshes.

The registry indexes each playback source's horizontal footprint and warm preload margin from world updates. Each refresh finds nearby candidates once and includes active sources and local carried items. The runtimes still apply their exact three-dimensional range and hysteresis. A footprint that spans more than 64 index cells uses a direct bounds check. Movement over ordinary footprints does not rescan all world items.

## Spatial Audio And Facing

Local and nearby footsteps use the same short attack. Reusing an idle audio route
restores its enabled level before the next step. A one-shot starts with its
distance gain, direction and low-pass cutoff already set. The browser reads the
listener position after decoding and applies the attack at the buffer input so
movement and barrier changes can smooth independently during playback.

On an incline the grid supplies fractional coordinates for the listener,
speakers and sounds originating at a player. A footstep or clock announcement
stays at its emission point. Carried recordings, stations and sustained notes
follow the current acoustic anchor. During travel the interpolated teleport
position still takes precedence over the listener's last step.

- Voice, world samples and locate tones, radios, item emitters, elevator ambience, and piano notes use the same positional renderer in `audio/spatial.ts`.
- Peer movement updates the position of a playing voice. When a peer joins, LiveKit connects or reconnects, a track appears or the grid sends `voice_acoustics`, the receiver checks each affected track against the grid's eligibility. It sends a request only if LiveKit's desired subscription state differs, even while audio is still on its way.
- Switching Items, Media or World leaves active voices playing. Switching Voice off detaches local playback and switching it on restores available streams with the listener's personal mute and volume choices.
- The receiver schedules local track removal after the shared 200 ms spatial fade when the grid removes a voice path. LiveKit can stop forwarding earlier when the publisher applies its revised allowlist. Returning during the fade cancels the pending unsubscribe. A departed track cannot finish attaching stale audio after its peer leaves.
- The browser uses the same near-field gain for voice across audio modes. Adjacent speakers retain full distance gain before the listener's volume and environmental effects apply.
- Both standard and HRTF modes use a browser `PannerNode`, with the `equalpower` and `HRTF` panning models respectively. Standard mode preserves range-based stereo panning: the horizontal offset divided by the sound range feeds a sine curve, so nearby lateral steps produce small pan changes. HRTF uses the actual 3D source bearing. The application owns distance gain, source directionality, wall filtering, and acoustic-zone transmission. Browser distance attenuation is disabled to avoid applying a second distance curve.
- In stereo, an ambiance or item plays with its original channel balance when the listener is inside its footprint. Stepping outside restores directional rendering, including HRTF when enabled. Volume, falloff and acoustic filtering still apply.
- Positions use listener-relative world coordinates, mapping grid north (`+y`) to audio forward (`-z`) and world height to audio up. Standard-mode arrows retain compass movement; HRTF-mode arrows move relative to facing without changing it. `Q` and `E` turn facing left or right by 45 degrees in either audio mode and announce the confirmed compass direction without a prefix; `F` announces the current facing. Only HRTF uses facing to rotate audio; standard audio remains north-aligned. The shared renderer rotates sources around a fixed listener. During an HRTF turn, horizontal panner coordinates reach 95% of their new targets in about 45 ms. Ordinary movement keeps its roughly 200 ms smoothing in both modes. Co-located sounds remain directly centered throughout a turn.
- `Shift+4` switches active and future sources immediately and saves the listener's preference in browser storage. Standard mode is the default. Mono centers and downmixes positional sources while preserving the HRTF preference for a return to stereo.
- `Shift+E` opens effect selection in both standard and HRTF modes.
- `Shift+M` switches the final playback mix between stereo and mono. Mono centers positional sources and combines both channels after all effects, including listener reverb, media previews and interface cues. Returning to stereo restores the selected spatial mode. The published microphone stream uses a separate output.
- Sustained piano notes and release tails update their source position and transmission as the listener or item moves. The shared world transmission resolver also serves voice, sampled world sounds, radio, and emit audio. Piano cleanup releases held voices, release tails, and drum hits immediately and cancels pending previews. Removing a piano releases its own playback and leaves other pianos running.
- Co-located held sounds and interior elevator ambience stay centered. Multi-floor item sounds use the appropriate landing height. Elevator landing cues retain their floor source ownership and door transmission rules in both spatial modes.
- Locate and directional discovery tones bypass wall and acoustic-zone attenuation in both modes. They skip Delay in the listener’s environment so each direction sounds on cue. Other room effects can ring out until they finish or local audio is cancelled. UI cues, local footsteps, and microphone monitoring remain non-positional.

## Message Handling

Core incoming message effects:

- `livekit_token`: connects the authenticated browser to the LiveKit audio room.
- `auth_required`: prompt client to authenticate before gameplay messages.
- `auth_result`: auth success/failure with optional session token + account metadata + `authPolicy`.
- `auth_permissions`: replaces the session's effective grants and available action rows after administrative changes.
- `admin_roles_list`: role metadata, user counts and the available role editor and replacement actions.
- `admin_users_list`: registered-user metadata for the read-only Shift+Z list and role/ban administration flows.
- `admin_action_result`: success/error for role/user admin mutations, or the next grid-authored list in `menu`.
- `update_position`: update peer position and authoritative `facingDeg`; movement may route a footstep through the shared world-audio path.
- `teleport_complete`: route the peer landing sound from its final tile and acoustic zone through the shared world-audio path while preserving its `facingDeg`.
- `update_nickname`: update peer display name.
- Chat compose submits raw text through `chat_submit`; the server owns public/private syntax, nickname lookup, permission checks and delivery. After delivering an accepted public line (not a command or `/me`), the chat domain publishes one `public_chat` world event with the text. The rule engine subscribes to it and fires Heard rules on candidates from a chunk index of placed listeners, plus grid-wide and carried listeners; the step and Heard indexes are rebuilt only when an item update changes what they read: its footprint, carrier, audible radius or its step, range or Heard triggers. Updates such as a shown variable keep them. The client keeps its draft until the matching `chat_submit_result`, preserving edits if an older result arrives.
- `chat_message`: append/readable status; optional system sound class.
- `createAnnouncements` records each buffered line immediately and groups polite speech in a fixed 16 ms window starting at the first line. When the grid opens a question such as rule Choose or Ask, the controls are available immediately and the question uses the same polite speech path as chat and Say. Questions do not add history entries.
- `audiogame-utils` sends announcements to the screen reader by default on every platform. Each live region keeps its line until replacement or four seconds. Repeating a line clears the region before rewriting it so screen readers can detect the update. Interrupting feedback flushes pending polite speech to the live region before its own update. With [built-in speech](controls.md#announcement-output), incoming lines queue behind current speech. Interrupting feedback, such as history review, cancels speech including any pending batch. Switching output or disconnecting stops speech without clearing history. Changing accounts clears history as well. Each tab owns its speech queue and reads the saved output mode when it loads.
- Connect primes the browser voice from the user gesture. The client uses screen reader output while no voices are listed and the browser default if just the selected voice is missing. A synchronous speech failure falls back to the screen reader for this page without overwriting the browser's saved preferences in `chgrid-announcements`.
- `private_message` appends a private line to the sender's and recipient's own chat histories and plays `private.ogg` on delivery.
- `item_upsert`: replace item snapshot and resync item runtimes.
- `item_remove`: remove item and cleanup runtimes.
- `item_action_result`: success/error status for actions.
- `item_use_sound`: route a positional one-shot through the shared world-audio path.
- `item_piano_note`: starts synthesized remote notes when the Item layer is enabled and releases their voices even if the layer is muted afterward.
- `item_piano_status`: structured piano mode/record/playback transitions (client runtime state).
- `elevator_status`: track local elevator entry, travel, arrival, and exit state.
- `structure_upsert` / `structure_remove`: apply live wall-run changes used by World Builder and audio rendering.
- `structure_action_result`: announce World Builder mutation success/failure.
- `world_sound`: route a server-validated positional structure contact sound for another user's blocked impact or successful crossing.
- `pong`:
  - positive `clientSentAt`: user ping response (`P` command)
  - negative `clientSentAt`: internal heartbeat response

## Stale Connection Recovery

- Voice recovers independently when LiveKit disconnects while the grid session is running. It requests fresh credentials for up to three recovery attempts, with waits of 2, 4, and 8 seconds. It never rejoins with a cached token. After the final request it allows eight seconds for credentials to arrive; a received token cancels that timer while joining. Exhaustion reports failure and asks the user to disconnect and connect to retry.
- Successful voice recovery announces “Voice reconnected.” and resets the attempt limit. Intentional cleanup cancels pending requests and prevents an unfinished join from reviving the voice session. The existing processed microphone track and peer subscription rules are retained during recovery.
- When LiveKit reconnects its existing room, the client publishes or replaces any microphone track acquired during the interruption before announcing recovery. Publication failure starts the same bounded fresh-token recovery; completion after cleanup or room replacement cannot affect the current session.
- Speaker selection applies to the Web Audio context that outputs voice, item, and effect sounds. The selector is disabled when the browser lacks Web Audio output-device selection.
- Muting disables capture and the processed track sent to LiveKit. The browser discards buffered microphone effects, including the loopback monitor’s copy. Unmuting starts with fresh audio and keeps the selected effects and monitor setting.
- An unplugged microphone is announced and capture falls back once to the default input. Replacement preserves user mute and voice permissions; failed fallback reports the unavailable microphone. Late captures after cleanup or a newer device selection are discarded. Device lists refresh on device changes while Settings is open.

- If websocket closes unexpectedly, client starts reconnect flow immediately.
- While running, client also sends heartbeat `ping` every 10 seconds (fallback for silent half-open cases).
- Two consecutive heartbeat intervals without a `pong` start reconnect flow; one missed interval is tolerated. A received pong resets the miss counter.
- Reconnect flow makes up to 8 attempts, then asks the user to press Connect. The delay before attempt n is min(30 s, 5 s × 2^(n-1)) with ±20% jitter so clients do not retry in lockstep (about 5, 10, 20, then 30 seconds; roughly 3 minutes in total). Each retry message states the next delay.
- Returning to a visible tab brings a waiting retry forward without exceeding the attempt limit.
- Each attempt waits for a complete server welcome: socket opening has a 10-second timeout, followed by an 8-second welcome timeout. Saved-session authentication uses the same welcome deadline.
- Disconnect, logout, and a new manual connection cancel pending retries and connection attempts. Closed, failed, and replaced sockets cannot affect a newer attempt; welcome timers are cleared when their attempt finishes.
- Receiving welcome completes reconnection before microphone setup, so a microphone permission prompt does not consume another retry.
- If reconnect lands on a different `welcome.serverInfo.instanceId`, client announces server restart.
- Connect/reconnect status message is emitted from `welcome` and includes server version.
- Publish the web app and grid from the same release so the browser and server report the same version.

## Carried Item Presentation

- `H` announces all items held by the local player or says they are holding nothing.
- `L` and `Shift+L` announce a user's location and direction. `H` lists the player's own inventory.
- Disconnect stows all carried items under the account (`ItemService.stow_carried_items`) and retires their rule firings and cooldowns before its first await. It then waits for the old tasks to finish. A new firing after recovery is independent of that cleanup.
- Admission puts items back in the client's hands before the welcome snapshot (`ItemRuntime.bind_inventory`). It records their IDs and shows other players only those items still carried by that session. An item returned while the welcome is in flight sends its own update once. The owner receives it after the welcome.
- Saves and checkpoints record held items under `holderId`. Checkpoints require platform support only for items on the grid. A restore rebinds inventories for both joined and admitting players. A lower carrying limit does not discard existing inventory.
- `ItemRuntime.recover_orphaned` places missing holders’ items on supported ground using `ItemService.resting_place` and the drop footprint check. Account deletion recovers offline inventory immediately. If the deleted account is connected, its items return on disconnect, including during a failed admission. Disconnect skips publishing items already recovered by an administrator. Startup applies the saved start square before recovery and saves the corrected items. Checkpoint restore recovers items before publishing the world. If an item fits nowhere, the grid logs a warning and keeps it available to administrators.
- **Administration > Recover stowed items** uses `admin_interaction`. The grid lists offline holders with `admin.open`, lists their items with `admin.recover.holder`, and offers destinations with `admin.recover.item`. Each step requires `item.recover`. The grid rechecks the holder, item and destination before applying `admin.recover.place` or `admin.recover.return`. Placement uses the administrator’s square. A return requires a different, existing owner with a free slot. It goes to the owner’s connected or admitting session, or into their offline inventory. An online owner other than the acting administrator receives a private system message.
- Pickup enforces `items.max_carried_items` from server config, default `50`. Every held item follows walking, teleport, and elevator travel. The grid moves held items with their carrier but sends no item update per step: each web app moves an item whose `carrierId` matches an `update_position` to that square, endpoints included. Pickup, drop and hand still send the item, and late joiners get carried items at the carrier's square in their snapshot.
- The Use and Secondary action shortcuts choose among applicable items on the current square, doors, and elevators. Held items offer their own Use and Secondary actions through `H`. `Shift+D` selects from pickups on the square and drops from inventory.
- A committed inventory acquisition emits one pickup cue at the acquiring player's position. It shares footstep range and environment routing for the player and nearby listeners. Planned moves, Create item and Exchange record the recipient on the inventory plan when items go into their hands. Publication plays the cue once after committing the plan.
- The item list and map actions can edit, duplicate, or transfer ownership of a selected ground item from any square. The server checks each action's permission and the current carrier. Duplication creates the copy at the caller's position and validates placement there. Pickup and deletion of ground items require the player to be on the item's square.

- Selecting “Hand to user” requests eligible recipients from the server: online, on the same floor within five grid squares (Chebyshev distance), with pickup permission and a free carrying slot. On an incline, the same floor means the same incline at the same elevation; someone on the floor beneath a ramp is not eligible. Selecting a name sends the hand request; the server rechecks eligibility before moving the item into that user’s hands, leaving ownership unchanged.
- “Transfer ownership” works for ground items and items in your hands. The recipient list includes offline accounts and selecting a recipient opens a confirmation. The item keeps its carrier and position. Recipients can be anywhere and can already be holding their maximum number of items.

## Authorization Runtime

- Server enforces item/chat/nickname/voice/admin/World Builder permissions for each packet.
- Role and permission changes apply live to connected users without reconnect.
- `voice.send` changes queue a LiveKit participant grant update and are pushed through `auth_permissions`. The browser mutes locally on revocation and requests fresh credentials when grants change. Current permissions and the user’s mute setting are reapplied after microphone setup or replacement.
- The server retires a connection's LiveKit identity on logout, ban, account deletion, takeover through password login or an explicit saved-device reconnect and signaling disconnect. A resumed signaling connection receives its own media identity. Media administration runs outside the world gate, with eight operations per batch, a three-second request timeout and bounded retry backoff. Failures and recovery are logged without credentials.
- Self-hosted LiveKit can accept an earlier JWT until its 15-minute expiry. Changed restrictive grants and retired identities are therefore reconciled every 30 seconds through that expiry, including after an initial participant-not-found result. A stale-token reconnect may pass media before the next reconciliation. Administration outages extend that interval. The retry queue is in memory, so a signaling restart clears the queue and previously issued credentials remain bounded by their expiry. Healthy authorized participants require no periodic administration calls.
- Successful role creation/deletion triggers a fresh `admin_roles_list` request so menus reflect the server’s current roles.

## Floors And Elevators

Elevators are World Builder structures, listed under **Elevators**. Each one has a name, an ordered route of stops, each an `x, y, z` square, an open-door time, a speed, and its own sound with the standard emitter settings and effects. A new elevator starts with one stop at the builder's square, parked there. The stop takes the name of the smallest named region there, or is left blank to use the floor's name. One stop is valid work in progress; more are added in the stop editor. **Stops** opens the stop editor on a saved elevator: add the builder's square, set a stop's X, Y and Z, reorder, bypass or remove. Each change is checked as a whole elevator and refused while the car is busy. Two stops may share a square while the route is being built; World issues lists them. A stop may have a name, which the grid announces in place of the floor's name wherever the stop is named; renaming doesn't count as a route change, so it is allowed while the car is busy. A bypassed stop is a waypoint the car passes but never serves: it can't be called or chosen, isn't offered in the stop chooser, and needs no platform. The grid applies the same served-stop check when it offers the elevator and when it handles a use, status or stop request, so a request sent from a waypoint is refused; a request queued before its stop was bypassed is skipped. Work in progress may have a single stop or serve fewer than two; such an elevator is listed in **World issues**, and riders can still board and leave at a served stop. The car travels in a straight line between consecutive stops at **Speed** squares per second, passing stops on the way without opening, so a trip's time is the route's length over the speed. Stops in one shaft are described by height, up and down; on any other route by coordinates, forward and back. Stops can change only while the car is parked and empty with no calls waiting; a removed landing parks the car at the nearest new stop. Two elevators can't share a stop. An elevator with no stop on a platform can be saved, and is listed in **World issues** until one is added. Each other stop without a platform is listed too, since riders leaving there land on the platform below or stay aboard.

Use on a stop square calls the car or opens its door, and on board it acts on the car. Boarding and exit wait for the opening sound. Secondary use reports the car's status. With two served stops, boarding selects the other one. Three or more open the stop chooser, which Choose floor reopens. Dismissing the list leaves the player aboard. Calls and rider choices join one server-owned queue in acceptance order, with duplicate stops coalesced. The opening chime is up when the next requested stop comes later in stop order and down when it comes earlier. With nothing requested it is up, except at the last stop.

Exiting a fully open car clears cabin membership only when a supported landing can be found. An open-air stop lands on the highest platform strictly below that stop's X/Y, including elevations absent from Stops. If there is no platform below, the rider stays aboard. Facing and carried dimensions are preserved, and final placement is persisted and broadcast.

The grid saves an elevator's settings and its last landing (`landingStopId`). The car's state, queue, travel position, door phase and stop chooser travel as `live` in `elevator_upsert` and are never saved.

- World positions use integer `x`, `y`, and `z`. Ground is `z=0`; the second floor is `z=40`.
- Player facing uses eight headings in degrees: `0` north (`+y`), `45` northeast, `90` east (`+x`), `135` southeast, `180` south, `225` southwest, `270` west, and `315` northwest. Turns in either audio mode change facing; movement, blocked movement, teleports, and elevator travel preserve it.
- Normal movement and client-requested teleport packets must keep the server-owned `z`. Elevators and server-authorized item teleport transitions can change floors.
- The client renders only the current floor. Item lists and interactions are current-floor only; the user list remains global and names each floor.
- User-list teleports can cross elevations. The server checks the platform at the requested X, Y, and Z before placing the player and their carried items. Ordinary walking stays on the current elevation.
- List teleports take one second per 20 squares of 3D distance, up to three seconds. Travel between platforms plays the travel cue and sends one landing request at the end.
- Presence snapshots and position updates include a server-authoritative `acousticZoneId`. A user belongs to a floor zone while outside and to an elevator-cabin zone after boarding, including during travel.
- Other passengers and people within hearing range on the same landing hear who entered or left the elevator. When someone exits over a gap, the announcement comes from the departure landing.
- Outdoor voices can be heard across elevations within their 3D hearing range. Voice subscriptions follow the grid's three-dimensional range, wall transmission and cabin connectivity. Closed cabins transmit 25 percent of outside sound through an 800 Hz low-pass filter, using the shared wall barrier curve. Opening interpolates that barrier to full transmission and closing restores it. Sound passing between two separate closed cabins crosses both barriers. Occupants of the same cabin remain connected during travel.
- Each elevator runs its own route, travelling in straight lines between its stops in any direction. Calls, doors, queueing, travel, rider movement, and carried-item movement are server-owned. Carried items follow their rider: the grid sends no carried-item updates during travel, arrival, exit or recovery, and each web app moves them with the rider's position.
- Opening and closing are explicit server-owned, non-traversable states whose durations match their sound assets. After opening finishes, the fully open dwell uses the elevator's editable `doorOpenSeconds`; after closing finishes, travel takes the elevation difference divided by editable `speed`, default 10 Z units per second. The default open dwell is five seconds. During travel, riders are broadcast at progressively changing intermediate heights and belong to neither floor.
- On arrival, riders and carried items reach the landing as the doors begin opening. Riders hear the direction chime in the cabin while landing audio fades in through the opening doors. On both arrival and manual opening, the chime starts immediately before the door clip. It announces the next queued trip, defaulting to up except at the highest configured stop. When opening finishes, the server marks the door open and sends the arrival announcement. A rider who remains after closing must reopen the door, wait for opening to finish, and use again to exit.
- The door open and close sounds are heard equally from inside and outside; the door's passthrough curve applies to everything else. The web app loops the built-in interior ambience from a randomized file offset, and plays the elevator's own sound at the car. Passengers hear it at full cabin level. Nearby listeners hear its attenuated sound at the cabin's current travel height, then hear it open to full transmission as the doors open.
- Continuous floor item emitters, radios, and voices crossing between a cabin and its current landing use that same door-transmission ramp. Continuous sources remain alive through the ramp instead of restarting at each door state. Closed and moving cabins remain connected within range so passing-floor sound fades with physical distance. All listeners hear ambiance volumes within their three-dimensional Fade distance, using the nearest XYZ point and shared acoustic routing. This includes flat volumes with equal Start Z and End Z and exact listener positions on inclines.
- On startup, every car is closed and idle at its last landing.
- If a timer fails, the car parks closed at its last completed stop and clears its requests. Riders and their carried items return there. If that stop opens into air, the server releases riders onto the highest platform below that stop or uses the world spawn when there is none.
- Rider recovery checks the actual platforms and uses the world fallback when needed.

## Disconnect/Cleanup

On disconnect:

- Close signaling.
- Stop heartbeat monitor.
- Stop local media tracks.
- Cleanup peers and all audio runtimes.
- Reset UI/mode state and lists.

The server releases the user's item runtime state, saves their position and last-seen time, and drops carried items. Each step is logged and skipped on failure; other users always receive `user_left` and the logout message.

## World State Files

Named regions and ambiances have inclusive X/Y/Z bounds stored in `regions.json` and `ambiances.json`. Saves and checkpoints with a `floorZ` field load as equal Start Z and End Z. World Builder mutations require `world.structure.edit`, validate ordered signed endpoints, and broadcast canonical upserts/removals. World issues lists named regions with no platform in their elevation span. Location readouts put coordinates first, followed by containing regions ordered by inclusive volume, name, then stable ID, and finally the platform name when present. Region events and environmental effects use the live spatial point of a climb or elevator ride. Each ambiance uses one listener-relative acoustic anchor over its entire volume.

The server keeps world state in JSON files in the configured state directory: `items.json` (the configured state file), plus `platforms.json`, `structures.json`, `regions.json`, `ambiances.json`, `travelators.json`, `inclines.json`, and `piano_songs.json` beside it. Each save rewrites a whole file through a synced temporary file and a rename, so a crash mid-save leaves either the previous file or the complete new one. Saved files are readable and writable only by the server's account.

If saved platform geometry is corrupt, startup stops so the remaining files can be recovered against their authored map. If one of the other files can't be loaded at startup, including when one entry in it is invalid, the server renames it to `<name>.unreadable-<UTC time>` (for example `items.json.unreadable-20261119T012014123456Z`), logs an error naming the new path, and starts without that state. Later saves create a fresh file, so the unreadable copy stays available for recovery. If the state file is a symlink, the copy lands beside the link's target under the target's name, and the link is kept. To restore it, stop the server, repair the copy, and rename it back. If the file can't be set aside, for example because the state directory can't be accessed or the configured path isn't a regular file, the server logs an error and doesn't save that state until it restarts, so the original is never replaced. Only a missing file counts as a first run.

## Runtime Components

The browser's `WorldState` owns accepted items, peers and world geometry. Welcome,
restore and disconnect replace its snapshot once; entity deltas go through
`upsert`/`remove`, which publish typed changes containing the previous and current
records. Consumers read the owner's maps without mutation methods. A restore
retains peers and omitted platforms, while a new welcome clears omitted old-grid
records. Restore cleanup runs against the previous world before the replacement.
Item playback receipt timestamps are installed at ingestion and survive local
presentation updates, including interpolated car height.

Ordinary recording emitters receive a grid-owned sequence and elapsed time on
their item projection. The clock restarts when the emitter is enabled or its
source changes; movement, carrying, volume, speed and tempo edits preserve the
sequence. Listeners use packet receipt age and loaded media duration to seek into
the current loop or wait out its remaining gap. A speed or timing edit
reinterprets the current grid elapsed time using the accepted setting. Seeking
happens on metadata load, playback resume, or a timing edit, not every audio
frame. The grid does not send periodic playhead packets or maintain listener
timers. Playlist advancement keeps its existing clock, and radio stations do not
use ordinary emitter synchronization. Streams and media without usable duration
remain best effort.

`PlayerState` owns the accepted local identity, pose and occupied elevator. A
position packet commits its complete pose in one operation and returns position,
heading, floor and acoustic-zone change flags for presentation. Held keys and the
movement cadence remain in the input controller. Disconnect clears the session
identity and enclosure without discarding the locally chosen nickname.

`SessionState` owns effective command offers, capabilities, authoring catalogs,
text policy and other connection projections. It installs a welcome or permission
refresh as one update and publishes a typed previous/current notification.
Version preflight cannot install gameplay state. Disconnect and a new connection
attempt clear the old grants and catalogs; they do not reset device preferences.
Authentication credentials and media resources remain in their focused session
controllers, rather than being copied into the world or interface state.

Item target and property selection belongs to `ItemInteractionController`'s
`ItemSelection`, shared with its property editor. The field editor owns the
active edit and its pending request; there is no duplicate active-field key on
application state. Typed `WorldState` notifications reconcile item selection,
retire removed-item drafts, and present changed selected values through the
editor and package formatter. Networking only commits the accepted records; it
does not inspect the current menu or selected property to decide feedback.

- `Delivery`: routes typed packets to one client or the authenticated roster through a transport. Production uses the websocket transport; server tests use a recording transport so delivery and fanout assertions do not patch server internals. A websocket send that cannot finish within 5 seconds means the client stopped reading; the server aborts that connection so broadcasts, which wait for every recipient, keep flowing.
- `PeerManager`: LiveKit room lifecycle and remote track attach.
- `RadioStationRuntime`: shared stream sources + per-item output/effects/spatialization.
- `ItemEmitRuntime` handles looping and spatialization for item emitters. The server composes editable emitter properties and validation into eligible item plugins. Radio stations have their own playback path. Signs and whiteboards have no emitter.
- `AudioEngine`: shared audio context, sample playback, effects, and voice graph.
- `WorldAudioRouter`: shared policy and playback entry point for sampled positional world events.
- `AcousticZoneRuntime`: shared zone connectivity and opening/closing transmission gain.

## Ambiance audio

The server persists authored ambiance volumes and supplies the sound catalog. Welcome replaces the client's region snapshot; live upserts/removals update it without restarting the session. The ambiance builder keeps pending property edits separate from that snapshot so rapid adjustments build on the latest requested value. Each ordered update action result retires one pending edit, including rejected edits; welcome clears pending edits for the new session. Each active loop uses the nearest XYZ point on its volume, including when Start Z equals End Z. Exact incline positions use the same distance and acoustic routing; there is no floor-only admission rule. Inside is centered at the configured volume; outside uses `(1 - distance / fadeDistance)²`, clamped to silence beyond Fade distance. Ambiances follow the same movement and turning rules as other positional sounds. Leaving range fades the existing loop to silence before releasing its graph. Regions can overlap. Wall and acoustic-zone transmission applies at that nearest point before the shared standard/HRTF panner. The World layer controls all ambiance loops, and disconnect releases them.

## Item teleport transitions

A rule's **Teleport** action calls `ItemRuntime.teleport_actor`, which validates the destination, refuses an elevator rider and runs a two-second transition. A refusal is told to the person and ends the rule (`RuleKind.stops_rule`). The client fades location audio out for 1000 ms, waits for the server's position change, then fades the new location in for 1000 ms. It never interpolates through intervening squares or sends a completion coordinate. The server moves carried items with the user, preserves facing, persists the new position, and blocks movement and further item use until completion. Disconnect cancels the task and retains whichever endpoint the server has reached.

The world-audio transition bus tracks its scheduled gain using the audio clock, including when no source is active. Arrival pins this bus to silence before starting the destination fade, so newly loaded radio streams follow the same fade as existing sources.

### Teleport audio preparation

Before the start phase of any teleport, `WorldAcoustics.prepare_route` sends the traveller plans for the sources heard at the destination and, on a list trip, for every source heard along the route, traced from the nearest sampled route point. The same packet's `preparedIds` names the sources to open in advance: the destination's, and route sources the listener stays in range of for at least one second (`MIN_ROUTE_DWELL_MS`). A fast trip therefore plans a source it passes in a fraction of a second, so one already playing stays audible, but does not open it. The listener's canonical position, admission, voice paths and gameplay triggers do not change. The next committed position for that listener, at arrival or cancellation, drops the route and withdraws plans it no longer hears. Disconnect and world restore drop it too.

While a transition is active the browser opens the prepared item and ambiance sources at once and keeps them loaded for the trip. It opens no other new source until arrival. Prepared sources stay silent until their spatial and transition gain allow, play as the listener passes them, and keep playing without a restart on arrival. Sources already playing at the origin carry on until the listener leaves their range. A source whose playback starts late joins normal playback. A world reset clears the prepared set.

Door controls send an interaction intent instead of choosing a lock or door operation from a client snapshot. DoorRuntime resolves the operation after side/revision checks. Its private keypad sessions carry opaque IDs for correlating browser input. World replacement and disconnect clear temporary PIN input.

Connection changes and world restores invalidate pending world edits and confirmations, so a stale editor cannot mutate a newly connected or restored world.

Travelator transport uses a server task rather than the render loop. The task and packet-driven walking share platform validation, wall/door collision, canonical position delivery, saved position updates and carried-item synchronization. Automatic transport is separate from held-arrow timing, but both mutate the same confirmed player position. The world mutation gate prevents a belt tick from racing an exclusive checkpoint restore; shutdown and restore drain the task before replacing transient boarding state.

World runtime work uses `RuntimeTasks`, with item/session ownership and a shared
monotonic clock interface for cooperative waits. Closing or canceling an owner
cancels its registered tasks before yielding, then joins their cleanup. Domain
state such as elevator phases and piano sessions remains in the owning runtime.
An owned callback can initiate teardown: its siblings are canceled and joined,
while that callback finishes cooperatively. A periodic caller stops after its
current callback; a one-shot caller returns after completing teardown. The task
owner remains reusable, allowing restored runtimes to start fresh work.

World runtimes declare `event_subscriptions(services)` as tuples of typed
`RuntimeSubscription` records. The dispatcher binds them under `runtime:<type>`
and releases them on shutdown. Dynamically subscribed work uses `item:<id>` or
`session:<id>` ownership; deletion and disconnect retire the corresponding scopes.
Committed movement, item updates/removal and wall/door changes are observed once
before broadcast fanout, even with no recipients. Admission, accepted item use,
disconnect and restoration have explicit lifecycle notifications. Recipient
projections never produce extra internal events.

Subscribers run serially in registration order. Derived events are depth-first;
membership exits are sorted before entries. Releasing a subscription immediately
prevents its remaining callbacks. Observer errors are logged and isolated;
cancellation propagates. Subscribers read committed state and schedule owned work;
they must not mutate world state inline or republish their triggering event.
Reentrant cycles of the same event are rejected within each publishing task;
independent operations can still publish their own committed changes. Door events
identify the changed door as `entity_id` and its wall as `related_id`. Door
properties, revision and placement are compared; unrelated wall properties and
repeated snapshots cannot manufacture door changes.
Scheduled `perform_item_use` enters the world gate and rechecks the live session,
expected item version, budget, permissions, proximity and ordinary use rules.

Region readouts and membership use the same indexed `RegionService.at_position`
query. `services.proximity.watch` indexes a stable source and an inclusive
spherical range, using the shared acoustic distance rule. Proximity represents
distance; wall transmission remains part of acoustic rendering. New watches seed
existing occupants without synthetic entry, then report real crossings. A watch
whose position or carrier provider fails retains its last membership until a
successful sample. Other watches still receive crossings, and the first failure
identifies the owner and watch in the log. Source
updates reevaluate nearby and prior occupants through spatial indexes. A watch
can declare its current source actor; movement updates actor and attached source
bounds together, preventing false crossings for its own carrier. Source updates
rebind this relationship after a handoff. Source deletion, owner release and
restoration remove their watches. A restore clears memberships once and silently
seeds corrected positions before publication, so the following position broadcast
cannot manufacture a second entry. It emits `world_restored` after reconciliation
and service restart succeed. A failed reconciliation resets the baselines and
reenables normal observation without a success notification.

The executable [counter runtime example](examples/item-type-sample/runtime.py)
composes these APIs: its validated `counter_arm` request offers an explicit
session-owned trigger that runs the ordinary counter use action when that actor
leaves and reenters the source square. It checks the version again when executing,
so an authoring edit or permission change after arming cannot bypass current rules.
Clock/radio polling starts immediately; door/travelator polling waits one interval
before its first tick. These existing loops use fixed delay after each completed
tick, so slow work never overlaps or catches up in a burst. The scheduler also
offers explicit fixed-rate deadlines that skip missed intervals. Wall-clock clock
announcements and external radio metadata deadlines retain their own domain time.

Item runtime construction is synchronous and idle. Per-package registration scopes
own synchronous releases, including constructor subscriptions, so validation failure
can roll back immediately. Async startup and shutdown share a lifecycle lock;
partial startup drains every started package, including the failing one. Temporary
shutdown remains reusable for restoration, while permanent disposal also releases
constructor resources. Package cleanup failures cannot skip another package, and
cancellation waits for the cleanup already in progress. Position recovery, item
session release, control refresh and acoustic phases use typed optional hooks.
Server teardown drains the websocket context and outstanding connection work,
then stops services in dependency order. It flushes durable world state before
disposing constructor registrations and closes authorization storage last. A
cleanup failure is logged without masking the original startup or stop cause or
skipping a later cleanup step.

Revision-bound World Builder projections adapt the existing wall, door and ambiance catalogs to live entities. The grid applies geometry changes through the current inspection and checks the displayed revision before an absolute edit or deletion. Permission checks precede inspection, mutations consume their normal world-edit budget, and post-broadcast replies refresh from current canonical state. Door PIN writes continue through DoorRuntime, with hashing and final permission/parent checks before publication.

Piano item use enters a dedicated keyboard mode in the browser client. Shared
presentation bindings map physical keys to base notes and command IDs. The grid applies the piano's current octave and remembers the accepted pitch until release. The browser uses its pitch map for immediate local synthesis. Held-key ordering and mono fallback use the device clock. Peer and playback packets carry the accepted pitch and instrument settings. The
server owns recording, saved playback and bundled demo scheduling. Runtime cleanup
emits final note-offs even if the item was removed; canonical source removal also
terminates local voices.
Travelator and incline authoring share one server request flow and use
server-projected fields for the browser. Draft edits are validated stateless previews; persisted edits include the
last opaque revision so concurrent turns cannot reinterpret an endpoint on a new
axis. Only canonical upserts update the world's travelator collection. Editor
responses update the active projection and value announcements, using the shared
property controls and preserving rejected typed input.

### Contextual item property changes

Piano preset and octave shortcuts use the same correlated property-update queue as
the item editor. Repeated adjustments start from each accepted canonical value.
The client does not alter item parameters or preview a setting before acceptance;
permission failures leave the shared item unchanged. Replies from an earlier use
session cannot announce, preview, or consume a newer session's pending change.


Elevator door phases begin on the server before their state and sounds are
published. Outbound items sample that phase's elapsed and total duration, so a
listener joining or reconnecting during a phase renders the remaining fade.
The browser interpolates locally for continuous playback. Cabin and landing
passenger notices are targeted by the server when boarding or leaving succeeds,
including an exit that falls to a lower platform. Chimes and door recordings
continue to use the existing server sound packets and direction selection.
### Use text delivery

`ItemRuntime.send_item_text` delivers item text to a scope, nearby by default. Nearby uses `WorldAcoustics.item_listeners`, the same range and footprint admission as the item's use sound. Region compares named-region membership at the item's sound source, which is the carrier for a held item. Everyone uses the ordinary broadcast. Secondary use and a rule's **Say** use the same delivery: `RuleEngine.say` passes its **Where** as the scope (`grid` becomes everyone) and excludes the actor for **others**, so each reader gets one line. Packages reach it through `RuntimeServices.send_item_text`.

### Item rules

`ItemRuntime.has_use_action` and `has_secondary_action` decide both the offered **use** and **secondary_use** actions and whether a use packet is accepted: a native use or secondary handler, or an enabled rule with actions on that trigger (`RuleEngine.offers`), whatever its conditions. `ItemRuntime` calls `RuleEngine.fire("used" | "secondary_used", item, client, result_text)` after sending the use or secondary-use result; a rule-only secondary use sends an empty successful result and fires its rules. Every committed position broadcast reaches `WorldRuntimeEvents.moved`, which calls `RuleEngine.stepped` with the previous and new positions when the square or floor changed. A packet with `movement` set, for a walk or travelator, is directional. Teleports are not, so they carry no sides. Inside an enclosure such as an elevator car, positions update hearing only: steps, range triggers and region membership wait until the rider leaves, then run once from where they boarded to where they land, with no sides, so passing a floor inside the car triggers nothing. `stepped` reads candidates from a 16-square chunk index of placed items with enabled step or range rules, each listed in the chunks its footprint plus its widest range reaches. Item upserts, removals and restores mark the index for a rebuild before the next movement, so the work per move depends on the triggers near either end, not on the world's size. It fires `stepped_on` with the sides the walker came from on each item they entered, and `stepped_off` with the sides they moved toward on each item they left. Range triggers compare the three-dimensional distance to `list_item_point`, the item's nearest occupied point, before and after. A trigger kind's `matches` compares those sides with its **From** or **Toward** field. The firing runs as an owned task keyed by the item (`RuntimeTasks`), so deleting the item or restoring the world cancels it and clears its cooldowns. Each rule takes the shared world gate while it checks and acts, like a packet handler, so a checkpoint or restore waits for it. The **Wait** action lets go of the gate while it waits and takes it again before the next check, so a checkpoint or restore never waits behind it. **Run now** starts the same owned firing for one rule and sends its trace to the person who asked as well as to watchers. For each stored rule id the engine rereads the item's current rules, so a rule removed while an earlier rule's action yielded does not run. It skips rules with an unknown kind or an author who has lost `item.rules`, then applies the rule's cooldown and the item's limits: 100 rule checks and 10 firings per 10 seconds. A firing counts only once its conditions pass. Conditions run in order; the first that fails stops the rule. When they all pass, the cooldown starts and once-per-person memory is recorded before any action runs, so an overlapping firing sees them. Before each action the engine checks again that the item still exists, that the stored rule is unchanged and enabled, and that the author may still edit rules. An edit, switch-off or deletion stops the rest of a running firing; the next trigger uses the new rule. Actions aimed at an actor who has left are skipped. Each firing returns a trace, sent to sessions whose `rule_watch` is the item and who may still edit that item's rules. Rule kinds are `RuleKind` records discovered from `server/app/item_rules/kinds/`; their field metadata both validates stored arguments and drives the rules editor. The editor (`server/app/item_rules/editor.py`) builds every screen as an item interaction view, so a new kind needs no web app change.

Variables and saved memory live in `WorldItem.ruleState`, which is persisted but excluded from packets and revision. Per-visit memory lives on the session (`ClientConnection.rule_visits`).

The **Choose** action can offer current one-shot sound-library resources. Its answer is the selected stable library reference, which later actions can use as `{result}` or save through **Set variable** for `{var:name}`. **Play sound** renders that value, then resolves it against the current library. It accepts a stable reference or a unique case-insensitive display name, and requires an eligible recording or playlist before playback. A missing or ambiguous name, removed source, empty playlist, stream or arbitrary URL stops the action with an actionable diagnostic in the rule trace; the grid does not accept a stale prompt choice. A typed display name in the Sound field is normalized to its stable reference when saved.

### Ordinary item interactions

An item plugin can return an interaction view from use/secondary use and expose
an `interact(item, action, value)` callback via `build_item_module`. Views use
shared list/text/confirm descriptions; clients only present them and return
opaque actions. `ItemRuntime` rechecks permission and current item access for
every request and persists validated plugin mutations through the normal item
path. Read-only navigation does not consume the edit budget. Message conflict
context stays unchanged while a text or confirmation view is open. The shared
`client/src/items/fixtures/ordinary-interaction.json` and a test-only review-note plugin
exercise a second interaction without another production client mode.
Opened ordinary views and piano mode have one server-issued session ID per
connection. Typed deliveries for that actor's confirmed position, the active
item's upsert/removal, or changed permissions recheck canonical availability.
Walking between squares of the same widget keeps its view; leaving its footprint,
entering an incompatible cabin, moving/removing the item, or losing item-use
permission closes it. A server-only `requiresProximity` view policy can opt an
ordinary interaction into remote use. Property editors are separate remote
sessions and keep their unsaved drafts.

Closures and explicit exits carry the exact session ID, so old messages and late
dialog responses cannot close or submit against a reopened view. Close,
reset, replacement and disconnect clear identity before piano note/recording
cleanup awaits. Cleanup releases accepted notes even after permission revocation,
without recursively closing the session when finalizing a recording updates its
item. Clients render the targeted closure rather than infer its validity from
local coordinates; no polling or per-frame requests are required. Local command
palette and help return paths also discard only a matching ended session, so
Escape cannot reenter its old mode.

Platform and region public snapshots attach transient server editor projections.
Existing editor writes carry the displayed entity revision and a semantic scalar
field. The server checks that revision before applying canonical geometry and
returns fresh controls on rejection. Typed edits and confirmations retain their
original revision while incoming world packets continue to be processed.

Browser walking sends server-validated intents. Held arrows and WASD
encode compass input plus the local facing-relative preference. The server uses
its current player position and heading after earlier turns and belt pushes,
validates the step, and tags accepted position packets with the movement cause.
Only changed, confirmed walking/belt positions produce local arrival feedback.
The grid emits each walking, entrance or boarding sound once. Repeat positions and rate-limit corrections leave both movement audio and item/door discovery quiet.
Nickname editing submits the draft to the server for canonicalization. The
server validates and reserves stored display names before welcome, using the
same Unicode lookup key for duplicate checks and private-message addressing.
Clients use welcome text-policy limits and display canonical nickname packets
without local character removal or truncation.
Door choices are projected from the four neighboring canonical wall edges.
Delivery has narrowly registered event projections for position and authored
world changes. After a selected event reaches a client, its changed door choices
are delivered directly to that client. Follow-up packets do not trigger another
projection. Unrelated traffic and other players' walking do not refresh the
listener's door choices.
C, connected-user and item lists, held-item announcements and nearest-target
readouts request a canonical opening-time snapshot from the grid. Navigation
stays local after the response. A late response from a previous screen or world
is discarded. Selecting a target still resolves its current position and grants
on the server. This avoids regenerating all users' item and location lists for
every movement packet.

Arrival discovery is projected only for the player whose canonical placement
changed, after the position packet. Its server-maintained feature IDs prevent
repeated item announcements while crossing a multisquare widget and permit a
fresh announcement after leaving and returning. The same reachable platform exits drive ordinary platform movement, exits from incline steps and navigation discovery. An exit appears only when the next platform is reachable at the exact elevation without a blocking wall. Continuing on the same platform produces no exit notice. The server includes platform names and exit directions in ordered arrival entries, after nearby items. Crossing a connection omits its immediate return exit and the crossed door from that square's automatic arrival. Movement supplies the actual crossed unit wall edges, including the landing edges of a long or height-changing incline step. Those notices become eligible again after leaving the arrival square. Other exits and doors remain eligible, and deliberate inspection still describes the connection. Teleports preserve destination discovery. The browser's Navigation layer controls their automatic speech and shared spatial tone. Item and user entries still play their own cues. Stepping onto a served elevator stop adds the elevator's name, followed by the stop's authored name when it has one, as a navigation entry with zero direction, so it plays the centered discovery cue under the Navigation preference. Bypassed waypoints are not landings. A rider keeps their car's feature while riding, so passing stops and stepping out at one are not new discoveries; leaving the stop's square and returning announces it again.

### Inventory plans

Create item, Consume item, Exchange, Duplicate, Delete and stack splits and merges change inventory through `app/inventory.py`. Exchange plans the payment and then the delivery in one plan. A planner (`plan_issue`, `plan_take`) records new items, quantity changes and removals in an `InventoryPlan` without changing anything, reading the world as the plan would leave it, so a payment's freed slot can take a delivery in the same plan. `Inventory.apply` re-checks each touched item's carrier and quantity, stages package resources for new copies such as a piano's recording, and applies the plan in one synchronous step with no await. Handlers share one event loop, so that step is the commit boundary: nothing else sees half a plan or spends the same units. A failed stage releases what was staged before anything in the world changes. Removal cleanup, saving, publication and the person's notes follow the commit, in a task the inventory owns, so a canceled caller (such as a rule whose own item the plan removed) can't stop them halfway. Other handlers run during that work, so `broadcast_item` always sends an item's current state and skips an item already removed, and per-client delivery keeps each recipient's packets in call order. Restoring the world first waits for this work to finish, so no old-world update follows the restored snapshot.

`available_actions` offers **Duplicate linked here** and **Edit shared definition**. `ItemManagement` rechecks the linked duplication offer and commits it through `InventoryPlan`. Item property requests, the contained-item editor, and the Rules, Variables and Effects editors recheck shared definition authority before writing. `ItemService` indexes live, contained and offline members by definition ID. A shared edit validates affected placements before replacing the revision and refreshing those members. Issuance, restore and stack comparisons keep definition identity separate from each copy's genuine source.

### Item capability mutations and property drafts

Item restoration runs package-owned hydration on staged item instances. Editor
inspection reads each package's declared readout order, and location queries
use its occupied elevations or its ordinary height extent.

The piano package supplies the durable recorded-song service. The grid
registers its live instance and isolated staging instance alongside the other
world datasets. Previewing a checkpoint validates its recorded songs and
reports missing references without changing the current recordings. Restoring
the checkpoint redirects subsequent saves to the selected generation.
If saved items require an unavailable type, startup or checkpoint restore
stops and names the missing type. Reinstalling its package makes the original
world and recordings available again.
Installing a new dataset-owning package also works in an active generation
created before installation. Existing checkpoints keep their original dataset
membership. To restore one, run the grid with the package set that created
it. New checkpoints include all currently installed datasets.

Delete offers and submitted delete intents both ask the package for its current
denial. For an elevator this checks riders and travel state. A previously open
menu receives the same package-authored reason if the item becomes unavailable.

Clock announcements and radio metadata polling use the same periodic runtime
hooks. Each package supplies its interval, action and error policy. Idle
construction starts no work, and shutdown joins the scheduled action before
the next world starts. An armed proximity use runs through the ordinary
versioned intent when its actor enters the indexed source square.

Item actions capture a deep snapshot of raw authored values before calling the
package action. The shared mutation commit compares fields visible before or
after the action, including complete effect chains, and advances the item version
when those values change. Explicit property/content commits always advance it.
Transient playheads, radio readouts and elevator motion remain runtime state.
Permission checks and the current-version check still occur at the normal intent
boundary before a property set is applied.

`server/tests/test_item_mutations.py` records an actual switch action followed by
a stale property submission and an accepted retry. Its checked-in transcript is
consumed by `client/src/items/itemCapabilities.test.ts` through the normal editor
controls, incoming packet decoder and action-result handler. The browser keeps
the rejected draft, retries against the refreshed version and announces the
accepted value once.

Text and ordinary interaction capabilities compose synchronous package actions
through the same item handler registry. They do not add packet routes or bypass
session eligibility. `server/tests/test_sign.py` and
`server/tests/test_whiteboard.py` cover native use, permissions, length limits and
stale message context; `server/tests/test_item_interactions.py` pairs its shared
view fixture with `client/src/items/interactionController.test.ts`. The installed
counter example additionally exercises a capability-provided secondary entry
through real dispatch.

Continuous world audio uses `WorldAudioCatalog` descriptors and `WorldAcoustics`
listener projections. The catalogue enumerates items once at load/restore, then
replaces only the committed owner's sources. Audible volume, listener point,
reverse subscription, cabin zone and path bounds indexes limit movement and
geometry updates to affected links. Equivalent plans are compared before packet
construction; unchanged links produce no serialized acoustic entries. Microphone
eligibility and forwarding authorization remain in `VoiceAcoustics`.
Reciprocal voice paths are shared by both peers. Movement retires cached paths
outside the hearing radius through the moved peer's current links.

Delivery commits shared acoustic indexes synchronously before writing to any
recipient or awaiting runtime observers. Overlapping writes project current
owners and consume only the receiving listener's pending paths. Environment
changes can reuse transmission plans when no pending geometry change affected
that path. World restore also clears prior playback leases at the commit boundary.
Each connection writes the original event and its synchronous state projections
in order. Runtime callbacks can send additional events, and other recipients
can progress while one connection waits.
Cabin item changes and travel positions commit shared enclosure geometry.
Passenger status follows the established phase, height, or rider position and
can refresh the receiving player's view without invalidating shared paths.

`world_acoustics` applies `upserts` and `removedIds` by stable acoustic anchor ID;
`reset` replaces state on welcome and world restoration. Item emission (including
radio), cabin ambience and instrument anchors use `item:<owner>:emit`, `:cabin`
and `:instrument`. Ambiances use `ambiance:<owner>` and riders use
`peer:<owner>:travelator`. Playback instances can share an acoustic anchor without
sharing their media timeline. Every browser entry retains its own receipt clock
for server-issued cabin phase interpolation. Fully blocked continuous sources
remain subscribed, so opening a door or removing a wall can reveal existing audio.
All world paths resolve by explicit acoustic anchor ID. Browser wall tracing
and independently reconstructed cabin transmission are retired.

The server cases in `server/tests/test_world_acoustics.py` cover blocked paths,
movement work counts, selective source/geometry edits, carrier/cabin placement,
deletion, restoration and connection cleanup. The browser's normal decoder and
handler are exercised by `client/src/network/messageHandlers.test.ts`; per-entry
clock and reset coverage is in `client/src/audio/worldAcoustics.test.ts`. Both
languages consume `world-audio-identities.fixture.json` for anchor parity.

An item package can offer additional anchors without changing the catalogue or
projection. Define a provider in that package, for example:

```python
def audio_sources(item: WorldItem, radius: float) -> tuple[WorldAudioSource, ...]:
    return (WorldAudioSource(item_source_id(item.id, "bell"), item.id,
        Bounds(item.x, item.y, item.z, item.x, item.y, item.z), radius),)
```

Export it as `"audio_sources": audio_sources` in that package's
`ITEM_TYPE_PLUGIN`. Discovery registers it alongside the existing module.
Generic configured emission is added automatically. Providers own additional
roles and their source geometry. An anchor with an `AcousticEnclosure` supplies
the material and committed opening state for its opaque `zone_id`. Exactly one
anchor owns each enclosure. Other sources can reference the same zone. Packages
set and clear the occupant's server-owned acoustic zone when membership changes.
`RuntimeHooks.acoustic_phase` supplies a live door timeline when applicable.
The source catalogue indexes enclosure owners, and item upserts and removals
invalidate their old and new zones for World and Voice projections. The evaluator
omits the enclosure barrier when both endpoints share a zone. Browser renderers
pass the same explicit anchor ID and preserve separate polyphonic playback IDs.
The discovered Studio package exercises membership, a silent admitted lease,
voice eligibility and a phase change through the shared paths.

Transient sound delivery runs one registered pre-write transform for all sound
producers. `TransientAcoustics` issues recipient-scoped pending tickets with the
initial plan; explicit begin transfers a ticket into a playback-owned private
source. Each recipient indexes their active leases by audible footprint.
Movement checks the prior subscription and the local index candidates.
Moving out of range removes the plan while keeping the active lease available
for reentry. Release removes its footprint, subscriptions and indexed paths.
Pending tickets alone expire; active audio cannot disappear because of elapsed time or overlap
counts. Failed writes and last-connection teardown have direct cleanup paths.
Claim/release processing shares the world operation gate so checkpoint restore
cannot interleave lease ownership with its reset.

`server/tests/test_transient_acoustics.py` covers 140 simultaneous active sounds,
six-minute playback, 4096-ticket admission, cross-connection claims, pending
expiry, failed delivery, reconnect/restore, initially blocked paths, range
reentry and bounded movement candidates.
`client/src/audio/audioEngine.ownedSample.test.ts` drives actual buffer
startup at zero gain, reveals the same playback after a grid delta and exercises
cancellation before and after decoding. Router tests check begin-before-decode,
whole-sequence ownership, rejected claims and layer/session teardown. Retired
browser wall cases were exported into `retiredBrowserAcousticPaths.json` before
removing their implementation; all 92 distinct cases now exercise the production
server evaluator. The prior cabin join/timeline and edge-membership cases also
run against the authoritative evaluator/index.

Item producers use the same `WorldAudioSource.admission_point` contract as
continuous and transient projections: nearest point on the source geometry,
current carrier placement and spherical range. Admission is independent of
instantaneous wall/cabin gain, source volume or facing. Producer queries recheck
the current authenticated session and use the existing listener spatial index;
closed cabins remain eligible before doors open. Sources need no configured
continuous emitter role to supply valid geometry for a one-shot or announcement.
Generic item and audio geometry use each package's registered placement and
elevation contracts.
Radio metadata/resource polling uses this admission query. The clock scheduler
already publishes its sequence directly; its recipient plans and whole-sequence
lease use the same source placement and admission contract. A carried clock
samples its carrier's position at emission. Each word keeps that anchor and
uses the listener's position when it plays. The normal timed
clock, item-use intent and radio refresh regressions are in
`server/tests/test_audio_producer_admission.py`, including a closed zero-gain
door opened through its normal interaction while the announcement remains active.


Environmental effects are configured independently of source playback. Generic
`EnvironmentVolume` descriptors provide bounds, priority, effects and optional
acoustic-zone scope; platform and region providers populate `EnvironmentIndex`
once at load/restore and update only the committed owner thereafter. Point
selection visits local spatial buckets and chooses highest priority, then stable
ID. Empty default chains do not compete as environments. The selector has no
item-type or cabin exclusion and can accept future zone/world providers.

Environment changes invalidate affected listener/path bounds; unchanged source
and listener placements reuse their existing transmission plan. Microphone
updates use indexed affected peer volumes and retain their authorization path.
Common listener context changes are sent even without active spatial sources.
Browser profile maps change on committed container updates, and per-entry cabin
receipt clocks remain independent. Configuration, persistence, selection and
protocol behavior are covered by `test_environment_index.py`,
`test_environment_projection.py`, the shared effect-editor/rectangle cases and
the corresponding normal browser property-controller/decoder tests. The
shared renderer applies source-specific effects, source environment, acoustic
transmission and spatialization, a different listener environment, and finally
listener preferences/output. A shared source/listener environment runs once.
Complete routes crossfade over 200 ms when selections or profile revisions
change; old routes retire after 400 ms without restarting playback. Delay stages
smooth their distance parameter within a stable acoustic-anchor partition.

Listener environment buses share compatible profile/layer/output routes after
individual sources' transmission and panners. Cancelable buffer sounds isolate
temporal listener effects so owner cancellation also removes already buffered
wet output. Natural completion keeps the route and acoustic lease until the
serial source/listener tails drain; sequence playback advances at input end.
Explicit cancellation, deletion, layer disabling and disconnect retire tails
immediately. Source environmental processing
shares a route only for compatible co-located instrument voices; held, releasing
and drum voices retain independent envelopes/timbre and release the route only
after the final voice ends. Other source anchors never mix before transmission.
Final layer gains mute environmental tails, and individual voice listen volume
and mute follow its environmental processing. Item-use and clock announcement
samples keep item ownership and follow the World layer.

Actor-local world feedback retains its emission environment and follows the
common listener context, including context-only updates without active spatial
sources. The centered local travelator loop follows the listener environment
once. UI confirmation/navigation cues keep their lightweight path. Renderer graph
order, sharing/no-crosstalk, transitions, owner cleanup, voice preferences and
ongoing local cues are covered by `environmentGraph.test.ts` and the shared
piano/engine regression suites.
