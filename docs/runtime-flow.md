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

### Testing a grid rule from the browser

Consider a player who has room for one more item. The grid offers **Add item**. Once the player places that item, the grid withdraws the offer and supplies a reason. A shortcut pressed afterward should announce that reason. A request sent from a menu opened before the quota changed must also be rejected by the server.

The [server test](../server/tests/test_command_palette.py) places the item, checks the updated menu and grant, then submits another placement. The [browser test](../client/src/network/messageHandlers.test.ts) consumes the [grant and denial](../client/src/input/commandAccess.fixture.json). The grid remains responsible for item-counting rules.

Use this pattern when reviewing a shared feature. Change what the server offers while keeping the client input the same. Check what the player can select, what intent the client sends, and what the player hears or sees if the world changes before submission. Include each shortcut, menu or touch control that can reach the action. A client may skip controls it cannot render. An empty server offer stays empty.

World Builder follows the same rule at the submenu level. The grid sends available categories in `welcome.uiDefinitions.builderCatalog.root` and replaces that list in `auth_permissions.builderMenu`. A client uses the latest list for category access. The server checks permission again when it receives an edit.

### Tracing a shared decision

| Player intent | Where the grid decides | What the client supplies |
| --- | --- | --- |
| Walk, turn, teleport or ride | The movement handler validates relative input, resolves terrain and publishes the confirmed pose. The audio event names the recording. | A key direction, a target ID, or a local listening preference. |
| Select an item on the map | An item action query resolves the square against live footprints, elevation, order and the player's grants. Item snapshots carry ordered inspection and editor rows. | A grid cell or target ID, then the offered action or field edit. |
| Build a wall, door, region, ambiance, platform, travelator or incline | The builder catalog and entity inspections name the available rows, sections, labels, values and delete prompt. The mutation checks current grants and geometry. | A selected row, a typed value or adjustment, and the revision for a saved edit. |
| Save, browse or restore a checkpoint | The checkpoint projection supplies each page's actions, field limits and confirmation choices. Restore compares the preview revision with the live world. | The chosen operation and the selected checkpoint or draft label. |
| Assign a role, toggle a permission or delete an account | The account service filters the live roster, replacement roles and protected accounts. A permission toggle checks the value shown to the administrator. | The stable target ID, request ID and the field value observed before an edit. |
| Capture voice | Session packets carry the effective capture grant. The server also enforces publishing rights when issuing media credentials. | Device choice and local mute. |

Regression cases for these boundaries live in the [movement protocol tests](../server/tests/test_models.py), [item action tests](../server/tests/test_item_actions.py), [checkpoint tests](../server/tests/test_checkpoints.py) and [role editor tests](../server/tests/test_role_permission_edits.py). Browser tests also consume the same [checkpoint](../client/src/input/checkpointUi.fixture.json), [builder](../client/src/input/builderPresentation.fixture.json) and [map](../client/src/items/fixtures/map-items.json) examples.

## Walkable platforms

Platforms are flat rectangles in shared world coordinates. Both corners are inclusive. A new default world starts with two 41-by-41 platforms at elevations 0 and 40. The configured grid size sets the dimensions used when seeding an older world. Builders can add connected rooms, narrow bridges, or detached islands at signed coordinates. Rectangles at one elevation may share an edge, and rectangles at different elevations may cover the same horizontal space.

The server checks the destination cell for each walking intent. A diagonal step also requires both neighboring orthogonal cells. Wall and door checks apply across a platform seam. A platform introduces no acoustic boundary on its own. Both lists send the selected user or item ID even when cached positions coincide. The server chooses its landing and timing. The client animates the trip without publishing intermediate standing positions, including across gaps. Teleporters can connect different elevations. Elevators can connect configured stop elevations and open-air stops.

Location announcements use the name of the platform under the reported position. The canvas follows the local player on larger maps. A platform checkpoint restores its geometry together with the objects that depend on it.

