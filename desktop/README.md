# ChatGrid for Windows

On connection, the window title identifies the grid and the client reads its welcome message. You can review the message in History.

The native x64 Windows client is in development. Choose **Grid → Connect** to open the connection dialog and enter the same grid URL you would visit in your browser, including its path. Enter your account details there to log in, or choose registration and confirm your new password. The same account menu action changes to **Log in** while awaiting authentication and **Log out** when signed in. **Disconnect** leaves the grid and keeps its remembered sign-in available for Connect. Each new installation starts with an empty list of grid addresses.

Run the ChatGrid Windows x64 installer and open ChatGrid from the Start menu. On the grid, arrows or WASD walk, Enter uses an item, and C reads your location. Use slash to compose chat, Escape to return to the grid, and comma or period to review history. Shift+K and **Grid → Grid commands** open the available commands. Alt+1 returns focus to the grid or current menu. The Users, Items, Chat and Audio menus group commands from the same grid palette. Open Settings from the Grid menu or with Ctrl+comma.

Use `/msg Alex Hello` or `'Alex Hello` in chat. Quote full names containing spaces, for example `/msg "Alex Lee" Hello`. The server owns command syntax and recipient matching. Sending keeps the compose draft until the server confirms delivery. Validation or delivery errors keep it for correction, and changing focus while waiting does not redirect focus when the result arrives. The connected server must advertise `chat_submit` support before the native client transmits compose text.

The floor map shows your current level. Right-click an item to open its actions. If several items occupy the same square, choose one from the list. You can edit an item remotely when you have permission. To pick it up, move onto a square it occupies.

## Building and checking

On a voice-enabled grid, Windows joins the same LiveKit room as the browser. Press **M** to start transmitting on the default Windows microphone and press **M** again to mute. Microphone transmission starts muted on each connection. Remote voices use each speaker's confirmed grid position.

Press **Shift+1** to hear your own microphone locally. Press **Shift+V** and speak for five seconds to calibrate its gain. Calibration saves the gain for future sessions. Both controls work while transmission is muted. Use headphones for local monitoring. If an active microphone disconnects, Windows tries the current default input. If the replacement fails immediately, transmission returns to muted.

Press **Shift+E** to choose a microphone effect. **Shift+Plus** and **Shift+Minus** change its strength by five. The client remembers the level for each effect. The effect applies to local loopback and to the voice other people hear.

Install the x64 MSVC Build Tools with the Windows SDK and redistributables, Rust via rustup, CMake and Ninja. Run these commands in `desktop`. Rustup reads the pinned version from `rust-toolchain.toml`.

```powershell
cargo build --locked
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
uv run --project ../server --frozen --all-groups python scripts/test_session.py
pwsh -File ./tests/ui-smoke.ps1 -Executable ./target/x86_64-pc-windows-msvc/debug/chatgrid.exe
```

The session test starts the signaling service with a temporary database and two independent logins. UI Automation checks keyboard controls, focus and the announcement transcript on a private Windows desktop. Both UI test commands (`scripts/test_ui.py` and `tests/ui-smoke.ps1`) launch the test client with Prism speech off and route its mixer to a silent output. Rebuild the executable first so it recognizes this mode. For listening checks, launch ChatGrid normally with headphones and your screen reader.

The **Windows client** GitHub Actions workflow runs the installed application's UI scenarios on a hosted Windows machine. Use that check when working with an older executable or when you want to keep the entire GUI test off your computer.

Press Shift+Z on the grid to open Users. The server supplies the actions your account can use. Administrators can manage roles and permissions, assign roles, ban or unban accounts, and confirm account deletion. To exercise these controls on a disposable grid, run `python scripts/test_ui.py --admin --executable <path-to-chatgrid.exe>`.

