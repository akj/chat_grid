# Protocol Notes

Clients check incoming world data for a usable shape. The server validates builder policy, including
name length, fade distance, lock timeout, and travelator interval increments. Grids can adjust those
limits while existing clients continue to read their snapshots.
The `command_menu` request contains `requestId`, `supportedIds` and `localFacts`. The server returns ordered `command_menu_result.actions` with IDs, labels, shortcuts, tooltips and sections. It accepts only local help/history facts, computes permissions and world availability from canonical item, door, builder and presence rules, and filters to the supplied supported semantic IDs. A client supports new server presentation independently of its local keyboard dispatch. An explicitly empty action list stays empty. The browser client correlates the result with the open menu and discards stale replies. Normal command metadata in welcome remains under `uiDefinitions.commandMetadata.mainModeActions`.

Shortcut labels describe the existing client bindings. Changing a physical shortcut requires the corresponding client update alongside the server's displayed label. Supported semantic IDs let a server omit actions that an installed client cannot execute.

`welcome.uiDefinitions.commandAccess` maps each normal command ID to `true` or a denial message for this player. An absent ID is unavailable. Shortcuts, touch controls and palette selections consult the current map before dispatch. `auth_permissions.commandAccess` replaces it on permission changes. A `command_access` packet replaces it after an ownership quota crossing or a world restore. Target-specific commands still resolve their current targets on the grid. The normal Edit and Manage commands use the held items and items on the player's square. The item list can request actions for a particular remote item.

Admin user and role list requests can carry a `requestId`. The grid echoes it on both a list reply and a denial so a client can discard replies to a menu the user left or reopened.

## Item action availability

`item_actions` accepts a correlated `requestId`, an optional `itemId`, and `nearby` to select held items and items on the caller's square. The grid replies with `item_actions_result`, containing an `items` map from item ID to ordered action rows with stable `id`, `label` and `tooltip` values. A missing item produces an empty map. A present item with no applicable actions has an empty list.

The browser client requests this projection for item menus and keyboard selection, then refreshes the selected item's eligibility when an action is activated. Remote edit, duplication and transfer follow the current grants. Pickup requires proximity. Delete is omitted for a moving elevator or one occupied by any player. Inspection remains available locally. Existing mutation packets validate the live state again when executed, including after a confirmation or target-selection screen.
Normal-mode chat, private chat and nickname commands use `command_text_request` with a request ID and semantic command ID. Choosing a private recipient from the users list also sends the connection's `targetId`. The grid checks the grant and recipient and returns `command_text_result` with a denial or a prompt containing the title, field label, initial value, maximum length in Unicode code points and submit-button label. The browser client correlates the reply with the current command. Submissions use `chat_submit` or `update_nickname`, which recheck permission at submission.

## Browser World Builder field sessions

The browser uses `builder_authoring` inspections and revision-bound `set` requests for wall, door and ambiance properties. It presents the returned fields, current values, display values, limits, choices and help through the existing global controls. Repeated arrow and Page keys queue behind the previous reply and adjust the latest accepted value. Rejected changes preserve canonical world state and refresh the available fields.

Wall and ambiance creation start with their create packets. A saved delete sends the revision shown when confirmation opened. The server returns each wall's available door rows, including Add when an edge is available. Door placement uses `builder_authoring`. Door removal identifies the confirmed door revision. PIN entry stays private, confirms the new PIN, and plays digit beeps. The confirmed PIN is sent through the authoring request's `pin` field and is excluded from public field values.

Builder list rows carry the server's `listEntry` summary and help. An inspection supplies the field sections and delete prompt. The browser client presents those rows directly.

Admin list and mutation requests carry a `requestId`, echoed on success and denial. Role assignment requests the catalog for the selected account's `userId`. Role changes target `roleId` and deletion also names `replacementRoleId`. Roster mutations use that stable ID so a reopened username cannot inherit an old confirmation. Each manageable role carries its permitted replacements and any edit restriction. Permission toggles send `expectedEnabled` and receive the current value if another editor changed it. A user row includes its display label. Eligible account deletion rows include their named confirmation and ordered choices.

## Replaced login sessions

`session_replaced` carries the grid's sign-out message. The browser client retires the old connection and clears its world, media and private history. A displaced browser tab leaves the shared HttpOnly cookie available to the winning tab. Pressing Connect can claim the account again using the device's separate reconnect credential.

A successful password login, registration or manual claim returns `auth_result.reconnectToken`. The client keeps it in memory for its grid and sends `auth_reconnect { reconnectToken }` only on a deliberate Connect. The grid atomically consumes and replaces that credential and issues a fresh ordinary session. Explicit logout revokes the current device's credential. The next login requires the password with the username prefilled. The browser opens deliberate credential submissions with `?auth=credentials`. Background retries use the ordinary cookie or session token and cannot displace an active connection.

## Item duplication

Send item_duplicate with itemId to duplicate a ground item anywhere in the world or an item held by the caller. The server broadcasts item_upsert for the independent caller-owned copy at the caller's position and replies with item_action_result, action duplicate, and the new itemId on success. The client announces the duplication result once and returns to normal play. Failures create neither an item nor a saved song. Duplication uses the same creation rate budget as item_add and the ordinary ownership quota.

Named regions use `region_add`, `region_update` for a projected name, edge or slide field, and `region_delete`. Updates and deletions carry the observed revision. The server gates mutations with `world.structure.edit`, publishes `region_upsert`/`region_remove`, then sends `region_action_result`. Each region contains `id`, `name`, `floorZ`, `startX`, `startY`, `endX` and `endY`. Bounds are inclusive, and overlapping rectangles are valid. Welcome includes the complete `regions` collection.

This is a behavior guide for packet semantics beyond raw schemas.

## Direction

- Client packet schema lives in `server/app/models.py` (`ClientPacket`).
- Browser-side validation/parsing lives in `client/src/network/protocol.ts`.
- Keep these synchronized on every protocol change.

## Client -> Server

