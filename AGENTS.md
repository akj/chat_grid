# Repository Guidelines

## Project Structure & Module Organization
- `client/`: Vite + TypeScript web app.
  - `src/main.ts`: connect flow, key commands, status/audio cues.
  - `src/audio`, `src/network`, `src/state`, `src/render`, `src/webrtc`, `src/input`: feature modules.
  - `public/version.js`: shared release version for the grid and web app.
  - `public/sounds/`: all client sound assets.
- `server/`: Python signaling service.
  - `app/server.py`: websocket lifecycle + packet routing.
  - `app/session_admission.py`: login, session replacement and world entry.
  - `app/movement_runtime.py`: walking, climbing and travelator steps.
  - `app/domains/`: packet handlers for chat, grid settings, administration and building.
  - `app/delivery.py`: packet delivery to clients (send, broadcast) over a transport adapter; tests use the recording transport via the `world` fixture.
  - `app/client.py`: client connection model.
  - `app/item_service.py`: item persistence + hydration.
  - `app/item_catalog.py`: global item-type properties.
  - `app/models.py`: packet/data schemas.
- `deploy/`: Apache snippet + systemd unit examples.

## Build, Test, and Development Commands
- Client dev: `cd client && npm install && npm run dev -- --host 0.0.0.0 --port 5173`
- Client build: `cd client && npm run build`
- Client browser tests: `cd client && npm run test:browser` (needs `uv sync` in `server/` and `npx playwright install chromium`; see `client/README.md`)
- Server run: `cd server && cp config.example.toml config.toml && uv run python main.py --config config.toml`
- Server tests: `cd server && uv run --extra dev pytest`
- Client tests: `cd client && npm test`. One file: `npx vitest run src/input/gridSettingsController.test.ts`. One server file: `uv run --extra dev pytest tests/test_grid_settings.py`. The same commands work in PowerShell and bash.
- Listening Lab (dev-only): `cd client && npm run listen` (or `npm run listen -- footsteps` for a focused scenario; also `delayed-footstep` and `clock`). See [docs/listening-lab.md](docs/listening-lab.md).

## Testing
Commands, coverage and the latest audit are in [docs/testing.md](docs/testing.md).
- For new behavior or a bug you can reproduce, write the test first and watch it fail for the reason you expect. Then make it pass and tidy up.
- Not every change needs a new test. Extend an existing scenario when one already covers the area. A pure refactor should normally pass the existing behavior tests unchanged.
- Assert what a player, another client or the stored world would notice: announcements, state changes, refusals, saved data and packets on the wire. Don't assert which internal function was called unless that call is the contract, such as a LiveKit permission or a delivery to a client.
- Use the cheapest layer that would catch the failure. Keep a deliberate check at each boundary, like the generated wire fixtures and the browser suite, but don't repeat the same full assertions at every layer.
- Keep regression tests for real bugs and important edge cases. Remove a test only because it is redundant or tests behavior that no longer exists, never to hit a number. Never weaken an assertion to get CI green.
- Prefer real cooperating components when they are cheap. Fake the network, clocks, timers, audio devices and other nondeterministic edges.
- Before relying on a new test, break the code it guards on purpose and confirm the test fails with a useful message.
- Human listening (dev-only): reserve audible checks for explicitly requested listening sessions, and do not block CI or ordinary work on human listening. When cooperating through the Chat Grid Listening Lab ([docs/listening-lab.md](docs/listening-lab.md)), share the printed local URL with what to listen for, then read the recorded result and notes for the current run from its printed results location.
- Each Listening Lab launch gets a fresh run ID even within one worktree, while linked Git worktrees share a private log outside their working directories. You can supply a one-off listening test when useful and promote reusable tests into tracked scenarios; keep automated evidence distinct from human listening results.