Platforms accept teleport arrivals by default. Disabling **Teleportable** blocks incoming item teleports and user-list or item-list travel, including trips within that platform. Walking, elevators, falls, and teleport departures keep their usual rules. User and item lists include targets on all elevations. For an item spanning multiple platforms, list travel chooses the closest occupied cell that permits teleport arrivals, using three-dimensional distance. Elevator landings remain limited to configured stops. The accepted destination is frozen during travel, and the grid rechecks that platform's teleport permission before arrival.

Set `start_square = [x, y, z]` under `[world]` in `server/config.toml` to pick the grid's default standing square. The server uses it for new accounts and accounts whose saved positions are missing or unsupported. Returning players with a supported saved square resume there. When the configured square is absent or unsupported, the grid tries `0, 0, 0`, then the lowest X/Y corner of the first platform.

Shift+Z → **Grid settings** can override the start square, grid title, pre-login description, and message of the day while the grid is running. The grid persists edited fields in `grid_settings.json` beside the configured state file. Untouched fields follow their TOML defaults. World checkpoint restores preserve these settings.

Deleting or shrinking a platform moves anyone whose square loses support to the grid's default standing square. People on retained squares stay in place. The server saves and broadcasts corrected positions. Item support and required landings may block the change, and the final platform must remain. Pending list travel rechecks its starting square and destination before arrival. Cancellation preserves any relocation already applied by a platform edit.

## Travelators

A travelator occupies a straight, one-square-wide path at one elevation. The ordered endpoints define the direction. Stepping or teleporting onto the entrance plays the entrance cue and leaves the player there until they move forward. Entering any other belt square starts the ride, including arrival by teleport. The start cue and the repeating slide sound begin together. Leaving the belt stops the slide.

Each travelator sets its own time per square, from 0.05 to 1.00 seconds in increments of 0.01. New belts and older saves default to 0.10 seconds per square. Riders use the current setting each step. Manual steps keep their usual cadence. The next belt step uses the same platform, door and wall passage rules as a walking step. A blocked rider stays on the belt and can use a door, enter a PIN, step sideways or teleport. A clear exit carries the rider one square past the endpoint.

## Inclines

An incline joins a lower endpoint on one platform to an upper endpoint on another, in one cardinal direction. Players keep integer `x, y, z` positions. The server remembers which incline a player entered and derives their progress from the squares walked from the lower endpoint. Elevation is `lowerZ` plus progress times the rise in tenths, rounded down, recalculated on every step so reversing never drifts. The server only trusts that memory while the player's coordinates still match the incline's interior and derived height. Teleports, elevator boarding, restores and disconnects also clear it.

Page Up and Page Down send `climb` instead of `move`. The incline service turns it into the step uphill or downhill on the player's incline, or onto the one incline whose entrance at their landing goes that way, so climbing is direction-free. Then it runs the same walking path. Arrows walk normally from a landing and cannot advance along an incline. If several flights go the requested way, use Q or E to face the announced compass direction and press the page key again. With no matching incline the grid explains why.

Incline steps share the walking path: the movement budget, wall rules, position publication, footsteps and carried items. One rule decides which walls apply: only the edge between an incline square and an endpoint is walled, on that endpoint's floor. A one-square incline's single edge is walled on both endpoint floors, so a traveler on either endpoint also reaches that edge on the other floor. Listeners hear a wall's sound on the wall's floor, and the mover hears it at their own position. Movement, `C`, door discovery and door use all ask the incline service for those edges, so a rider next to a landing can find and open a door there and nowhere else. Interior steps play the default footsteps. Like an elevator cabin, an incline interior reaches only carried items, and drop and item placement are refused. Incline riders never board travelators. The arrival projection names the incline on entry, the landing platform on arrival, and each incline entrance (“<name>, up <direction>” or “<name>, down <direction>”) when a traveler arrives on an endpoint square, leaving out the incline they just left, and `C` and the users list name the incline with the regions of its lower floor. The spoken elevation includes tenths. Voice range includes the difference between the published whole elevations of speaker and listener.

