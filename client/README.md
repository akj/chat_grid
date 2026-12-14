# chgrid client

## Run

```bash
cd client
npm install
npm run dev
```

Open `http://localhost:5173`.

## Listening Lab

Run `npm run listen` to try audio changes alone and log listening results. The [Listening Lab guide](../docs/listening-lab.md) covers replays, temporary grids and one-off tests.

## Browser tests

`npm run test:browser` starts a disposable grid and a Vite server on ports 8865 and 5273, then drives headless Chromium through the real client. Each run begins with an empty world, a 6-square hearing range and two admin accounts, `tester` and `helper`. The browser's microphone is a synthetic 440 Hz tone. Install the grid's dependencies and Chromium once:

```bash
# Linux
cd server && uv sync --no-dev && cd ../client
npx playwright install --with-deps chromium
npm run test:browser
```

```powershell
# Windows
cd server; uv sync --no-dev; cd ..\client
npx playwright install chromium
npm run test:browser
```

The voice tests run only when `LIVEKIT_URL` is set. Start a LiveKit 1.13.11 development server on loopback first, then export the development credentials:

```bash
# Linux
docker run -d --name livekit --network host livekit/livekit-server:v1.13.11 --dev --bind 127.0.0.1 --node-ip 127.0.0.1
LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=secret npm run test:browser
```

```powershell
# Windows, with livekit-server.exe from the LiveKit v1.13.11 release
livekit-server.exe --dev --bind 127.0.0.1 --node-ip 127.0.0.1
$env:LIVEKIT_URL='ws://127.0.0.1:7880'; $env:LIVEKIT_API_KEY='devkey'; $env:LIVEKIT_API_SECRET='secret'
npm run test:browser
```

Set `CHGRID_E2E_PORT` if 8865 is taken. A failed run leaves a trace under `test-results/`; open it with `npx playwright show-trace <path>`.

What the suite checks:

- `listening.spec.ts` exercises the review form, shared run history and sign-in to a temporary grid with a clock.
- `audio-tails.spec.ts` runs every case on `/tests/audio-tails.html` in an `OfflineAudioContext`: delay, echo and reverb tails, cancellation, layer and disconnect cleanup, stereo position and overlapping playback. A failure names the case and prints its measured levels.
- `session.spec.ts` covers settings focus, one chat message for a held Enter, category review for public/private/system and item messages, disconnect and reconnect, and touch controls that share commands and layer preferences with the keyboard.
- `speech.spec.ts` changes announcement output and voice settings, reloads the page, and checks incoming chat and message review against a fake browser synthesizer and the screen reader live regions.
- `editor.spec.ts` opens the start-square editor, lets a second admin change settings, and checks the stale save is refused, the retry is announced once, and a demotion closes the menu.
- `world.spec.ts` covers movement, item discovery, an emitting item through layer toggles and deletion, position after reconnect, and repeated movement, overlapping sounds and reconnects ending with no audio still playing.

- `voice.spec.ts` publishes from a registered player's browser and listens with `voice_receiver.py`, a grid player that joins LiveKit with the token the grid issued and keeps requesting every track, as a modified client could. Audible frames show what LiveKit actually forwards. It covers initial denial, grant, a partial wall that keeps forwarding while the browser lowers gain and cutoff, a blocking wall, walking out of and back into range, withdrawing and restoring the role's voice permission, a second login replacing the session, and disconnect. A second test connects two browsers and checks that switching Items, Media or World keeps the original voice playing while switching Voice off and on detaches and restores it. CI also runs `deploy/tests/voice_forwarding_smoke.py` against the same LiveKit for the SFU-level checks.

Announcements are read from Carter's `#chgrid-speech-polite` and `#chgrid-speech-assertive` live regions. The windowed `#chatLog` list moves between the compact display and the History dialog. Current feedback comes from `#status`. Network traffic comes from the page's WebSocket. Playing audio is counted by wrapping `createBufferSource` and `HTMLMediaElement.play` from the test, so the app carries no test hooks. The suite does not cover other browsers, a listening check, network impairment or load, and it does not track server-side tasks or leases. Publisher allowlists only bind a publisher that runs the real client; as documented in `docs/audio-architecture.md`, a modified publisher can widen its own list, and these tests do not change that.