Run `python scripts/test_voice.py <path-to-livekit-server.exe>` for the media integration test. It starts a temporary local LiveKit server, sends a generated tone from a second participant, and checks stereo position and silence outside hearing range. CI pins the server binary and verifies its SHA-256 digest. To use the same default-route IPv4 NIC selection in PowerShell, pass `--rtc-ip (& ./scripts/rtc-ip.ps1)`. The selector reads independent CIM routing, interface and address rows; `pwsh -NoProfile -File tests/rtc-ip.ps1` checks multi-adapter selection.

With focus on the grid, press P for the signaling server's round-trip time in milliseconds. It plays the same short cue as the browser.

Press I for the closest item or L for the closest other user on your level. Windows plays the directional locator tone and reads the distance, direction, coordinates, regions and platform. On a multi-square item, the locator uses its nearest occupied square.

After a network interruption, Windows retries your last authenticated grid up to eight times. A successful reconnect restores the session using an in-memory token. Choosing Disconnect cancels retries. When the server has revoked the session, log in again.

If the account signs in elsewhere, the displaced window stops voice and world playback and announces the reason. Choose Connect for that grid to switch back while its manual reconnect credential is valid. Choosing Log out forgets that credential and asks for the password at the next login. The username is remembered.

## World sound

In the user list (Shift+L), Left and Right adjust the selected person's voice from 0.5 to 4 in steps of 0.05. Press Applications or Shift+F10 and choose **Mute voice for me** to silence their voice. You can still hear the world sounds they make. Unmuting restores the volume you set.

Press Enter on an elevator to call it, board, or exit. A car with more than two stops opens the floor list when you board. Use Up and Down to browse, Enter to request a floor, and Escape to stay aboard. While riding, **Choose floor** in the command palette reopens the list. Shift+Enter reports the elevator's status.

Walking sends a direction to the grid. The grid confirms the pose and supplies the footstep, travelator entrance or boarding recording for that landing. Windows renders the local step centered and positions other players' sounds in the world. Nearby users' footsteps and canonical world sounds use the web client's three-dimensional distance falloff, stereo positioning, wall filtering, and elevator cabin transmission. Opening and closing cabin doors fade cross-zone sound from the server-provided timeline, including when joining or reconnecting partway through a door phase. The grid sends passenger enter and leave notices to riders and people near that doorway.

Generic item emitters use the server's sound, volume, range, and horizontal direction settings. Their source follows the nearest point of a multi-square footprint or the current carrier. Ambiance rectangles use their configured volume and edge fade, and matching recordings share a playback clock. Compressed recordings are decoded as they play. Item audio uses layer 2, and ambiances use layer 4.

Using a clock plays its recorded time from the clock's position on world audio layer 4. Hourly announcements and alarms use the same recordings and playback order as the web client.

The shared renderer also exposes canonical per-user gain, pan, and filtering for native voice tracks. Sound settings apply to active sources as well as new recordings.

Press Shift+4 to toggle headphone HRTF. In this mode Q and E turn, movement follows your facing direction, and positional sounds use measured ear responses for direction and height. When you stand on an item's sound source, you hear its original stereo recording. Shift+M toggles mono. Both preferences appear as checked items in the Audio menu and persist between sessions.

## Installer and updates

Windows checks for updates in the background at startup. An available update is offered before connecting or after disconnecting. Choose **Help → Check for updates** to check during a session. Accepting the offer downloads and verifies the installer, closes the client, and reopens the updated app at its disconnected window.

With NSIS on PATH, run `./installer/package.ps1`. The per-user installer is written to `dist/ChatGrid-<version>-windows-x64.exe`. You can also pass the path to `makensis.exe` with `-MakeNsis`. The Windows CI workflow builds the installer as a downloadable artifact.

For a public release, set the Cargo package version, build and test that version, then attach the installer to a published GitHub release tagged `windows-v<version>`. **Check for updates** in the Help menu checks the ChatGrid repository independently of any connected server. An update requires user confirmation. The client verifies the release asset's size and SHA-256 digest before running setup.

## Shared behavior