A player's saved position on an incline is its nearest endpoint, with ties going to the lower end. A disconnecting rider is moved there before carried items drop. A checkpoint restore first moves each rider to the nearest endpoint of the incline they were on, then applies the usual platform check. Platform edits reject geometry that removes an endpoint's platform and do not count interior riders as standing on a platform.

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

Each frame:

- Handle local movement input.
- Send relative walking intents. Update position and play step or collision cues when the server responds.
- While connected to the grid, the client's 10-second heartbeat refreshes its
  server-owned last-seen timestamp. Database writes are debounced to 30 seconds,
  with immediate updates on grid activation and disconnect.
- Update spatial voice audio.
- Update spatial radio audio.
- Update spatial item emit audio.
- Trace intervening wall edges for positional audio, multiply their transmission gains, and apply the lowest crossed low-pass cutoff.
- Recompute active sampled world sounds through the shared world-audio router using source/listener acoustic zones, wall transmission, range, distance, and 3D source direction.
- A ray grazing the actual endpoint of a wall run applies half-strength occlusion; exact corners inside a continuing run or formed by two walls remain fully occluded. Corner checks inspect edges on both sides of the vertex so attenuation and muffling are consistent when source and listener are exchanged.
- Draw canvas scene.

Radio metadata polling is limited to stations near a listener, deduplicated by stream URL, and uses bounded concurrent fetches so slow stations do not hold up the others. Failed fetches preserve the last known title. Requesting now-playing triggers one immediate fetch when no metadata has been collected yet.

## Spatial Audio And Facing

- Voice, world samples and locate tones, radios, item emitters, elevator ambience, and piano notes use the same positional renderer in `audio/spatial.ts`.
- Voice tracks remain connected for the shared 200 ms spatial fade when a listener or speaker leaves hearing range or cabin connectivity. Returning during the fade cancels the pending unsubscribe. A departed track cannot finish attaching stale audio after its peer leaves.
- The browser uses the same near-field gain for voice across audio modes. Adjacent speakers retain full distance gain before the listener's volume and environmental effects apply.
- Both standard and HRTF modes use a browser `PannerNode`, with the `equalpower` and `HRTF` panning models respectively. Standard mode preserves range-based stereo panning: the horizontal offset divided by the sound range feeds a sine curve, so nearby lateral steps produce small pan changes. HRTF uses the actual 3D source bearing. The application owns distance gain, source directionality, wall filtering, and acoustic-zone transmission. Browser distance attenuation is disabled to avoid applying a second distance curve.
- In stereo, an ambiance or item plays with its original channel balance when the listener is inside its footprint. Stepping outside restores directional rendering, including HRTF when enabled. Volume, falloff and acoustic filtering still apply.
- Positions use listener-relative world coordinates, mapping grid north (`+y`) to audio forward (`-z`) and world height to audio up. Standard-mode arrows retain compass movement; HRTF-mode arrows move relative to facing without changing it. `Q` and `E` turn facing left or right by 45 degrees in either audio mode and announce the confirmed compass direction without a prefix; `F` announces the current facing. Only HRTF uses facing to rotate audio; standard audio remains north-aligned. The shared renderer rotates source coordinates into the listener frame and smooths their positions over roughly 200 ms, keeping the listener fixed for consistent turning. Co-located sounds remain directly centered throughout a turn.
- `Shift+4` switches active and future sources immediately and saves the listener's preference in browser storage. Standard mode is the default. Mono centers and downmixes positional sources while preserving the HRTF preference for a return to stereo.
- `Shift+E` opens effect selection in both standard and HRTF modes.
- Sustained piano notes and release tails update their source position and transmission as the listener or item moves. The shared world transmission resolver also serves voice, sampled world sounds, radio, and emit audio.
- Co-located held sounds and interior elevator ambience stay centered. Multi-floor item sounds use the appropriate landing height. Elevator landing cues retain their floor source ownership and door transmission rules in both spatial modes.
- Locate tones provide directional navigation feedback and bypass wall and acoustic-zone attenuation in both modes. UI cues, local footsteps, and microphone monitoring remain non-positional.

