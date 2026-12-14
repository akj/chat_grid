# Audio Architecture

The grid emits `world_sound` for confirmed walking, entering a travelator and boarding. Each event identifies the recording, position, gain and actor. The actor can hear a centered cue while other listeners hear the same event in space. Continuous travelator playback follows the grid's rider ID. Clients own decoding, device latency and spatial mixing.

Continuous emitters and issued item-use sounds resolve placement through the same
item bounds: the nearest point of the item's box. Generic audio does not interpret
package parameters. Packages can provide their own additional audio anchors.


## Audio Domains

- Voice: LiveKit carries microphone streams. The grid authorizes their delivery and projects transmission. The browser positions received voice and owns mute, listen volume and local microphone monitoring.

The audio engine owns the applied output and spatial modes. Browser settings
store those choices and the layer toggles. Source output gains read the current
layer snapshot as soon as it changes. Async playback updates run in order and
skip superseded work before applying the next layer.

Without Web Audio, the browser leaves the microphone closed so LiveKit never receives a raw input track.
The media session owns the outgoing microphone mute choice and device
selection. Keyboard and touch read the same choice. Capture and track
replacement apply it together with the grid's current voice grant. Muting
disables the microphone input and processed track and discards the outgoing
and loopback effect chains. Even if LiveKit re-enables its track during a reconnect,
the microphone stays disconnected. Unmuting rebuilds the chains on the same stream.
- Media: radio station streams. HTTPS streams play directly when possible. HTTP
  streams and Dropbox media use the authenticated same-origin proxy to avoid
  mixed-content and download-page restrictions.
- Item: item emitters and piano voices.
- World: fixed one-shots such as footsteps, teleports, structure contact, item use and clock speech. Ambiance, travelator and elevator loops, including an elevator's own sound, retain their own timelines and source placement. Actor-local world feedback uses a centered route.
- UI: confirmation tones, status samples and media auditions. Locate and directional discovery use the listener's environment with Delay skipped.

## Layer Toggles

Runtime toggles in normal mode:

- `1`: voice
- `2`: item
- `3`: media
- `4`: world

Persisted in local storage key `chatGridAudioLayers`.

## Layer Off Behavior

Layer off prefers unsubscribe/cleanup instead of only muting:

- Voice: remote peer audio graph is detached; resumes by reattaching stored remote streams.
- Media: `RadioStationRuntime.cleanupAll()` and no sync/update processing until re-enabled.
- Item: `ItemEmitRuntime.cleanupAll()` and no sync/update processing until re-enabled.
- World: disabling the layer releases active world sound leases, cancels pending decoding and silences remaining environmental tails. Locally delivered feedback that is configured to bypass this layer keeps its own output.

The local teleport loop follows the teleport transition even when World is off.
The travelator loop follows the World setting. Local piano keys and property
auditions remain audible with Item off. Remote piano playback follows Item.

## Item Sound Model

- `useSound`: one-shot played on successful `item_use` (`item_use_sound` packet).
- `emitSound`: continuous looping spatial source attached to an item runtime.

Current defaults:

- `radio_station`: `useSound=none`, `emitSound=none`
- `clock`: `useSound=none`, `emitSound=sounds/clock.ogg`

`emitSound` uses a base gain multiplier of `0.3` before spatial attenuation.

## Spatialization