- `auth_register`: create account with username/password and optional email.
- `auth_login`: authenticate with username/password.
- `auth_resume`: resume prior session via stored session token.
- `auth_logout`: revoke current session and disconnect.
- `welcome_ready`: client confirms it accepted the lightweight `welcome` version preflight (`preflight: true`). The server rechecks the account and sends the complete current `welcome` snapshot (`preflight: false`) atomically with roster admission. It includes current world collections, users, permissions, branding and MOTD. The browser starts gameplay and announces connection only from that final snapshot. Repeated acknowledgments do nothing. If the account was deleted or disabled, the server sends a failed `auth_result` and closes the connection.
- `livekit_token_request`: request fresh voice credentials with `{ "type": "livekit_token_request" }`. Requires an authenticated, world-ready client. When LiveKit is configured, the server replies only to the requester with `livekit_token`; when it is not configured, it replies with `livekit_unavailable`. Unauthenticated requests receive the normal authentication error, and pre-ready requests are ignored.
- `admin_roles_list`: request server role list (with user counts + permission sets).
- `admin_role_create`: create role.
- `admin_role_update_permissions`: toggle one named permission on a role by ID when `expectedEnabled` matches its current value. The result identifies the accepted role, permission and value. Edits to other permissions are preserved.
- The role list, assignment targets and deletion replacements respect the acting user's current grants. Only administrators may assign the admin role. Delegated managers can manage roles within their own permissions, and the grid rechecks those limits when applying a change.
- `admin_role_delete`: delete role with replacement role reassignment.
- `admin_users_list`: request the read-only registered-user list with no `action` (`user.list` permission), or request targets for an administration action (`action`: `set_role | ban | unban | delete_account`, gated by that action's permission).
- `admin_user_set_role`: set target user role.
- `admin_user_ban` / `admin_user_unban`: disable/enable user account. A ban closes every authenticated connection for that user.
- Disabling or deleting an account also discards its world actions still waiting for the world mutation gate.
- `admin_user_delete`: permanently delete target account and close every authenticated connection for that user.
- `move` sends a unit input and an optional facing-relative flag. The grid resolves the step from the confirmed pose.
- `turn`: request a validated 45-degree relative turn in either audio mode with `{ "type": "turn", "direction": "left" | "right" }`; the server persists the resulting facing and republishes the canonical position.
- `uiDefinitions.facingLabels` maps confirmed bearings to their spoken labels.
- `locate` takes `kind` of `user` or `item`. The server replies only to the requester with `locate_result`, the same `kind`, and a `target` containing `id`, `x`, `y`, and `z`, or null when there is no eligible target. The grid orders targets by three-dimensional distance across all elevations, regardless of platform or teleport permission. Items use the nearest occupied square, including configured elevator stops. Carried items and the requesting player are excluded.
- `teleport_to` sends `targetKind` (`user` or `item`) and `targetId`, with optional `requestId`. The server resolves a target snapshot, selects a permitted landing, and owns timing. Users can be on another elevation. Item targets use the nearest teleportable platform cell in their occupied footprint across all elevations; elevator targets are eligible only at configured stops, and sparse footprints never include gaps. The actor must leave an elevator first. Travel uses 3D distance at 20 squares per second, capped at three seconds.
- Deploy the matching client and server together through the normal deploy scripts for this protocol update. Reload older cached browser clients. `teleport_complete` is now a server-to-client landing cue.
- `update_nickname`: nickname change request (server enforces uniqueness).
- `welcome.serverInfo.capabilities` optionally advertises supported intent packets, currently `chat_submit` and `move`. Chat submission requires the advertised capability before transmitting compose text.
- `chat_submit` carries a unique `requestId` and raw compose `message`. The server parses `/msg` and the apostrophe alias, quoted names and escapes, validates the 500-character body, resolves full nicknames using the shared canonical name key, and delivers in one operation. `privateOnly: true` supports the apostrophe compose shortcut. `targetId` sends literal text to the connection selected in the user menu. Public slash commands retain their existing server behavior.
- `ping`: latency measurement.
- `item_add`, `item_pickup`, `item_drop`, `item_delete`, `item_use`, `item_update`: item actions.
- `item_interaction` includes `itemId`, a correlated `requestId`, an opaque server-authored `action: {id, data}`, and an optional text `value`. Plugins return `item_interaction_result` with `ok`, feedback, and a `view` of kind `list`, `text`, or `confirm`. List rows have stable IDs, labels, Space help and opaque actions; commands can advertise shortcuts. Text views supply label, initial value, character limit and submit/back actions. Confirmations default to No. Clients echo actions without interpreting their data. The server checks item-use permission, current proximity/carrier and teleport state on every request; mutations also consume the item edit budget and use normal validation, item upserts, persistence and optional use sound. `close` ends unavailable interactions. Read-only views do not spend the edit budget.
- Open `item_interaction_result` views and `item_piano_status` events with `use_mode_entered` carry a server-issued `sessionId`. Subsequent ordinary actions echo that identity. `item_session_exit` includes `itemId` and `sessionId`; it closes only that exact current session. `item_session_closed` targets one connection with `itemId`, `sessionId`, `kind` (`interaction` or `piano`) and optional explanatory `reason`. Clients ignore closures for older sessions and preserve unrelated property drafts. The server rechecks only the active item after relevant authoritative events, releases piano runtime once, and clears sessions on reset/disconnect. `requiresProximity` is a server-only plugin view policy, never a client-granted capability.

- Whiteboard is the first managed interaction: use returns its message list, secondary use returns the writer, and server views provide Add/Replace/Erase. The plugin retains stable entry IDs and expected-text conflict checks in opaque action data. Live read lists refresh after item changes; open text/confirmation views keep their original conflict context. Rejected text submissions retain their draft. No whiteboard-specific wire packet or client mode is required.
- `item_transfer_targets`: request active ownership-transfer accounts, including offline accounts and excluding the current owner. The item must be on the ground or held by the sender, who needs transfer permission for it.
- `item_transfer`: transfer item ownership to another account (`targetUserId` required), without moving it or changing its carrier. The server rechecks the source and transfer permission before changing ownership.
- `item_hand_targets`: request eligible recipients for an item held by the sender: online, another user on the same floor within five grid squares (Chebyshev distance), with pickup permission for the item and a free carrying slot. The sender also needs pickup/drop permission.
- `item_drop` carries only `itemId`. The server drops the held item's full footprint at the actor's current authoritative position and elevation; supplied coordinates are not part of the intent.
- `item_hand`: hand the held item to `targetUserId`. Recheck the sender and recipient conditions before changing carrier and position; ownership stays unchanged.
- `item_secondary_use`: trigger type-specific secondary action when implemented.
- `item_piano_note`: realtime piano note on/off for active piano use mode.
- `item_piano_recording`: piano record/playback control (`toggle_record`, `playback`, `stop_playback`).
- `structure_add_wall`: create a one-edge wall from a server preset on the requested side of the builder's current square.
- `builder_authoring` with `kind: "wall"` accepts a projected field, an observed revision and a value or relative adjustment. The grid resolves endpoints, sliding, orientation, presets, acoustics and contact sounds, then returns the current fields.
- `structure_delete`: delete one complete wall run.

## Server -> Client

- Presence `update_position` includes `userId`, the stable account identifier behind the connection `id`. Welcome users carry the same identifier. Personal voice mute is local to the listener's browser and is keyed by grid endpoint, listener account, and speaker account. Incoming voice waits for signaling identity before audio attachment, including when LiveKit delivers a track before the presence packet. Anonymous speakers use connection-only mute preferences. Mute does not change per-speaker listen volume.
- `auth_required`: authentication challenge after websocket connect.
  - includes `gridName`, `welcomeMessage`, and the shared `serverVersion`.
- `auth_result` supplies the login outcome and its user-facing message. On a failed resume, `clearResumeHint: true` tells the client to forget that credential locally. Other denials preserve the resume hint. Browser tabs leave the shared login cookie intact on a failed resume.
- `auth_permissions`: server-pushed live role/permission refresh for current session.
- `admin_roles_list` supplies the labels and help for Add role and replacement-role selection in `roleActions`. Each role includes its Delete action label, tooltip, and an `unavailableMessage` when protected. Both menus keep the row visible and read that reason on activation.
- `welcome.uiDefinitions.userActions` and `auth_permissions.userActions` carry the ordered user Actions rows with stable IDs, labels and tooltips. The grid includes private messaging for listeners with chat permission. The browser client selects the mute or unmute row from the listener's device preference and binds actions to the selected connection ID. Teleport uses the same grid operation as Enter in the user list.
- `admin_users_list`: user list response payload, including `online` and the
  server-owned `lastSeenAt` Unix timestamp in milliseconds.
- `admin_action_result`: structured result for user-list authorization and admin actions.
  - admin mutations include `user_delete` for account deletion.
- `welcome`: initial snapshot with users/items plus server UI/world metadata.
  - `serverInfo.capabilities` includes `livekit_voice` only when the server has complete LiveKit URL/API credentials. Without it, `toggleMute` command access reports “Voice is unavailable on this grid.” and clients avoid token refresh requests. Configured grids still issue receive-only credentials to clients without `voice.send`.
  - Server delays roster activation until `welcome_ready`, then publishes the new user's position and nickname before the login announcement.
- `livekit_token`: short-lived authenticated LiveKit room token and public WebSocket URL.
  - Issued whenever LiveKit is configured, including for clients without `voice.send`; those credentials remain receive-only. Voice publish grants follow the current `voice.send` permission. The server also updates an existing LiveKit participant when that permission changes and removes retired connection identities. Tokens keep the existing 15-minute lifetime. On an `auth_permissions` voice-grant change, clients request fresh credentials only when `livekit_voice` is advertised. Local mute preferences continue to apply.
  - Contains `type: "livekit_token"`, `token`, and `url`. Issued after authenticated `welcome` or in response to `livekit_token_request` when complete LiveKit configuration is enabled. Each issuance generates a token with a fresh 15-minute lifetime for the current connection identity and permissions.
- `livekit_unavailable`: response to an authenticated, world-ready token request when the grid has no complete LiveKit configuration. Contains `type: "livekit_unavailable"` and a user-facing `message`; it carries no credentials.
  - The API secret is never sent to the browser.
- `update_position`, `update_nickname`, `user_left`: presence updates. `welcome.player`, `welcome.users[]`, and `update_position` carry the server-owned `acousticZoneId` (`floor:<z>` or `elevator:<itemId>`), and player/presence records carry canonical `facingDeg`. Activation publishes position followed by nickname so existing clients can hydrate a complete peer entry immediately.
- `teleport_complete`: peer teleport landing event with spatial coordinates, preserved `facingDeg`, and source `acousticZoneId`.
- `teleport_target_result` reports acceptance or an error for one list intent. A successful reply adds no status announcement. `teleport_transition` then drives the actor's presentation. `style: "fade"` retains item teleporters' 2000 ms fade and midpoint move. `style: "travel"` carries the frozen `origin`, destination, total `durationMs`, and start/arrive/complete phases for list animation. The actor relocates at the end of list travel. The web client animates its listener and plays its existing loop and landing cues, sending no intermediate coordinates or completion packet. Before arrival the server rechecks source support, target eligibility and destination platform permission. A moving target keeps its requested snapshot location. Cancellation carries an error message and the actor's current authoritative endpoint. The complete phase can carry the canonical landing announcement.

- `chat_submit_result` acknowledges one draft by `requestId` with `ok`, `message`, `private` and `action`. The client retains a failed draft, ignores stale acknowledgements and closes the current compose view only after success. Acknowledgements add no chat-history echo.
- The grid supplies `worldConfig.chatDeliveryPolicy` in the welcome packet. The browser client waits `acknowledgementTimeoutMs` (currently 10 seconds) before showing `acknowledgementTimeoutMessage` for the pending draft. The draft stays available for manual retry. Check chat history first because delivery may have succeeded.
- `chat_message`: system and user chat stream.
- `private_message` carries `direction`, `peerNickname` and `message`. Only the recipient gets the incoming copy. The sender gets an outgoing copy after the recipient's socket write succeeds, or a private error if delivery fails.
- `pong`: ping response.
- `nickname_result`: accepted/rejected nickname result.
- `item_upsert`: full item replacement after mutation.
- `item_remove`: item deletion.
- `item_action_result`: action success/failure and user-facing message. When an `item_update` includes a `requestId`, the server echoes it in the result, including rejections. The editor matches the reply to the pending adjustment and uses the authoritative `item_upsert` for the accepted value.
- `item_transfer_targets`: transfer target account list for one item.
- `item_hand_targets`: eligible handoff target list for one item; each target has `userId`, `username`, and `online: true`.
- `item_use_sound`: spatial one-shot sound on successful item use (if `useSound` configured), including source `acousticZoneId`.
- `item_clock_announce`: ordered list of clock speech samples to play sequentially as spatial audio, including source `acousticZoneId`.
- `item_piano_note`: broadcast piano note on/off with resolved instrument/envelope/spatial params.
- `item_piano_status`: structured piano mode/record/playback state events for client runtime control.
- `item_elevator_status`: targeted rider state (`entered`, `moving`, `arrived`, or `exited`) with `itemId`, `z`, and an optional user-facing `message`.
- `elevator_select_floor` carries `itemId` and integer `z`. The server accepts a request from a current rider for a configured stop and replies through the existing item-use result path. Accepted destinations join the car's ordered queue. Invalid or stale requests leave the current trip intact.
- `structure_upsert`: full wall-run replacement after a live create, resize, slide, rotation, or property update.
- `structure_remove`: removal of one wall run.
- `structure_action_result`: success/error and user-facing status for add, resize, slide, rotate, update, or delete. Successful edit results contain only the authoritative new coordinate/property value so shared controls do not receive a second narrative announcement.
- `world_sound`: server-validated positional structure contact sound (`sound`, `x`, `y`, `z`, `acousticZoneId`, optional `range`) sent to users other than the mover.

## Item Packet Behavior

- `item_upsert` is full-state replacement for one item, not partial patch.
- `item_upsert.item.display` is server-owned display text for readonly/system properties (for example: `createdBy`, `updatedBy`, `createdAt`, `updatedAt`, `capabilities`, `useSound`, `emitSound`).
- `item_action_result` messages are intended for direct screen-reader/user status feedback.
  - `action` includes: `add`, `pickup`, `drop`, `delete`, `transfer`, `hand`, `use`, `secondary_use`, `update`
- A use result with a managed interaction sends `item_interaction_result` directly instead of a redundant generic use announcement. Subsequent results are correlated by item/request ID; stale replies cannot overwrite another interaction or a newer draft.
- Successful `item_pickup` and `item_drop` also emit system chat lines to other users in the room.
- Ownership transfer is account-based and permits ground items on the sender’s square or items held by the sender; recipients may be offline, distant, or at carrying capacity. Handing an item changes only possession, requires the sender to hold it, and validates recipient eligibility again on execution. Failed handoffs leave ownership, carrier, position, and audit fields unchanged.
- Piano runtime control no longer depends on parsing `item_action_result.message` text.
- `item_piano_status` carries machine-readable piano events (`use_mode_entered`, record/playback transitions).
- `item_use_sound` contains absolute item world coordinates (`x`, `y`, `z`), source `acousticZoneId`, and sound path.
  - For carried items, source coordinates and acoustic zone resolve to the carrier's current placement.
- `item_clock_announce` contains:
  - `itemId`
  - `sounds`: ordered sample URLs (EL640 phrase parts)
  - absolute source coordinates `x`, `y`, `z`
  - source `acousticZoneId`
  - generated by server for manual clock `use`, top-of-hour auto announce, and alarm auto announce (when enabled)
- `teleport_complete` contains absolute player world coordinates (`x`, `y`, `z`), preserved `facingDeg`, and `acousticZoneId` at teleport landing.
- Radio metadata (`params.stationName`, `params.nowPlaying`) is server-managed and delivered through normal `item_upsert` updates.
- `item_piano_note` contains:
  - `itemId`, `senderId`, `keyId`, `midi`, `on`
  - resolved `instrument`, `voiceMode`, `octave`, `attack`, `decay`, `release`, `brightness`, `emitRange`
  - absolute source coordinates `x`, `y`, `z`
- `item_upsert.item.occupiedOffsets` contains the server-owned horizontal footprint relative to the item anchor.
- Elevator travel sends progressive intermediate `update_position.z` values so rider coordinates advance throughout the trip while remaining outside both floor audio and visibility groups until arrival.
- Elevator entry and exit also broadcast `update_position` even when coordinates do not change, so every client updates the rider's acoustic-zone membership immediately.
- At each elevator opening, the server publishes the opening state and sends the direction chime and opening clip as consecutive `item_use_sound` packets. Arriving riders receive their landing position before either cue. The chime uses the cabin acoustic zone for riders and the landing zone for everyone else. Opening and closing clips use the landing zone so riders hear them through the door.

## Welcome Metadata

- `welcome.auth`: authenticated account identity:
  - `authenticated`
  - `userId`
  - `username`
  - `role`
  - `voiceSendAllowed`
  - `policy` (`usernameMinLength`, `usernameMaxLength`, `passwordMinLength`, `passwordMaxLength`)
- `auth_required.authPolicy`: server auth limits advertised before login/register submit.
- `auth_required.gridName` / `auth_required.welcomeMessage`: server-owned pre-login branding values.
- Before connecting, the browser reads those same public values from `auth/session/branding` under the grid's mount. A successful branding edit broadcasts `grid_branding` to active players. Authenticated welcome includes `serverInfo.motd` for the login announcement.
- Shift+Z offers `grid_settings` to roles with `server.manage_settings`. An `inspect` request returns `grid_settings_result` with the current revision, values, ordered fields, constraints, and help. A `set` submits one field and its displayed revision. The grid rechecks permission and revision and validates start coordinates against the current platforms. The result supplies the accepted values or explains the denial.
- `auth_required.serverVersion`: shared app release version used for stale-browser detection before login.
- `auth_result.authPolicy`: server auth limits echoed on auth success/failure responses.
- `auth_result.sessionToken` is used by the client to call the instance-scoped HTTP endpoint `GET <base_path>auth/session/set` (`Authorization: Bearer <sessionToken>`, `X-Chgrid-Auth-Client: 1`) so the server can issue an instance-scoped `HttpOnly` session cookie.
- `welcome.platforms` and `world_restored.platforms` carry the complete set of walkable rectangles. Records have a stable `id`, `name`, signed inclusive `startX`, `startY`, `endX`, `endY`, and one elevation `z`. The server sends `platform_upsert` and `platform_remove` for live changes.
- `welcome.travelators` and `world_restored.travelators` contain each belt's `id`, `name`, ordered inclusive `startX/Y` and `endX/Y`, and `floorZ`. Builders submit drafts and edit saved fields through `travelator_authoring`. Deleting a saved belt uses `travelator_delete` with its observed revision. The server broadcasts `travelator_upsert` and `travelator_remove`.
- `welcome.inclines` and `world_restored.inclines` contain each incline's `id`, `name`, lower endpoint `lowerX`, `lowerY`, `lowerZ`, uphill `direction` (`north`, `east`, `south` or `west`), `length` in squares, `riseTenths` (rise per square in tenths) and `travelTimeMs` (100–1000 ms per square, default 200), plus `sortKey` and `listEntry`. Builders use `incline_authoring` and `incline_delete`. The server broadcasts `incline_upsert` (`incline`) and `incline_remove` (`inclineId`).
- `climb` (`direction`: `up` or `down`) asks for one step along an incline whichever way the player faces. On an incline interior it steps uphill or downhill. On an endpoint it steps onto the one incline whose entrance there goes that way (a lower end for `up`, an upper end for `down`). The resulting step then follows the same path as `move`. When no incline goes that way, or several do and none matches the current facing, the server sends `climb_refused` with a spoken `message` such as `No incline goes up from here.` and leaves the player in place. Like a wall contact, a refusal is sent once per square and reason while the key is held, and a held key that has just landed at the end of a flight gets no refusal until a gap of more than two applicable step intervals between `climb` packets. The server sees only packet timing, so a faster re-press stays silent, and a client stall longer than that while the key is held produces one refusal. While the player is teleporting or in an elevator, `climb` is answered with `update_position`, as `move` is. Servers advertise `climb`.
- `move` requests one walking step with signed `dx` and `dy` in -1..1. With `relativeToFacing: true`, the server rotates that input by the current canonical heading. Otherwise input is compass-aligned. Each packet starts from the current server position and retains its elevation. Only a climb intent can advance along an incline. The existing platform, wall, elevator, teleport, and walking-budget checks apply. The caller receives `update_position` for both accepted steps and corrections; accepted steps are also broadcast to peers. Zero input is a no-op. The grid sends the wall impact or crossing sound to the mover and observers. `update_position` travels only from the server to clients.
- The browser client sends relative `move` intents for walking. The server advances travelators on their own cadence.
- A belt-driven `update_position` includes `travelatorId`. The server checks the belt beneath the rider, the one-square move towards the exit, the belt cadence and ordinary passage rules. Walking uses its own movement budget.
- A travelator's `secondsPerSquare` field sets its movement interval. The speed field accepts 0.05 through 1.00 in 0.01-second steps. Older saved records and new belts use 0.10 by default.
- Platforms include `footstepSet`, defaulting to `default` for existing worlds and checkpoints. `welcome.worldConfig.footstepSets` publishes installed set IDs, titles and sample URLs discovered from `client/public/sounds/steps/<set>/`. Platform add/update accepts an installed ID. An unavailable saved choice remains editable and uses the grid's default footsteps until its assets are installed again. If the sound index contains no default samples, the grid sends the bundled default recording.
- Platforms carry a boolean `teleportable` property. Omission in older saved worlds and checkpoints means `true`. Platform creation and updates use the same field as the welcome snapshot and platform upserts.
- Builders with `world.platform.edit` send `platform_add`, `platform_update`, or `platform_delete`. Updates and deletions identify the platform by `platformId`. The server replies with `platform_action_result` and sends accepted changes to all connected clients. An optional `requestId` is echoed on both successful and rejected results so the editor can ignore replies from an abandoned session. Repeated coordinate adjustments are applied sequentially from authoritative results and discarded when the edit fails or the selected property changes.
- `welcome.worldConfig.gridSize` supplies the initial square dimensions for older worlds and a display scale for the canvas.
- `welcome.worldConfig.movementTickMs`: base movement tick. Platforms and inclines publish `travelTimeMs`. The grid supplies `welcome.worldConfig.movementPolicy` with `walkMs`, `climbUpMs` and `climbDownMs` for the current player. A `movement_policy` packet updates those intervals when they change.
- `welcome.worldConfig.movementMaxStepsPerTick`: max allowed grid steps per movement window.
- `welcome.worldConfig.floors`: server-owned floor ids, display names, and exact `z` elevations.
- `welcome.worldConfig.structurePresets`: server-configured wall defaults exposed to World Builder.
- `welcome.structures`: canonical wall-run snapshot stored separately from items.
- `welcome.player`: server-assigned spawn/current self position at connect time.
- `welcome.serverInfo`: server process identity/version metadata:
  - `instanceId`: unique id generated at server startup
  - `serverVersion`: shared app release version used for stale-browser detection and connect/reconnect messaging
  - `gridName`: server-owned user-facing grid name
  - `welcomeMessage`: server-owned pre-login welcome string
- `welcome.uiDefinitions` supplies shared editor definitions.
  - `builderCatalog` supplies ordered World Builder rows for platforms, regions, travelators and inclines. Each row provides its label, tooltip and value type. Fields may include a range, choices, a default or a text length limit. A contextual action appears only in the object list, new draft or existing object editor. Platform footstep choices come from the connected grid. A row with `valueType: "readonly"` shows its `displayValue` with Space help. Clients answer Enter and adjustment keys on it with "<label> is not editable." and the cancel cue, never send `set` for it, and the server rejects one.
  - `itemTypeOrder`: add-item menu order, alphabetical by displayed type label
  - `itemTypes[].tooltip`: item-level tooltip/help text
  - `itemTypes[].capabilities`: server-declared actions supported by the type
  - `itemTypes[].editableProperties`: editable property keys by item type
  - `itemTypes[].propertyMetadata`: property-level metadata (`valueType`, optional `label`, optional `range`, optional `tooltip`, optional `maxLength`, optional `options`, optional `visibleWhen`)
  - `itemTypes[].globalProperties`: non-editable global values (`useSound`, `emitSound`, `useCooldownMs`, `emitRange`, `directional`, `emitSoundSpeed`, `emitSoundTempo`, `emitInitialDelay`, `emitLoopDelay`)
  - `commandMetadata.mainModeActions`: server-authored labels/tooltips for server-backed main-mode commands used by the client command palette
  - `itemManagement.actions`: server-authored labels/tooltips and permission-key metadata for item-management actions (`transfer`, `hand`, `delete`)
  - `adminMenu.actions`: server-authored admin root menu labels/tooltips/ordering for the authenticated user
- Maintainer note: the current server-owned command/menu metadata definitions live in `server/app/ui_metadata.py`.
- Client item UI requires this metadata from the server; there is no fallback item definition map.
- Client property help/type rendering is metadata-driven; it does not infer fallback types/tooltips from hardcoded key heuristics.
- `visibleWhen` supports equality checks and string negation via `!` prefix (example: `{"mediaEffect": "!off"}`).

## Validation Boundaries

- Server is authoritative for all action validation and normalization.
- Server is authoritative for movement acceptance (bounds + wall crossing + rate/delta checks) and rejects client attempts to change `z`. `facingDeg` uses eight clockwise headings: `0` north (`+y`), `45` northeast, `90` east (`+x`), `135` southeast, `180` south, `225` southwest, `270` west, and `315` northwest. Validated turn packets change facing; ordinary movement, blocked movement, teleports, and elevator travel preserve the previous heading.
- Cardinal movement is blocked by a wall on its crossed edge. Diagonal movement is blocked when both possible two-step routes around the shared corner contain a blocking wall.
- Acoustic rays distinguish wall endpoints from interior joints: grazing an actual run endpoint contributes half-strength gain/filtering, while a continuing wall or two-wall corner contributes fully.
- Structure mutations require `world.structure.edit`, which defaults to the built-in `editor` and `admin` roles.
- Server persists account state (last nickname + last position + facing) and restores spawn and facing from that state on auth login/resume.
- Server also supports websocket handshake cookie resume:
  - accepts browser sockets only when websocket `Origin` matches `CHGRID_HOST_ORIGIN`
  - websocket and auth helper routes are scoped under the configured `server.base_path`
  - reads the instance-scoped session cookie from the websocket `Cookie` header
  - attempts resume before sending `auth_required`
  - exposes `GET <base_path>auth/session/clear` to expire the `HttpOnly` cookie (`X-Chgrid-Auth-Client: 1` and matching `Origin` required)
- Server applies auth hardening before accepting login/register/resume:
  - login/register PBKDF2 work runs off the event loop in bounded worker concurrency
  - Authentication failures are limited to 8 per identity at an IP and 20 in total at that IP in a 30-second window. Separate accounts may be online at the same address. Successful sign-ins do not consume these budgets.
  - Authentication logs and throttling use the same client address. Loopback proxies can forward the nearest client address. For a public Compose installation, configure the upstream proxy as described in the [Docker guide](../deploy/docker/README.md#client-addresses-behind-a-host-proxy).
  - auth failures include small randomized response jitter to reduce high-resolution probing
- Server rate-limits each connection in fixed windows configured under `[rate_limits]`:
  - Public, private and command submissions use `chat_submit` with a shared quota of 5 per 5 seconds by default, including chat commands. When the quota is exhausted, only the sender receives the rate-limit message.
  - `item_piano_note`: default 40 note-ons per second. Extra notes are dropped without a reply. A note-off that releases a key the sender is holding always passes, so listeners are not left with stuck notes; a note-off for a key the server never started is dropped.
  - Platform property edits use `item_updates` (default 60 per second). Platform creation and deletion use `item_changes` (default 10 per 10 seconds). Rejections return a failed `platform_action_result` with the request ID.
  - `item_add` and `item_delete` share one budget, default 10 per 10 seconds. `item_update` has its own budget, default 60 per second, because property editing sends one update per arrow-key press. Extra requests get a failed `item_action_result` for that action: "You are changing items too quickly. Please wait a moment."
- `item_add` is rejected with a failed `item_action_result` once the user owns `items.max_items_per_user` items (default `500`, counted by `createdBy`). `item_transfer` is rejected when the target account does not exist or already owns that many.
- Client validates incoming packet shapes and applies runtime behavior.
- Server is authoritative for role/permission checks on every privileged packet.
- Successful authentication, `welcome.auth` and `auth_permissions` carry `voiceSendAllowed`. Role names identify accounts. Feature grants and action rows control the session. The role editor receives raw permission keys for its editable records.
- LiveKit token publish permission is derived from `voice.send`; Chat Grid remains authoritative for all account and world permissions.
- Sound/media field normalization uses shared server policy helpers:
  - `none/off` normalize to empty values
  - bare filenames normalize to `sounds/<name>` for sound-reference fields
  - media URL-like fields are trimmed/validated consistently
  - radio stream metadata fetches only follow validated public `http`/`https` URLs and revalidate redirect hops
- Client-side item edit validation is convenience only; server remains source of truth.

## Heartbeat/Stale Recovery

- Client sends automatic heartbeat `ping` packets every 10 seconds while connected.
- Heartbeat pings use negative `clientSentAt` ids and are internal (not user-visible ping status).
- If websocket close is observed unexpectedly, client starts reconnect flow.
- Two consecutive heartbeat intervals without a `pong` start reconnect flow; a received pong resets the counter.
- Reconnect flow makes up to 8 attempts before stopping. The delay before attempt n is min(30 s, 5 s × 2^(n-1)) with ±20% jitter (about 5, 10, 20, then 30 seconds; roughly 3 minutes in total), and each retry message states the next delay. Returning to a visible tab brings a waiting retry forward; disconnect, logout, and manual Connect cancel recovery.
- After reconnect, if `welcome.serverInfo.instanceId` changed, client announces `Server restarted.`
- Client emits `Connected to server. Version <version>.` on initial `welcome` and
  `Reconnected to server. Version <version>.` after reconnect. On initial login, the connection notice and any message of the day appear on separate lines in a single live-region update. Each has its own history entry. Players can read the current message again with `/motd`.
- If `auth_required.serverVersion` or `welcome.serverInfo.serverVersion` differs from the browser release, the browser tries one cache-busted reload for that version. The grid also sends `expectedClientRevision` as an alias of `serverVersion` so cached 0.1.x pages can pick up the upgrade.

## Ambiance regions

- `welcome.ambiances` contains server-owned inclusive rectangles: `id`, `name`, `soundId`, `floorZ`, `startX`, `startY`, `endX`, `endY`, `volume`, `fadeDistance`.
- `welcome.worldConfig.ambianceTypes` contains the server-discovered `{id, title, url}` sound catalog.
- `ambiance_add` creates a default one-square region at the caller's position; its name is Ambiance, the first configured sound is selected, volume is 25, and Fade distance is 5.
- `builder_authoring` with `kind: "ambiance"` accepts the selected field and its observed revision. The grid resolves sound, volume, fade, name and rectangle edits. `ambiance_delete` takes the ID and revision shown at confirmation.
- Every mutation requires `world.structure.edit`. Bounds, minimum area, sound selection, and numeric/name validation are server-owned. Overlap is allowed.
- Accepted mutations broadcast `ambiance_upsert` with the complete `ambiance`, or `ambiance_remove` with `ambianceId`, before sending the caller the correlated `builder_authoring_result` for a field edit or `ambiance_action_result` for creation and deletion (`ok`, `action`, `message`, optional `ambianceId`).

## Wall doors

A wall carries its doors as offsets from the run start. Welcome and structure upserts include public door state, configuration and revisions. The server persists private lock verification data with the structures dataset. Public packets omit credential material.

Builders use `builder_authoring` to add or edit a door. To remove a door, the client submits its ID and the revision shown at confirmation. During play, a client sends `door_action` with `interact` for the selected door. The grid checks position, permissions and current state, then chooses the operation. A `door_action_result` can prompt the caller for an exclusive keypad session. Each `keypad_digit` appends one ASCII digit to the private session. Only `keypad_submit` verifies the accumulated string, preserving leading zeroes. Cancellation uses `keypad_cancel`. The server owns both the keypad inactivity limit and any automatic relock deadline. Enabling keypad mode arms the lock as part of the same server update. Unlocking changes lock state independently of movement and closing. A door movement sound carries the wall orientation so listeners on either side hear it at the doorway; intervening walls still affect transmission. Use ordinary structure upserts to update crossing, rendering and acoustic state for everyone.


### Piano input

Live piano note and recording requests identify the active `sessionId`. A key or command from an earlier opening of the same piano cannot change its new session. A live piano sends the player's base MIDI pitch on key-down. The grid applies the current octave and records the accepted pitch. Key-up releases the accepted note even after an octave change. The `pianoPitchMap` in each piano snapshot lets a player hear a key immediately at the grid's projected pitch. Remote note and playback packets carry the final MIDI value.

### Manual world checkpoints

The grid sends `checkpointUi` at welcome, on permission changes and in checkpoint results. The browser client renders its ordered operations, field metadata, confirmation choices and help. A client sends `checkpoint_action` with `capture`, `list`, `preview`, or `restore`. The server checks the caller's permissions and returns a private `checkpoint_result`. Listings and previews expose summary counts and warnings. Restore requires both view and restore permissions, the checkpoint ID, and the world revision from preview. The server rejects a stale comparison and returns a refreshed preview.

After durable publication, `world_restored` replaces each connected client's items, structures (including doors), ambiances, and regions using the public welcome representation. Position updates reconcile affected players. Door PIN verification data and recorded song data stay server-side.

- `item_update` applies to ground items regardless of the caller's position and to items held by the caller. Each request validates the item's current carrier and the caller's edit permissions, including ownership for `item.edit.own`.

The welcome item catalog includes `interactionMetadata` alongside `propertyMetadata`. `secondaryUse` is derived from the registered item handler. A whiteboard also publishes `maxEntries` and `maxMessageLength` from its authoritative definition. Clients use these descriptors for available actions and entry controls. Every mutation is revalidated by the server.

Door activation uses `door_action` with `action: "interact"` and optional `manualLock`. The server selects open/close or lock/unlock from its current state, validates the approach side and revision, and uses the existing keypad policy. `requestId` is echoed on results. Accepted keypads return a private `keypadSessionId`, which clients include with subsequent digits and cancellation. Expiry and final-digit results identify the same session, so a late reply cannot close newer input. An early cancellation names the opening interaction. Once the grid accepts it, digits and cancellation name that exact keypad session.

Wall, ambiance and region authoring packets echo an optional `requestId` in their action result, including permission and validation failures. Editors match the result to the originating editor session and entity. Concurrent arrow input remains ordered; a newer canonical result retires older previews, while an earlier rejection preserves newer input. The server publishes the complete canonical entity before a successful result.

`builderCatalog.wall.type.options` and `builderCatalog.ambiance.type.options` come from this grid's configured wall presets and discovered ambiance sounds. The ordered field rows provide the labels, property help, limits and controls used by the browser editor.

### Server-owned travelator movement

The server runs belt motion independently of each rider's manual walking budget. Landing on the directed entrance waits for a walking step onto the belt; landing anywhere else on it (including the opposite end or a teleport arrival) boards automatically. Belt timing uses `secondsPerSquare`, attempts at most one step when due, and does not catch up missed ticks. Manual walking can oppose the belt or leave sideways. A blocked belt continues retrying, so opening a door lets a waiting rider move without pressing a direction again. One wall-contact cue is emitted per unchanged obstruction; there is no spoken blockage message.

Welcome users/player and every canonical `update_position` include nullable `ridingTravelatorId`. Clients key continuous slide audio to that rider ID. The grid emits `world_sound` for terrain footsteps, travelator entrances and boarding. Its sound URL, gain, actor ID and local-feedback flag determine the recording and which listener hears it centered. A teleport landing uses the same entrance rule. Network position packets alone never replay a step.

Deploy client and server together and reload cached browsers. Legacy inbound positions tagged with `travelatorId` receive a canonical correction and cannot add a second automatic step. Elevator passengers, active teleports, clients waiting for the world, and revoked sessions do not ride. Teleport reservations reset boarding even when a very short trip completes between periodic observations. Deleting/editing a belt and restoring the world reconcile boarding without requiring user input. No data migration is needed.


### Travelator authoring projections

Servers advertise `travelator_authoring` explicitly. Clients send correlated
`travelator_authoring` requests with `action` `new`, `inspect`, `set`, or `create`.
`new` seeds a draft at the actor; `inspect` accepts `travelatorId`. `set` accepts
`field` and either a scalar `value` or relative `operation` (`previous`, `next`,
`pageUp`, `pageDown`), plus either an actor-owned `draft` or an existing
`travelatorId` and `expectedRevision`. `create` accepts a complete draft.

`travelator_authoring_result` echoes `action` and `requestId` and returns `ok`,
`message`, and when available canonical `draft` values (the live schema without
`id`), ordered `fields`, persisted `travelatorId`, and an opaque `revision`.
Fields extend the welcome BuilderField contract with scalar `value` and optional
`displayValue`. The server computes axis-specific limits, endpoint presentation,
slide labels, direction changes and initial placement. Clients render and adjust
these fields through shared property controls, serializing edits behind replies.
The server resolves relative operations from the canonical live field value, so
queued arrows and page keys cannot apply a client-computed stale value.
At a range limit the server returns the current fields and its rejection reason.
Clients announce the reason and play the cancel cue.

Existing absolute edits and delete confirmations carry the revision the player actually saw. Concurrent changes
reject stale edits and return refreshed projection/revision; clients retain typed
text for review, discard queued arrow steps and ignore replies from closed editors.
Preview drafts are stateless, private to the requesting client, and may temporarily
lack platform support; create/persist validate full platform coverage and overlap.
Preview and inspect do not consume mutation budgets. Deletion sends `travelator_delete` with the revision shown at confirmation. Saved edits use the server's field projection.

### Inclines

Servers advertise `incline_authoring`. `incline_authoring` takes the same `action`, `requestId`, `draft`, `field`, `value`, `operation` and `expectedRevision` as `travelator_authoring`, with `inclineId` for a saved incline. `incline_authoring_result` has the same shape as `travelator_authoring_result`, with `inclineId`. The same server code path handles both kinds. `incline_delete` carries `inclineId`, `expectedRevision` and an optional `requestId`, and is answered by `incline_action_result` (`action: "delete"`). There are no `incline_add` or `incline_update` packets.

A new draft reply looks like this:

```json
{"type": "incline_authoring_result", "action": "new", "requestId": "r1", "ok": true, "message": "",
 "draft": {"name": "Incline", "lowerX": 5, "lowerY": 5, "lowerZ": 0, "direction": "east", "length": 10, "riseTenths": 10, "travelTimeMs": 200},
 "fields": [{"id": "name", "valueType": "text", "value": "Incline", "...": "..."},
            {"id": "rise", "valueType": "number", "range": {"min": 0.1, "max": 100, "step": 0.1, "anchor": 0}, "value": 1, "...": "..."},
            {"id": "upperEndpoint", "valueType": "readonly", "displayValue": "15, 5, 10", "...": "..."},
            {"id": "create", "...": "..."}]}
```

The draft and saved record store `riseTenths`. The editor submits the number the builder typed. The server checks the published range, rounds incline rise to the nearest tenth (0.25 becomes 0.3), and stores that height in integer tenths. Travelator speed uses the same rule with its published hundredth-of-a-second step. The browser reads the accepted value from the reply. Relative operations step the shown decimal and round to tenths, so repeated `next` from 0.1 gives exactly 0.2, 0.3 and so on. `upperEndpoint` is read-only and may show a fractional elevation in a draft, such as `15, 5, 1.5`; `create` then reports that the upper endpoint must reach a whole elevation. `create` and saved edits also require platforms under both endpoints and reject an endpoint entry already used by another incline in the same direction. Geometry edits and deletion are rejected while anyone stands on the incline's interior, for example `Alex is on West stairs.`; name and travel-time edits are allowed.

`move` needs no new fields. Walking from an endpoint follows the platform even along the axis of the incline. Only `climb` can enter or advance along the incline. Each accepted step publishes `update_position` with the recalculated integer `z`, the `floor:<z>` acoustic zone and `movement: "walk"`. The arrival projection sends `location_arrival` with the incline name on entry and the landing platform name on the step that lands on an endpoint, including a one-square incline. Arriving on an endpoint square at its elevation also names each incline that can be entered from there, as `<name>, up <direction>` for a lower end (the uphill direction) or `<name>, down <direction>` for an upper end (the downhill direction), with lowercase compass words. The incline just left is not repeated as an entrance. Entrances are discovery features keyed by their spoken label, so an entrance is announced once per arrival, not while standing or turning there, and a wide staircase built from parallel one-square-wide inclines with the same name and direction reads once along its foot. The order is the landing, then entrances, then item, door and user labels. Walls apply only on the edge between an incline square and an endpoint, on the endpoint's floor; a one-square incline's edge is walled on both floors, and `C` and doors on either endpoint include the other floor's wall on that edge, naming a door and a wall that share the edge separately. The mover receives the wall's `world_sound` at their own `z` and acoustic zone, and everyone else receives it with the wall's floor `z` and zone. A door on such an edge is offered, discovered and operable from the adjacent incline square; other doors are not, and `door_action` is rejected with "Step off the incline to use doors." Floor items are not reachable from an incline interior. Drop stays offered so its refusal is spoken, and `item_drop`, `item_add` and `item_duplicate` are rejected with "Step off the incline to drop items." or "Step off the incline to place items." Placement is refused only when applied; command grants such as `addItem` do not change as a player walks on or off an incline, though the item action list omits Duplicate there. Creating, editing or removing an incline refreshes `door_actions` for players whose reachable doors change. A door's open and close `world_sound` reaches everyone else on the wall's floor and reaches the actor at their own `z` and acoustic zone, so a door operated from an incline is heard.

A person's place is their square plus the incline they stand on. A ramp square can share `x, y, z` with the floor below, so being in the same place, handing items over and arrival discovery compare places, not coordinates. Readout directions keep `here` for a shared place. Someone at the same `x, y` and the same whole-number elevation, but in a different place, is `same square` at the same exact height (for example where two ramps cross), otherwise the readout gives the vertical distance above or below. Riders on the same incline hear distance, compass direction and uphill or downhill, including across whole elevations. Locate includes them at their actual elevation. Other targets at a different height include the vertical distance alongside any horizontal direction. A disconnecting player's carried items are dropped before any other cleanup, so a save during disconnect never records them under a ramp. Items carried on an incline are saved, captured in checkpoints and dropped at its nearest endpoint. A `teleport_to` a person on an incline's interior targets that incline's nearest endpoint, and the usual destination checks apply there. From an incline interior, a person on the floor directly below is a valid target rather than "Already here." A list teleport may start from an incline interior.

The `builder_action_ids` capability explicitly advertises correlated results for the geometry editors. A catalog row alone does not imply request-ID support. Clients that depend on correlated results should require this capability before opening wall, ambiance or region editors.

### Shared wall, door and ambiance authoring projections

The `builder_authoring` capability advertises revision-bound semantic edits. A client sends `builder_authoring` with `kind` (`wall`, `door`, or `ambiance`), `action` (`inspect` or `set`), a `requestId`, `targetId`, and `parentId` for an embedded door. `set` also supplies the opaque `expectedRevision`, `field`, and either a scalar `value` or a relative `operation` (`previous`, `next`, `pageUp`, or `pageDown`). Replies echo the request and contain the current public `entity`, ordered `fields` with values, help and live limits, and its `revision`. A door edit that requests keypad mode without a PIN returns `pinSetupRequired`; the client then collects and confirms a PIN, and that PIN write enables keypad mode. Rejected concurrent edits return the refreshed projection when the caller still has permission. A successful public upsert precedes the private reply; its projection is refreshed after that awaited broadcast.

Wall endpoint and slide fields use absolute coordinates. The server owns the axis, endpoint limits, door offsets and rotation. Ambiance edges and slide origins also apply atomically through the same validation used by unit-arrow edits. Clients display server-provided `displayValue` where available, keeping scalar values for adjustment. These projections reuse `uiDefinitions.builderCatalog`; they do not define another platform or region catalog.

A wall inspection also returns `placement`, sourced from the door catalog, describing the absolute coordinate for a new door along that wall. To add it, send `kind: "door"`, `action: "create"`, `parentId`, the wall's `expectedRevision`, and the chosen scalar position as `value`. The server resolves the offset and validates both walkable sides. If creation is rejected, inspect the wall again before retrying a retained typed position.

Door fields hide keypad-only controls until keypad mode is enabled. `field: "pin"` carries the confirmed PIN in the dedicated private `pin` field, never in `value`; `field: "clearPin"` removes it. Projections expose only `hasPin`, never a PIN or verifier. PIN writes reuse the existing policy, hashing, permission/revision recheck, keypad-session cleanup and lock defaults. Malformed builder packets receive secret-safe diagnostics. The browser client reads labels, help, limits and option IDs from the same door catalog, and opens private PIN confirmation when the server requests it.

Door names are trimmed and must remain nonblank in DoorRuntime for every editing route, matching the existing browser rule.

### Shared piano performance and demo lifecycle

`item_piano_recording` also accepts `demo` and `stop_demo` on servers advertising
`piano_demo`. `demo` runs the bundled `client/public/piano_demo.json` through the
same authoritative playback scheduler as a saved recording. It broadcasts note-on
and note-off packets to the performer and nearby listeners, without replacing the
item's `songId` or durable recorded song. The server Docker image includes this
shared resource. Deploy the matching browser and server together.

Demo and saved playback are rejected during recording or paused recording. The
shared piano keyboard definition supplies the same command availability
hints. Entering a piano returns the actual recording/playback state. Demo stop is
restricted to the actor who started that run and remains available after movement
or a permission change. Exiting piano mode stops only that actor's demo; C retains
its existing shared stop-playback/stop-record behavior. Disconnect, deletion and
world restore cancel runtime demos. Every run uses a distinct synthetic sender ID,
so delayed cleanup cannot release the replacement run's same-named notes.

Live keys are tracked by actor, item and key identity. Accepted note releases are
not subject to placement, permission or note-rate restrictions, preventing stuck
notes after forced movement. New recording/playback/demo runs consume the existing
piano rate budget; cleanup actions remain available. The browser client
release held notes on focus loss and exit and preserve the MIDI captured at key
press even if the octave subsequently changes.
An installed client skips editable item fields whose optional control type it does not recognize. Known controls and required world state retain their normal validation.
World Builder categories are ordered by the server in `uiDefinitions.builderCatalog.root`. Each row has a stable ID, label and tooltip. A live role change replaces the rows using `auth_permissions.builderMenu`. Each client opens supported categories through its browser controls. The server rechecks permissions for every builder mutation.


### Elevator acoustic phases and passengers

Outbound elevator items include `elevatorAcousticPhase` while their doors are
opening, arriving or closing. Its `id` identifies the server phase, `state`
identifies its direction, `elapsedMs` is sampled when the snapshot is built, and
`durationMs` gives the complete phase duration. The server supplies the same
representation in item upserts and full world snapshots, including reconnects.
Clients advance the sampled elapsed time on their local monotonic clock and
interpolate transmission from zero to one while opening or one to zero while
closing. Repeated local audio updates preserve that clock. The browser client receives
the door fade duration from the server. A fully open door transmits fully and a
closed or moving cabin remains isolated.

`elevator_passenger` carries `itemId`, `playerId`, `event` (`entered` or `left`) and
one ready-to-read `message`. The server targets each notice to the other riders
and floor listeners within 20 squares of the doorway. For an exit over empty
space, the audience is based on the departure landing before the passenger falls.
Clients present the event once without inferring another notice from position
changes. These notices are live events and are not replayed by world snapshots.


### Platform and named-region editor projections

Public platform and region snapshots carry an `editor` projection with an opaque
`revision` and ordered `fields`. Each editable row includes its current `value`,
shared help and limits, available choices and optional `displayValue`. Region
edge limits and slide limits come from the current canonical rectangle. These
projections appear in welcome/restore snapshots and upserts and are excluded from
world persistence and checkpoints.

The clients submit existing property edits as `platform_update` or
`region_update` with a `field`, the projection's `expectedRevision`, and either a
typed `value` or a relative `operation` (`previous`, `next`, `pageUp`, or
`pageDown`). Region edge coordinates and slide positions accept absolute
coordinates for typed input. The server resolves adjustments using the current
field definition and validates the result through the live
geometry services. Platform support checks, player relocation, save scheduling
and broadcasts use the existing mutation path. A stale or rejected mutation
returns the current public snapshot before its correlated failure result so the
editor can refresh without applying a local prediction. Delete confirmations
also carry the revision they displayed.

After a platform field rejection, clients discard queued steps for that field
and keep relative steps queued for other fields. Queued absolute typed values
are discarded because they were entered against the rejected editor state.
Queued work is sent only while the same platform editor remains open. After
success, the next adjustment uses the accepted revision. A platform adjustment
announces the accepted field value. If moving a corner swaps the endpoints of
that axis, the server supplies the resulting range for the announcement.

Public platform, region, wall, ambiance, travelator and incline records include a
server-generated `sortKey`. The browser client uses it for builder lists, including live
renames and elevation changes. It is excluded from saved world data and revisions.
Platform creation begins with a correlated `platform_new` request. Its
`platform_action_result` supplies the server-positioned `draft` and ordered
`fields`. The browser client edits that draft through the shared controls and submits
`platform_add` for complete server validation. Region creation keeps the
existing one-square placement behavior.
Public item snapshots carry ordered `inspectFields` and `editorFields` with current values and their display text. Editor snapshots supply current field visibility and values. The welcome catalog supplies control metadata. A write must select one projected field. To edit, send `item_update.fieldEdit` with a field and operation. Absolute `set` requests include the observed item version and a value. Relative `next`, `previous`, `pageUp`, and `pageDown` operations adjust the current authoritative value. The server checks edit permission, field visibility and validation again when applying the change.

The browser client sends walking as `move` intents without predicting coordinates or
rotating against a locally cached heading. Accepted presence updates include
`movement: "walk" | "travelator"` only when the server actually changes placement
through its walking/belt path. Rejections, unchanged placement, elevator travel,
and other corrections omit this tag. Clients announce landing discovery and play
walking samples from confirmed movement once. A manual step while riding a belt
is tagged `walk`; a belt push is tagged `travelator` and suppresses ordinary
footsteps. Travelator entrance and boarding sounds keep their existing shared
presentation. Wall and platform-edge contact sounds come from the server. Held
contact repeats are suppressed until the contact changes, movement succeeds, or
input pauses for more than two walking ticks.
Wall inspection supplies available absolute door positions in `placement.options`.
The browser client submits door creation through `builder_authoring` with the inspected
parent wall revision. The server checks current wall and platform support again.
An unsupported optional builder control is skipped before its value is decoded.
Supported controls and required world state retain their ordinary validation.
The welcome `worldConfig.textPolicy` supplies nickname, message-body and raw
compose limits to the browser client. Lengths count Unicode code points. Browser typing,
paste and mobile input preserve supplementary characters at these limits.
The server checks submitted content and reports rejections through the existing
nickname/chat result packets. Public and private bodies remain limited to 500
code points independently of command prefixes or quoted recipients.

The server trims display nicknames and applies Unicode NFC normalization. It
rejects C0/C1 control characters and unpaired surrogates, and preserves printable
spelling including punctuation, combining scripts and emoji joiners. Nickname
collision detection and private-message addressing use the same NFC/casefold
key. Clients display the returned canonical spelling. Before welcome, stored
names are validated and reserved against authenticated connections. Invalid
stored values fall back to the account name, and colliding names receive a
bounded numeric suffix. The resulting canonical nickname is persisted.
The nickname draft has a separate `nicknameInputMaxLength` raw-input budget.
Final nickname length applies after server NFC normalization, so a decomposed
accented draft can normalize to a valid name even when its raw length is larger.
Clients send these drafts unchanged for canonical validation.
Elevator snapshots include `elevatorControls` with a selector title, ordered destination `options` and `autoOpen` on entry. These rows use the actual current or target landing, platform names and configured stops. Clients render the projection and submit the selected elevation through `elevator_select_floor`; the server rechecks cabin occupancy and the destination.

`item_piano_status.controls` supplies per-client piano action rows with labels, shortcuts and help. A row with `unavailableMessage` is a server-projected physical-shortcut rejection: clients omit it from menus and announce that message when the matching key is deliberately pressed, without sending an action. Enter/demo and X/saved playback use the same canonical recording denial during both recording and pause. Recording actions carry `recordingActions`; setting actions carry a `field` and either a relative `operation` or a `value`. `item_piano_recording` accepts `action: "controls"` to request a fresh projection, returned with status event `controls`. Permission changes and other nearby recording transitions refresh the projection. Clients keep held keys, note releases, key repeat and local synthesis. Existing server recording and item-field validation apply when commands execute.
Door keypad sessions publish `keypadPolicy` and `keypadDeadlineMs` in active
`door_action_result` packets. The canonical policy in `server/app/door_policy.json`
supplies the allowed range (`minLength` and `maxLength`) and prompts for both operation and confirmed builder entry. The range is the same for every door.
The builder PIN field carries the same policy. The server expires inactivity and
notifies the matching private session through `keypad_cancel`; clients close
entry when that notification arrives.

Welcome includes `doorActions`. Later `door_actions` packets replace the receiving
player's nearby choices after canonical position, elevator, structure, platform
or restore events change them. Each target includes its door revision, compass
direction, discovery label and an optional `secondaryLabel` for an available
lock/unlock action. Clients use those choices for their action menus and command
availability. Actual door operations still recheck adjacency, state and revision.
Read-only world descriptions are requested when their UI opens using
`world_readout` with a correlated request ID and kind `location`, `users`, `items`,
`people` or `held`. Results contain canonical text or ordered identity/position
entries with location, relative direction and carrying descriptions. Region
names are ordered by area, then case-folded name and stable ID, before the
platform name. `locate_result.target.description` uses the same formatter.
Clients retain local voice gain/mute indicators and locator audio rendering.

Nearby `item_actions_result` replies include explicit `itemOrder` and an optional
`defaultUseItemId`. Held items precede placed targets. Cabin interactions expose
the current elevator plus the actor's held items, keeping floor targets outside
the cabin out of keyboard selection. The default preserves Enter using the
current car directly. Eligibility is rechecked when the selected action runs.

A successful delivery of the actor's own canonical position can produce one
private `location_arrival` follow-up with feature labels and item/door/user cue
flags. Unchanged positions and repeated squares inside the same item footprint
retain feature identities. Other recipients' movement does not recompute this
actor's discovery. Welcome and world restore seed fresh baselines silently.
Arrival people are filtered by acoustic zone and incline so a cabin and
landing, or a ramp and the floor below it, remain separate; stepping between a
ramp square and the floor square with the same coordinates is a new arrival. Incline names, landings and incline entrances come before item, door
and user labels. Clients play the existing indicator tones and render these labels,
without inferring a second discovery from their local geometry.


Elevator sound uses `welcome.worldConfig.elevatorAcoustics`, with `soundTransmission: 0.25` and `occlusionLowpassHz: 800` while the cabin is closed. The browser applies the wall barrier gain and cutoff curves as door phases open and close. Each distinct cabin contributes one barrier.

`elevator_position` carries `itemId` and integer `z` for a moving cabin. This transient height drives cabin ambience spatial position and range, including an empty car passing a listener. Welcome and item snapshots include optional `elevatorTravelZ` for a car in transit, so a joining client starts at the current height. Arrival uses the normal item upsert to clear it. Riders and carried items retain the existing authoritative progressive position updates. Intermediate heights are excluded from saved item state and checkpoints.