## Message Handling

Core incoming message effects:

- `livekit_token`: connects the authenticated browser to the LiveKit audio room.
- `auth_required`: prompt client to authenticate before gameplay messages.
- `auth_result`: auth success/failure with optional session token + account metadata + `authPolicy`.
- `auth_permissions`: replaces the session's effective grants and available action rows after administrative changes.
- `admin_roles_list`: role metadata + user counts + permission keys for role management UI.
- `admin_users_list`: registered-user metadata for the read-only Shift+Z list and role/ban administration flows.
- `admin_action_result`: success/error for role/user admin mutations.
- `update_position`: update peer position and authoritative `facingDeg`; movement may route a footstep through the shared world-audio path.
- `teleport_complete`: route the peer landing sound from its final tile and acoustic zone through the shared world-audio path while preserving its `facingDeg`.
- `update_nickname`: update peer display name.
- Chat compose submits raw text through `chat_submit`; the server owns public/private syntax, nickname lookup, permission checks and delivery. The client keeps its draft until the matching `chat_submit_result`, preserving edits if an older result arrives.
- `chat_message`: append/readable status; optional system sound class.
- `private_message` appends a private line to the sender's and recipient's own chat histories and plays `private.ogg` on delivery.
- `item_upsert`: replace item snapshot and resync item runtimes.
- `item_remove`: remove item and cleanup runtimes.
- `item_action_result`: success/error status for actions.
- `item_use_sound`: route a positional one-shot through the shared world-audio path.
- `item_piano_note`: start/stop synthesized piano notes from remote users (item layer gated).
- `item_piano_status`: structured piano mode/record/playback transitions (client runtime state).
- `item_elevator_status`: track local elevator entry, travel, arrival, and exit state.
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
- `L` and `Shift+L` append carried item titles after the user’s location, only when carrying something. These descriptions use the current server-synchronized `carrierId` on items.
- Pickup enforces `items.max_carried_items` from server config, default `2`. Every held item follows walking, teleport, and elevator travel. Disconnect drops all of them at the last tile (or the elevator’s last completed landing); reconnect does not restore carrying.
- Item action menus combine held items with ground items on the current square. `Shift+D` selects a pickup or drop action by item; use, secondary use, edit, inspect, and management likewise select one target when there are several.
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

The item editor accepts a comma-delimited Stops list, default `0,40`, and exposes Speed in Z units per second. Two-stop boarding selects the other stop. Three or more stops open the common destination selector. Riders can reopen it through Choose floor. Dismissing the list leaves the player aboard. Calls and rider selections join one server-owned queue in acceptance order, with duplicate stops coalesced.

Exiting a fully open car clears cabin membership only when a supported landing can be found. An open-air stop lands on the highest platform strictly below the shaft X/Y, including elevations absent from Stops. If there is no platform below, the rider stays aboard. Facing and carried dimensions are preserved, and final placement is persisted and broadcast.