- Distance attenuation uses hearing radius from game state.
- Stereo panning follows horizontal offset.
- Mono output mode collapses pan to center.
- Voice and item sounds use straight-line distance in X, Y, and Z. Five squares overhead has the same distance gain as five squares horizontally. Platforms and gaps do not block sound. Directional emitters use the horizontal compass bearing for their cone.
- LiveKit subscribes to nearby voices across elevations. Closed elevator doors transmit 25 percent of sound with an 800 Hz low-pass cutoff. Opening and closing doors fade transmission. Passengers in the same cabin can hear each other while traveling.
- The grid sends `worldConfig.hearingRadius` at login, from `world.hearing_radius` in its config. The grid applies it to voice eligibility. The browser uses it for spatial fades and standard world sounds. Item-specific ranges still come from the item. Interpolation, final gain, HRTF and device selection run locally.
- Ambiance regions play at their authored elevation. At each wall edge the grid compares the ray's interpolated elevation with the wall's inclusive vertical range. Sound can pass above or below the wall, and a ray between floors can hit it.
- The web app's elevator audio loops `/sounds/elevator_inside.ogg` from a randomized offset. A passenger hears it in every car state; anyone else in range hears it from the car's current height through the cabin's door transmission, including a car passing by.
- An elevator's optional `emitSound` plays from the car through the shared item emitter, with the grid's `elevator:<id>:emit` plan. It sits in the cabin zone, so riders hear it directly and others hear it through the door.
- Door opening and closing play their spatial clips for landing listeners and riders, unmuffled on both sides. Entry/exit remains blocked for each clip's duration. `/sounds/elevator_up.ogg` or `/sounds/elevator_down.ogg` starts alongside the opening clip so the direction beep adds no delay.
- The direction chime plays directly in the cabin for passengers and in the landing zone for other listeners. The door clips use the landing zone and reach passengers as the door opens.
- The grid traces paths for all world sounds, including microphone audio. It traces rays between world positions, including fractional positions on inclines, through canonical wall edges and multiplies crossed walls' `soundTransmission` values. The browser applies the result alongside its distance presentation.
- Solid walls use transmission `0`; curtains default to `0.5`. Multiple crossed walls multiply (for example, two curtains produce `0.25`).
- Wall gain applies to LiveKit voice, radios, item emitters, elevator landing audio, footsteps, teleports, clocks, piano notes, and positional item-use sounds. Active continuous and one-shot mixes update as the listener or wall layout changes.
- `WorldAudioRouter` owns each sampled world event's acoustic lease across decoding and playback, including all the words of a clock sequence. `AudioEngine` uses that plan for transmission and applies the device's distance and pan.
- The grid admits one-shots by range. A landing sample can begin at zero transmission and fade in as the door opens.
- One-shot packets carry the authoritative source acoustic-zone id. This keeps all floor sounds outside a closed or moving elevator cabin and fades them consistently with the door transition.
- A voice path with zero transmission is excluded. Partial barriers keep the subscription active. The grid supplies wall gain, cutoff and cabin transition timing. The browser interpolates those values and applies distance gain, panning, filtering and HRTF.
- A ray grazing the end of an isolated wall applies half the barrier strength. Crossing a continuous wall at a corner applies its full strength once. Two walls closing the same corner apply both transmissions. An open door clears its edge only at its own elevation.
- Wall impacts and passable-structure crossings emit their configured `contactSound`. The mover receives immediate local feedback; other users receive a server-validated positional world sound that follows normal distance, floor, layer, and wall-occlusion rules.

## Voice connectivity and forwarding

The server's `AcousticEvaluator` plans voice and world audio from listener and source positions and acoustic zones. The evaluator uses the world structure index, door openings and cabin state. The grid's projections add hearing range and session eligibility. Shared wall and cabin regressions exercise that same evaluator.

The grid sends each session its eligible sources and the listeners allowed to receive its microphone. The receiving browser disables automatic subscription. The publishing browser starts with an empty track allowlist and installs the grid's allowed listener identities in LiveKit. LiveKit enforces that list when forwarding media, including when a receiver requests a disallowed track. Changes take effect when publisher signaling reaches LiveKit. A modified publisher can change its own allowlist. Room-level subscribe grants and the RoomService operation to change current subscriptions do not supply a durable per-publisher access policy. [LiveKit subscription permission implementation](https://github.com/livekit/livekit/blob/v1.13.11/pkg/rtc/uptrackmanager.go) and [RoomService API](https://docs.livekit.io/reference/other/roomservice-api/#updatesubscriptions)