## Coding Style & Naming Conventions
- TypeScript: strict typing, `camelCase`, small focused modules.
- Python: PEP 8, 4 spaces, `snake_case`, typed Pydantic models.
- The web app is the supported player interface. The grid owns world state and resolves player intents against current state. Recheck eligibility when applying an intent, including when an editor or menu was opened against older state. Offers and request handlers use the same eligibility and validation code, and tests send the direct request as well as using the normal controls.
- Prefer a server-only change when the web app's existing projections, field metadata and interaction views can present the feature. Change the web app when presentation, input, playback or protocol handling needs it.
- Keep physical input, focus, unsaved text, device preferences, decoding and time-sensitive audio interpolation on the device.
- For a gameplay feature, name the server projection that offers the action and the handler that applies it. The web app consumes the grid's ordered targets, fields, constraints, labels, help and denial feedback. Keep raw role permissions inside the server and its administrative editor. Send effective capabilities to sessions.
- Route shortcuts, touch buttons and command palettes through the current `commandAccess` grant. An absent offer disables the control. For relative world edits, send the adjustment intent and present the accepted value.
- Keep one-time choices in their interaction. Normal text commands request a prompt from the grid, then submit through the existing intent handler. Display device toggles from the same preferences used by keyboard shortcuts.
- Test a changed permission, choice or field constraint through the browser's normal controls using the corresponding server case. Submit from a screen opened before the change and check the server's response. When replacing an intent, retire its old write path and test that the old packet leaves world state intact.
- Backward compatibility: not required during current development phase; prefer simpler clean-cut changes over compatibility shims/migrations unless the user asks otherwise.
- Python docstrings: for `server/app` changes, include module docstring, class docstring, and docstrings for public functions/methods where behavior/contracts matter.
- Shared logic first: when behavior is reused across modes/features, implement it in shared helpers/modules rather than duplicating branch-specific logic. Look for an existing helper, editor, packet or runtime service before adding one. When two implementations overlap, consolidate them and retire the superseded path.
- For item behavior, prefer composable rule kinds and configurable presets over a feature-specific implementation.
- In frequently run paths, watch network traffic, repeated world scans, audio resource lifetimes and owned runtime tasks. Measure a performance concern before adding complexity for it.
- Keep changes focused: preserve intended behavior, and avoid speculative abstractions and unrelated refactoring.
- World Builder should allow valid work in progress. Surface fixable dependencies such as a missing landing in **World issues** and check them again when a player uses the object. Keep malformed geometry, conflicting entrances and permission failures as validation errors.
- For new settings, follow [the controls reference](docs/controls.md#property-editors) and reuse `listController.ts` and `propertyControls.ts` in `client/src/input/`. Check what the new screen supplies: its labels, values, help text and server confirmation path.
- Use the shared range controls in every property editor. On focus, read the label and current value. After an adjustment, announce only the accepted value once. Option help should explain what choosing the option does.
- Waiting speech: start `createPendingAnnouncement` (`client/src/input/pendingAnnouncement.ts`) when a request begins, bound to its current request and screen. It speaks one concise progress message only if the request is still pending after 500 ms; cancel it on result, failure, cancellation, replacement, screen close and session teardown. Fast requests announce only their result. Keep errors, refusals, prompts and user-initiated action feedback immediate. Long tasks such as uploads report progress through its `progress()` throttle. Connection status is separate.
- Use the shared adjustment feedback for the blip and accepted value. A field tooltip explains what changes when the field is adjusted. Keep key instructions in global help and let the shared property metadata supply ranges and step sizes.
- Test shared interaction mechanics once, in the shared module's tests (`propertyControls`, `fieldEditorSession`, `builderFieldSession`, `menuSession`): Space help, range clamping, held-key queuing, and announcing an accepted value once. For each screen, test one representative path through its own wiring (focus on entry and return, one adjustment through its server confirmation) plus its domain rules. Don't repeat the same flow for every field. Reserve audible speech and playback checks for an explicitly requested listening session.
- Keep `main.ts` as orchestration glue. Move reusable feature logic to focused modules; ask before large/structural refactors.
- For protocol changes, check the server models, browser decoder in `client/src/network/protocol.ts`, and browser handlers. Link the server case and the client tests that consume it in the change description. See the [worked example](docs/runtime-flow.md#testing-a-grid-rule-from-the-browser).

## Documentation Maintenance
- Keep behavior docs in sync in the same change when features change.
- Controls/keybindings changes: update `docs/controls.md`.
- Item behavior/defaults/validation changes: update `docs/item-types.md` and `docs/item-schema.md`.
- Runtime/protocol behavior changes: update `docs/runtime-flow.md` and/or `docs/protocol-notes.md`.

## Planning Files
- `plans/` is ignored local planning scratch. It may be read and updated locally, but do not force-add, track, or commit files from it unless the user explicitly asks.

## Versioning & Configuration
- `client/public/version.js` holds three semantic versions such as `0.3.12`. Bump `CHGRID_VERSION`, the grid's release, for every app release. Also set `CHGRID_CLIENT_VERSION` to that release when the web app changes. In the same release, raise `CHGRID_MIN_CLIENT_VERSION` to the oldest compatible web app build when older builds would reject the protocol or silently omit a required control, menu action, or behavior. Browsers below the minimum reload.
- Commit each completed logical change with its release bump when app behavior changes.
- Docs-only changes do not require a version bump unless explicitly requested.
- `server/config.toml` is deployment-local and must not be committed.
- Production should use TLS (`network.allow_insecure_ws = false`).

## Audio Asset Rules
- Keep all runtime sounds in `client/public/sounds/`.
- Reference sounds as absolute web paths (example: `/sounds/roll.ogg`).

## Changelog Policy
- Footer changelog content is sourced from `client/public/changelog.json`.
- Do not add or edit changelog lines unless the user explicitly instructs to do so.
- Within each date section, keep newest items at the top (reverse chronological order for that day).