The desktop client uses the existing grid WebSocket under the selected URL, including path-based deployments. The server authenticates users, checks permissions, validates actions, and publishes the resulting state. The desktop process owns Windows controls, focus, speech, and sound playback. Shared help, changelog, and bundled Ogg recordings come directly from `client/public`.

World Builder → World checkpoints lets authorized users save a named checkpoint or browse previous saves. Select one to hear the server’s comparison and any warnings. Restoring affects everyone and requires a separate confirmation. The server saves a recovery checkpoint first.

Web and Windows use the same grid actions for items, World Builder, travelators, and elevators. Both send walking intents and report the grid's confirmed movement. Each client handles its audio devices, HRTF, and playback timing.

The native window routes world and item one-shot cues through the shared positional renderer. The listener and acoustic scene follow confirmed server updates, including platform footsteps and elevator zones. Settings contains master volume, interface feedback, speech and device selection. The Audio menu shows checkmarks for world, item, media and voice playback. The grid uses the web commands `1`, `2`, `3`, `4`, `-` and `=` for these layers and master volume. Number toggles act once per keypress.

### Media loading boundary

Native media requests use the connected grid's mount path. Authentication stays in
memory for that session; a cookie is obtained from its existing `auth/session/set`
endpoint, and attached only to that exact origin and grid path. Other-origin URLs
use the grid's authenticated `media_proxy.php`. Redirects are rejected rather than
forwarding credentials, including sibling paths and subdomains. Disconnect, logout,
and a new login revoke pending reads and partition cached assets.

Missing custom event/step/loop assets download in background (32 MiB/file,
64 MiB compressed cache, four normal requests plus two reserved urgent event
requests). Nearby platform footsteps preload continuously, including newly added
grid sets. Custom event decoding uses two bounded background workers and the shared
64 MiB decoded cue cache. A cold item-use recording can play if it becomes ready
within one second and still belongs to the same live item/world/login; expired,
removed and muted events are discarded. Footsteps are never replayed late.
Custom item/ambiance loops use at most eight background decode feeds and the shared
nonblocking PCM transport. Four execution workers serve all eligible item-file loops,
including bundled recordings; this does not reduce the 64-output limit. Full queues
never block another item. Small looping recordings cache at most 65,536 decoded
samples each (256 KiB, or at most 16 MiB across 64 item sources). Matching ambiance URLs share one decoder and clock.
The combined loop budget stays at 64 outputs and 128 MiB of active encoded data,
including decoders that are still retiring. Cache entry counts are bounded even
for empty recordings. Streaming decoders use bounded background workers,
128 KiB read-ahead and six PCM chunks; radio render callbacks never wait for HTTP or
compressed decoding. Shared PCM buffering preserves stereo frame alignment during
starvation and retains the existing six-frame voice queue behavior.

Radios sharing a stream URL use one live decoder and clock, with separate positional
station outputs and stereo/mono/left/right routing. `3` toggles media independently
of item/world sound. Bundled and cached recordings support PCM WAV, FLAC, MP3,
AAC-LC (ADTS AAC and MP4/M4A), ALAC in M4A, and Vorbis or Opus in Ogg or WebM. The same
bundled decoders serve custom item/use/ambiance sounds and network media; no system
codec installation is needed. Network MP4/M4A must have its metadata before the
audio data (often called faststart), because live streams are not randomly seekable.
Ordinary downloaded/cached M4A files can keep their metadata at the end.

Ogg and WebM identify containers, not codecs: both Vorbis and mono/stereo Opus
are decoded in the application. The maintained libopus adapter is bundled and
statically linked; it needs no DLL or installed Windows codec. Existing HTTP,
cache, worker and PCM queue limits still apply. Cached Opus supports seeking with
an 80 ms decoder preroll; live network streams remain nonseekable. Live voice uses
LiveKit's independent WebRTC decoder. Files/streams using other codecs, encrypted
media remain follow-up parity work.
`cargo test --lib encoded_media_codecs` checks actual encoded fixture PCM, cached
loop repetition, and HTTP playback with byte-for-byte Windows curl verification.
The small synthetic fixtures and reproduction commands are in
[`tests/fixtures/media`](tests/fixtures/media).

