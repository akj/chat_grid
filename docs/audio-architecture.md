# Audio Architecture

The grid emits `world_sound` for confirmed walking, entering a travelator and boarding. Each event identifies the recording, position, gain and actor. The actor can hear a centered cue while other listeners hear the same event in space. Continuous travelator playback follows the grid's rider ID. Clients own decoding, device latency and spatial mixing.


## Audio Domains

- Voice: remote LiveKit audio tracks. Chat Grid supplies player positions and applies the positional mix.
- Media: radio station streams. HTTPS streams play directly when possible. HTTP
  streams and Dropbox media use the authenticated same-origin proxy to avoid
  mixed-content and download-page restrictions.
- Item: looping item emit sounds (`emitSound`).
- World: one-shot spatial world events from others (footsteps, teleports, structure contact, item use, and clock speech).
- UI: interface tones and status cues (not layer-controlled).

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
- World: world one-shots are not played while disabled.

## Item Sound Model

- `useSound`: one-shot played on successful `item_use` (`item_use_sound` packet).
- `emitSound`: continuous looping spatial source attached to an item runtime.

Current defaults:

- `radio_station`: `useSound=none`, `emitSound=none`
- `dice`: `useSound=sounds/roll.ogg`, `emitSound=none`
- `wheel`: `useSound=sounds/spin.ogg`, `emitSound=none`
- `clock`: `useSound=none`, `emitSound=sounds/clock.ogg`

`emitSound` uses a base gain multiplier of `0.3` before spatial attenuation.

## Spatialization

- Distance attenuation uses hearing radius from game state.
- Stereo panning follows horizontal offset.
- Mono output mode collapses pan to center.
- Voice and item sounds use straight-line distance in X, Y, and Z. Five squares overhead has the same distance gain as five squares horizontally. Platforms and gaps do not block sound. Directional emitters use the horizontal compass bearing for their cone.
- LiveKit subscribes to nearby voices across elevations. Closed elevator doors isolate cabin occupants from outside voices and items. Opening and closing doors fade transmission. Passengers in the same cabin can hear each other while traveling.
- The grid sends `worldConfig.hearingRadius` at login, from `world.hearing_radius` in its config. The browser client applies it to voice subscriptions and standard world sounds. Item-specific ranges still come from the item. Interpolation, final gain, HRTF and device selection run locally.
- Ambiance regions play at their authored elevation. Walls affect sound paths between points on their own elevation.
- The dedicated client elevator runtime loops `/sounds/elevator_inside.ogg` from a randomized offset. A passenger hears it in every car state; a nearby landing listener hears it through the opening/closing door transmission while the car is at that floor.
- An elevator's optional `emitSound` belongs to the multi-floor shaft and emits at its configured stops. A rider hears it through the door at the current landing.
- Door opening and closing play their spatial clips for landing listeners and riders. Entry/exit remains blocked for each clip's duration. `/sounds/elevator_up.ogg` or `/sounds/elevator_down.ogg` starts alongside the opening clip so the direction beep adds no delay.
- The direction chime plays directly in the cabin for passengers and in the landing zone for other listeners. The door clips use the landing zone and reach passengers as the door opens.
- On the same floor, the client traces a center-to-center ray through canonical wall edges and multiplies every crossed wall's `soundTransmission` into the existing distance gain.
- Solid walls use transmission `0`; curtains default to `0.5`. Multiple crossed walls multiply (for example, two curtains produce `0.25`).
- Wall gain applies to LiveKit voice, radios, item emitters, elevator landing audio, footsteps, teleports, clocks, piano notes, and positional item-use sounds. Active continuous and one-shot mixes update as the listener or wall layout changes.
- `WorldAudioRouter` is the single entry point for sampled world one-shots. It applies the world-layer toggle, acoustic-zone transmission, wall gain/filtering, range, distance, and pan for footsteps, teleports, structure contact, item-use sounds, and clock sequences.
- One-shot admission uses acoustic connectivity at the start of playback. A landing sample can begin at zero transmission and fade in as the door opens.
- One-shot packets carry the authoritative source acoustic-zone id. This keeps all floor sounds outside a closed or moving elevator cabin and fades them consistently with the door transition.
- Wall occlusion never drives LiveKit subscription changes. Voice range and cabin connectivity control subscriptions; walls are a fast local gain adjustment.
- A ray passing exactly through a grid corner follows diagonal movement semantics: one occupied component edge leaves an open route, while two occupied edges apply both transmissions.
- Wall impacts and passable-structure crossings emit their configured `contactSound`. The mover receives immediate local feedback; other users receive a server-validated positional world sound that follows normal distance, floor, layer, and wall-occlusion rules.

## Stale Stream Mitigation

Radio stream startup appends a cache-busting query token on runtime creation to avoid stale buffered playback after reconnect/layer re-enable.
The media element sets anonymous CORS mode before assigning its stream URL so direct HTTPS playback initializes consistently across browsers.
If a browser leaves a stream-start request pending, the runtime resets that attempt after 15 seconds and resumes its bounded retry schedule.
Re-entering the audible range clears a retained source's retry cooldown and starts a fresh attempt.