To verify forwarding independently of the web app, start a loopback LiveKit development server on port 7880 and run `uv run --python 3.13 --script deploy/tests/voice_forwarding_smoke.py`. The two participants use a temporary room and synthetic audio. The receiver keeps requesting the track through denial, grant, revocation and regrant. `client/e2e/voice.spec.ts` checks the same forwarding through the grid and the web app: the grid issues the tokens and decides eligibility from range, walls, role permissions and sessions, and the browser installs the allowlist. Client CI runs both against LiveKit 1.13.11.

## Stale Stream Mitigation

Radio stream startup appends a cache-busting query token on runtime creation to avoid stale buffered playback after reconnect/layer re-enable.
The media element sets anonymous CORS mode before assigning its stream URL so direct HTTPS playback initializes consistently across browsers.
If a browser leaves a stream-start request pending, the runtime resets that attempt after 15 seconds and resumes its bounded retry schedule.
Re-entering the audible range clears a retained source's retry cooldown and starts a fresh attempt.

## Shared source rendering and playback ownership

`sourceRenderer.ts` owns the common gain, transmission filter and panner graph.
`renderSource` applies the grid's transmission plan and smooths the gain after each
source's distance and shape policy. `sourceEffects.ts` shares effect-chain
replacement and teardown. The environment graph applies source processing before
transmission and a different listener environment before output preferences. It
shares compatible effects resources and crossfades boundary and profile changes.
Voice, emitters, radio, ambiance, buffer playback, instruments, elevator loops
and positional oscillators use this infrastructure. Interface cues retain a
lightweight nonspatial route to the same output device.

`mediaAdapter.ts` owns element creation, CORS-before-URL setup, play/pause, seek,
rate/pitch controls and idempotent disposal. Emitters, radio and ambiance retain
intentional scheduling/retry policies through this shared adapter. Equal-asset
ordinary emitters keep independent playheads; radios and ambiance retain their
existing compatible pools. URL equality alone does not imply compatible timing.
`DecodedAssets` shares pending and completed decode work. `bufferPlayback.ts`
owns buffer startup, abort, completion and graph release for UI samples, world
cues and loops. Natural buffer completion disconnects only the input. The route
stays owned until its source and listener effects drain on the audio clock:
serial delays add, reverb uses its impulse duration, and feedback effects use
a conservative -80 dB decay bound. Distance delays retain the longest setting
seen by that playback. Sequence members advance when the input ends, so their
tails overlap without adding gaps between words. Cancellation, owner deletion,
World-layer disabling and disconnect release playback and tails immediately.
Cancelable buffers have independent temporal listener effects, preventing a
stopped sound's delayed output from surviving through another source's bus.
Compatible continuous sources and effects without tails retain shared buses.
Incoming voice owns its muted stream element, preference gain
and renderer together. Local effect auditions use the shared media adapter and
the UI output. Instrument envelopes and polyphony remain in the synthesizer.

`SourceRegistry` separates spatial, owner, asset and timeline identities per
AudioContext; listener positions are independent of connection records.
`ownSourceRenderer` binds runtime/adapter cleanup to graph ownership: deleting an
owner stops playback, callbacks and synth tail timers, not just its graph.
During construction, the audio resource scope owns each acquired adapter,
node, lease and shared input edge. Construction failure releases them in
reverse order and keeps the initiating error even if cleanup fails. Successful
construction transfers release to the playback owner. Media and synth
regressions exercise partial startup with existing sibling routes.
Releasing one radio output retains its compatible timeline until its final user
releases it. Rate-limited diagnostics distinguish missing resources and temporary
playback failures. Regression tests cover overlapping completion, independent
versus shared timelines, adapter/graph release, synth timers and CORS setup.

For real Web Audio regression checks, start the client development server and
open `/tests/audio-tails.html`. **Run audio checks** renders short samples through
source/listener delay, echo and reverb, checks cancellation and resource cleanup,
stereo position and overlapping playback, and renders a bundled footstep through a 500 ms delay.
Use `npm run listen -- delayed-footstep` in `client/` to hear that rendering and
record a verdict in the [Listening Lab](listening-lab.md). `npm run test:browser` runs the
same cases in headless Chromium on every pull request. Unit tests separately cover
suspended audio clocks, changing distance delays and gapless sequences.
