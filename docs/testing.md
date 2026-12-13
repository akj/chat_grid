# Testing

How to run the suites, what they cover, and the results of the December 2026 test audit (#300). The working rules for writing tests are in [AGENTS.md](../AGENTS.md#testing).

## Running tests

These commands work in PowerShell and bash.

| Suite | Command | Runs in CI |
| --- | --- | --- |
| Client unit | `cd client && npm test` | Client CI |
| One client file | `cd client && npx vitest run src/input/gridSettingsController.test.ts` | |
| Server | `cd server && uv run --extra dev pytest` | Server CI |
| One server file | `cd server && uv run --extra dev pytest tests/test_grid_settings.py` | |
| Browser and voice | `cd client && npm run test:browser` (setup in `client/README.md`) | Client CI |
| [Listening Lab](listening-lab.md) | `cd client && npm run listen` | Browser workflow only |
| Compose install | `uv run --directory server --no-dev python ../deploy/tests/test_compose.py` | Docker CI |

The full server suite takes about four minutes and keeps a CPU core busy. For day-to-day work, run the files you touched and let CI run the rest.

On Windows, three `test_state_files.py` symlink tests fail unless Developer Mode is on, because creating a symlink needs that privilege. They pass on Linux CI.

## Audit, December 2026

### Baseline

| | Before | After |
| --- | --- | --- |
| Client unit tests | 2286 in 117 files, about 9 s | 1779 in 117 files, about 9 s |
| `wireContracts.test.ts` cases | 1078 | 573 |
| Server tests | 1394, 4 min 26 s locally, 4 min 0 s in CI | 1396 |
| Response fixtures | 531 (845 KB) | unchanged |
| Request fixtures | 306 (63 KB) | unchanged |
| Session fixtures | 15 (199 KB) | unchanged |

Client time is mostly environment setup and imports; the tests themselves take under a second. The slowest server tests are the runtime package examples at 2 to 3 s each, because they start real package runtimes. That is the point of those tests, so they stay.

### What changed

- **Response envelope checks.** Every one of the 531 response cases also ran "an unregistered `type` is rejected". The browser's incoming union picks a schema by `type` alone, so the packet body never mattered; one case now covers it. The same loop checked a numeric `requestId` on all 149 correlated cases, though variants of one model share one schema. That is now one case per model (40 models), named after the model, so a loosened `requestId` still fails as, for example, `rejects a non-string requestId on GridSettingsResultPacket`. All 531 decode cases stay: each is a distinct model, variant, boundary or enum value.
- **Admin account deletion.** The server test replaced the account service with stubs and checked the stub was called. It now deletes a real account through the packet handler and checks the account is gone.
- **Grid settings stale replies.** Accepting a reply to an older request broke no unit test. A new test sends a reply to a superseded request and checks it is ignored.
- **Server session lifecycle.** Each server component already tests its own disconnect cleanup. Nothing checked them together, and the browser suite only sees client playback. `test_session_lifecycle.py` logs a real session in three times. Each time it takes a step, spins a wheel (a scheduled result), opens a piano and holds a note, and claims a transient sound playback lease, then disconnects. Each step is confirmed before cleanup is checked: an observer sees the new position and the held note, the wheel result is scheduled, and the lease is active. A refused request fails the test instead of passing it vacuously. Afterwards no server structure may still name that connection: tasks, proximity watches and actors, world event subscriptions, transient sound sessions, voice and acoustic listeners, door snapshots. A failure lists each leftover by path. A second test shuts the server down while such a session is busy and checks that no task is left running. LiveKit grant retirement is left out on purpose, because it is kept until the old token expires; `test_media_authorization.py` covers it.

### Kept on purpose

- The 306 request cases and 15 recorded sessions each check a distinct request schema or a real server flow.
- `test_auth_login_uses_hash_offload` checks which function ran, but that is the contract: password hashing must stay off the event loop.
- The large `test_server_message_handling.py` covers many unrelated handlers. They are not duplicates, so splitting the file would only move code around.
- **Per-screen editor checks.** AGENTS.md used to ask every screen to repeat the same navigation, help and accepted-value checks. It now asks for the shared mechanics to be tested once in the shared modules, plus one representative path per screen. Under that rule, three platform builder tests (travel time, teleportable, environment priority) only repeated the startX flow and were removed. Each screen's own wiring and domain rules stay covered: the region builder keeps its priority test because it is that screen's only check that an arrow stays silent until the grid confirms.
- The audio lifecycle tests each cover a different owner or entry point (registry owner release, `stopAll`, layer and session cleanup, item removal, decode failure), so none were merged.
- Only four client tests replace a module: the LiveKit client (an external service), the piano synth inside the piano item runtime (Web Audio), the spatial mixer inside the synth tests, and the interaction behavior in the registry ordering test. Each stands in for something expensive or beside the point of that test.

### Fault checks

Each fault was put in by hand, the suite was run, and the code was restored. None of these changes shipped.

| Fault | Caught by |
| --- | --- |
| Grid settings skips the permission check | 2 tests in `test_grid_settings.py` |
| Hearing range uses `<` instead of `<=` | 7 tests in `test_proximity.py`, `test_acoustics.py`, `test_world_events.py` and `test_runtime_example.py` |
| Grid settings accepts a superseded reply | Nothing before the audit; the new test now |
| Owner release skips a source's cleanup | 14 client tests, mostly `environmentGraph.test.ts` |
| A response schema accepts a numeric `requestId` | The per-model `requestId` case |
| Disconnect skips the item runtime release | `test_session_lifecycle.py`, naming the leftover piano session |
| Disconnect skips the runtime event release | `test_session_lifecycle.py`, naming the proximity actor and positions |
| Wheel shutdown leaves its scheduled result running | The busy-session shutdown test |
| Disconnect skips the transient sound release | Nothing leaks: the `user_left` broadcast also clears it, so this call is a backup |

The server lifecycle faults were checked against `test_session_lifecycle.py` alone, not the full suite.

The browser and voice suites have their own fault checks, described in their pull requests (#304, #306). The voice test counts every frame LiveKit delivers separately from audible ones, so a denial must stop delivery entirely, not just send silence. During the wall and out-of-range denials it also checks that the browser is still sending, so forwarding stops because of the grid and not because the publisher went quiet.

The lifecycle test's own setup was checked the same way: sending the unsupported `move_intent`, leaving out the piano `sessionId`, or releasing the lease instead of claiming it each fails the setup with a clear message.

### Property-based testing

`test_spatial_volumes.py` already compares the spatial index with a brute-force search over seeded random volumes, which is the main benefit Hypothesis would add. Geometry, serialization and permission code is covered by fixed cases chosen at the boundaries, and fault checks found no gaps there. Hypothesis and fast-check are not added for now. Revisit if a bug turns up that a fixed case missed.