- World positions use integer `x`, `y`, and `z`. Ground is `z=0`; the second floor is `z=40`.
- Player facing uses eight headings in degrees: `0` north (`+y`), `45` northeast, `90` east (`+x`), `135` southeast, `180` south, `225` southwest, `270` west, and `315` northwest. Turns in either audio mode change facing; movement, blocked movement, teleports, and elevator travel preserve it.
- Normal movement and client-requested teleport packets must keep the server-owned `z`. Elevators and server-authorized item teleport transitions can change floors.
- The client renders only the current floor. Item lists and interactions are current-floor only; the user list remains global and names each floor.
- User-list teleports can cross elevations. The server checks the platform at the requested X, Y, and Z before placing the player and their carried items. Ordinary walking stays on the current elevation.
- List teleports take one second per 20 squares of 3D distance, up to three seconds. Travel between platforms plays the travel cue and sends one landing request at the end.
- Presence snapshots and position updates include a server-authoritative `acousticZoneId`. A user belongs to a floor zone while outside and to an elevator-cabin zone after boarding, including during travel.
- Other passengers and people within hearing range on the same landing hear who entered or left the elevator. When someone exits over a gap, the announcement comes from the departure landing.
- Outdoor voices can be heard across elevations within their 3D hearing range. LiveKit subscriptions follow three-dimensional range and known cabin connectivity. Closed cabins transmit 25 percent of outside sound through an 800 Hz low-pass filter, using the shared wall barrier curve. Opening interpolates that barrier to full transmission and closing restores it. Sound passing between two separate closed cabins crosses both barriers. Occupants of the same cabin remain connected during travel.
- Each elevator is one independent single-square shaft object at the same X/Y on every configured stop. Calls, doors, queueing, travel, rider movement, and carried-item movement are server-owned.
- Opening and closing are explicit server-owned, non-traversable states whose durations match their sound assets. After opening finishes, the fully open dwell uses the elevator's editable `doorOpenSeconds`; after closing finishes, travel takes the elevation difference divided by editable `speed`, default 10 Z units per second. The default open dwell is five seconds. During travel, riders are broadcast at progressively changing intermediate heights and belong to neither floor.
- The elevator object's own `z` remains canonical while rider and car travel heights change separately.
- On arrival, riders and carried items reach the landing as the doors begin opening. Riders hear the direction chime in the cabin while landing audio fades in through the opening doors. On both arrival and manual opening, the chime starts immediately before the door clip. It announces the next queued trip, defaulting to up except at the highest configured stop. When opening finishes, the server marks the door open and sends the arrival announcement. A rider who remains after closing must reopen the door, wait for opening to finish, and use again to exit.
- The client-owned elevator audio runtime loops the built-in interior ambience from a randomized file offset. Passengers hear it at full cabin level. Nearby listeners hear its attenuated sound at the cabin's current travel height, then hear it open to full transmission as the doors open.
- Continuous floor item emitters, radios, and voices crossing between a cabin and its current landing use that same door-transmission ramp. Continuous sources remain alive through the ramp instead of restarting at each door state. Closed and moving cabins remain connected within range so passing-floor sound fades with physical distance. Cabin listeners also hear ambiance rectangles within their three-dimensional Fade distance, using the nearest rectangle point.
- On startup, any incomplete persisted elevator timer is cleared and the car becomes closed and idle at its last completed landing.
- If a timer fails, the car parks closed at its last completed stop and clears its requests. Riders and their carried items return there. If that stop opens into air, the server releases riders onto the highest platform below the shaft or uses the world spawn when there is none.
- A process restart also drops items whose connection-scoped carrier no longer exists at a supported placement. Rider recovery checks the actual platforms and uses the world fallback when needed.

## Disconnect/Cleanup

On disconnect:

- Close signaling.
- Stop heartbeat monitor.
- Stop local media tracks.
- Cleanup peers and all audio runtimes.
- Reset UI/mode state and lists.

The server releases the user's item runtime state, saves their position and last-seen time, and drops carried items. Each step is logged and skipped on failure; other users always receive `user_left` and the logout message.

## World State Files

Named places are server-owned inclusive rectangles stored in `regions.json` beside the other world datasets. They share the ordinary debounced save lifecycle and atomic state-file writer. World Builder mutations require `world.structure.edit`, validate floor and bounds, then broadcast canonical upserts/removals. Regions can overlap and are independent of ambiance sound rectangles. Welcome replaces the client's named-place snapshot. Location readouts put coordinates first, followed by all containing regions on that floor ordered by inclusive tile area, name, then stable ID, and finally the platform name when present.

The server keeps world state in JSON files in the configured state directory: `items.json` (the configured state file), plus `platforms.json`, `structures.json`, `regions.json`, `ambiances.json`, `travelators.json`, `inclines.json`, and `piano_songs.json` beside it. Each save rewrites a whole file through a synced temporary file and a rename, so a crash mid-save leaves either the previous file or the complete new one. Saved files are readable and writable only by the server's account.