Item-file emitters use the same speed/tempo presentation curve as the browser.
At default speed, tempo changes duration while preserving pitch. Changing speed
makes the combined speed/tempo rate change pitch too. These controls update the
current recording without restarting it; initial and between-loop pauses remain
wall-clock durations. Use sounds, ambiances, travelators, cabin loops and radio
streams keep their existing rates. The MIT-licensed [Signalsmith Stretch library](https://github.com/Signalsmith-Audio/signalsmith-stretch)
handles pitch-preserving playback on background workers; audio render callbacks
consume only bounded prepared PCM.

Server teleport phases drive the same start loop and arrival recording as the web client. Item teleporters fade location audio out and back in. List travel animates the listening position while retained coordinates continue to reflect the server. Completion, cancellation, disconnection and world restores clear the listening override and stop the loop.

Settings lists microphone and playback devices by their current friendly names,
including System default. Saved choices use stable backend IDs, so renaming/reordering
devices does not select a different endpoint. A missing selected device falls back
to the current system default; the chosen ID stays saved for a later reconnection.
Cancelling Settings leaves both devices and saved preferences untouched.
If playback is unavailable and its selection is unchanged, independent local settings
can still be saved. Explicit device changes retain their normal validation.

Applying a microphone change keeps the current transmit mute choice and restarts
active local monitoring through the shared capture hub. Preparing a replacement
must succeed before the old device is interrupted. Playback replacements keep the
same application mixer, so active voice, media and world streams keep their routing
and current state. A failed replacement retains the working sink; device errors
retry the selected/default output. The device fixture tests are explicitly opt-in
because they require actual capture/playback endpoints.

Mono output folds the full application mix, including interface cues, and retains
that mode when the playback device changes.

Native user/item lists and property editors share the upstream `quiet-list` control. Stable server entity IDs retain the selected row through updates. The server catalog supplies the item types, property metadata and whiteboard interaction limits, while the server validates every action. Failed property and whiteboard text edits retain their drafts for another attempt. `C` reads overlapping region names from smallest to largest before the platform and coordinates.

Interface cues use the same tones as the browser. Moving in a native list or selector and accepted arrow adjustments blip; accepted text or option changes confirm, and rejected changes or leaving a menu use the cancel tone. Tile discovery plays one item note and one door note in sequence when both share a square; moving within the same item footprint keeps it quiet until you leave and return. Interface sounds and master volume apply to every cue.
## Native World Builder

Walls, embedded doors, and ambiances use the grid-provided property catalog and authoritative editor projections. Lists include every elevation. Property controls use the shared browser-matched arrow and Page keys. Enter edits a value or chooses an option, and Space reads its help. Rejected typed values remain available for correction. Door placement and stale concurrent edits are resolved by the server. Setting a door PIN uses inline, beep-only four-digit entry followed by confirmation.

Press Shift+W on the grid, or choose Grid > World Builder, to open the available authoring tools. Platform lists include all elevations. Add platform opens a draft at your current position; enter its coordinates and choose Create platform. Existing platforms use the same editor. Up and Down select a property, Left and Right adjust it, Enter edits text or opens choices, and Space reads the server-provided help, limits, and options. Changes remain subject to server permissions, overlap rules, and item support checks. Regions also use the shared catalog. Create a region at your current square, name it with Enter, and adjust its edges or slide it with Left and Right; Page Up and Page Down apply ten steps. Region lists cover every elevation. Travelator editors consume server-authored projections for endpoints, slide axis, direction, elevation and speed. Drafts remain private until created. Existing changes use revision checks, so concurrent edits refresh the current values and preserve rejected typed text.
Native travelator presentation follows the server's canonical `ridingTravelatorId`.
The rider and nearby listeners hear its start and moving slide loop; automatic belt
steps stay silent, while manual walking retains footsteps. Landing on an entrance
replaces that landing's ordinary step. Leaving, teleporting, muting the world layer,
and removing the belt stop its loop. Elevator cabin ambience uses item sound layer2:
centered for occupants, and positional through the timed open/close door fade outside.
Cabin loops start at a random nonzero recording offset, matching the browser.

Press V to adjust microphone gain. Type a value from 0.5 to 4, use Up or Down for 0.05 steps, or use Page Up and Page Down for 0.5 steps. You hear the adjustments through local monitoring when an input and output are available. Enter saves the gain and Escape cancels. Either returns monitoring to its previous state.


Using a piano enters the same keyboard layout as the browser. Instrument and octave
shortcuts use canonical property updates; note and session controls use the shared
server protocol. Piano help reuses the existing command document. Local and remote
notes share the item audio layer, HRTF, wall/cabin transmission and moving-carrier
positions. Recording, saved playback and demo playback run on the server. The
optional `scripts/test_ui.py --piano` scenario exercises normal keyboard entry
against a real grid and verifies notes from a second connected listener.
If every playback device is lost, one paced background null output keeps the same
mixer clock moving. It prevents old event cues or stopped streams from building up
for later replay, and is stopped/joined before a recovered device consumes the mix.
New one-shot cues are skipped while output is unavailable. Shutdown also joins this
consumer; it never competes with the physical sink.

Playback budgets prioritize currently audible sources ahead of silent preload.
Widgets use their emitted-sound effect and radio stations use their media effect.
Changing the effect or its strength keeps the recording or station playing at its current position.
Compressed loops use at most 64 outputs and 128 MiB of active encoded data; radios use
at most 8 shared URL decoders and 64 positional outputs. Out-of-range and departed
sources release their playback slots. Failed radio starts in cooldown do not reserve
a decoder choice. Relative asset caches are separated by grid connection and live
login scope, even when two grids expose the same path.

With the grid focused, Shift+K, Applications, Shift+F10 or right-click opens the shared grid command palette. Space reads help, Enter runs the selected action and Escape returns to the grid. The palette uses the same action handlers and current permissions as keyboard commands; user, item and piano context menus remain specific to their selection.
Native property rows share one key helper with item and builder controls. Numeric
Page Up adds ten steps and Page Down subtracts ten. Option pages move backward or
forward by at most ten entries (wrapping); either page key toggles a boolean.
Boundary attempts play the standard cancel cue without sending an unchanged or
partially clamped setting. Labels and numeric limits still come from the server.

Numeric entry forms share the same server metadata: Up/Down step once and Page
Up/Page Down step ten times. Left/Right retain caret navigation. Stepping moves
the caret to the end, so subsequent typing appends; cancelling keeps the canonical
value. Invalid drafts step from the original value. Microphone gain uses the same
keys while retaining its live monitor, range validation and normalized save.

For new numeric `Request::Text` forms, pass
`controls: NumericEntry::from_field(&server_field, canonical_value)`; text requests
use `None`. Custom live editors reuse `forms::numeric_keys` with their own tuning
and validation callbacks instead of adding another key handler.

Run `python scripts/test_ui.py --restart --executable <path-to-chatgrid.exe>`
separately to verify a live window across an actual server stop/restart. The
fixture preserves its temporary world/accounts, waits for a failed automatic
retry, then verifies session resume, incoming chat and server-confirmed movement.
It never stops a server outside that isolated fixture.

Shift+L lists connected users alphabetically, with their listen volume, distance or different-floor status, location, named regions/platform and held items. Shift+I lists unheld items occupying your current elevation, nearest occupied footprint first, with item type, direction and location. Enter requests travel through the server; Applications opens the selected row’s actions.
While connected, Commands, Piano commands and Changelog load from the selected grid. Offline, or if a document cannot be loaded, Help opens the copy bundled with Windows.