If saved platform geometry is corrupt, startup stops so the remaining files can be recovered against their authored map. If one of the other files can't be loaded at startup, including when one entry in it is invalid, the server renames it to `<name>.unreadable-<UTC time>` (for example `items.json.unreadable-20261119T012014123456Z`), logs an error naming the new path, and starts without that state. Later saves create a fresh file, so the unreadable copy stays available for recovery. If the state file is a symlink, the copy lands beside the link's target under the target's name, and the link is kept. To restore it, stop the server, repair the copy, and rename it back. If the file can't be set aside, for example because the state directory can't be accessed or the configured path isn't a regular file, the server logs an error and doesn't save that state until it restarts, so the original is never replaced. Only a missing file counts as a first run.

## Runtime Components

- `Delivery`: routes typed packets to one client or the authenticated roster through a transport. Production uses the websocket transport; server tests use a recording transport so delivery and fanout assertions do not patch server internals. A websocket send that cannot finish within 5 seconds means the client stopped reading; the server aborts that connection so broadcasts, which wait for every recipient, keep flowing.
- `PeerManager`: LiveKit room lifecycle and remote track attach.
- `RadioStationRuntime`: shared stream sources + per-item output/effects/spatialization.
- `ItemEmitRuntime` handles looping and spatialization for item emitters. The server composes editable emitter properties and validation into eligible item plugins. Radio stations have their own playback path. Signs and whiteboards have no emitter.
- `AudioEngine`: shared audio context, sample playback, effects, and voice graph.
- `WorldAudioRouter`: shared policy and playback entry point for sampled positional world events.
- `AcousticZoneRuntime`: shared zone connectivity and opening/closing transmission gain.

## Ambiance audio

The server persists authored ambiance rectangles and supplies the sound catalog. Welcome replaces the client's region snapshot; live upserts/removals update it without restarting the session. The ambiance builder keeps pending property edits separate from that snapshot so rapid adjustments build on the latest requested value. Each ordered update action result retires one pending edit, including rejected edits; welcome clears pending edits for the new session. Each active loop uses the nearest point on its region rather than the rectangle center. Inside is centered at the configured volume; outside uses `(1 - distance / fadeDistance)²`, clamped to silence beyond Fade distance. Gain and direction use shared spatial smoothing; leaving range fades the existing loop to silence before releasing its graph. Regions can overlap. Wall and acoustic-zone transmission applies at that nearest point before the shared standard/HRTF panner. The World layer controls all ambiance loops, and disconnect releases them.

## Item teleport transitions

An item plugin can return `ItemUseResult.teleport_destination`. Shared server orchestration validates the destination and runs a two-second transition; it does not branch on the teleporter type. The client fades location audio out for 1000 ms, waits for the server's position change, then fades the new location in for 1000 ms. It never interpolates through intervening squares or sends a completion coordinate. The server moves carried items with the user, preserves facing, persists the new position, and blocks movement and further item use until completion. Disconnect cancels the task and retains whichever endpoint the server has reached.

The world-audio transition bus tracks its scheduled gain using the audio clock, including when no source is active. Arrival pins this bus to silence before starting the destination fade, so newly loaded radio streams follow the same fade as existing sources.

Door controls send an interaction intent instead of choosing a lock or door operation from a client snapshot. DoorRuntime resolves the operation after side/revision checks. Its private keypad sessions carry opaque IDs for correlating browser input. World replacement and disconnect clear temporary PIN input.

Connection changes and world restores invalidate pending world edits and confirmations, so a stale editor cannot mutate a newly connected or restored world.

Travelator transport uses a server task rather than the render loop. The task and packet-driven walking share platform validation, wall/door collision, canonical position delivery, saved position updates and carried-item synchronization. Automatic transport is separate from held-arrow timing, but both mutate the same confirmed player position. The world mutation gate prevents a belt tick from racing an exclusive checkpoint restore; shutdown and restore drain the task before replacing transient boarding state.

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
fresh announcement after leaving and returning. Item and door flags can both
be true, preserving their combined audio cues.
