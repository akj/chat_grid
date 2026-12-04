# Repository Guidelines

## Project Structure & Module Organization
- `client/`: Vite + TypeScript web app.
  - `src/main.ts`: connect flow, key commands, status/audio cues.
  - `src/audio`, `src/network`, `src/state`, `src/render`, `src/webrtc`, `src/input`: feature modules.
  - `public/version.js`: single source of truth for web version.
  - `public/sounds/`: all client sound assets.
- `server/`: Python signaling service.
  - `app/server.py`: websocket lifecycle + packet routing.
  - `app/delivery.py`: packet delivery to clients (send, broadcast) over a transport adapter; tests use the recording transport via the `world` fixture.
  - `app/client.py`: client connection model.
  - `app/item_service.py`: item persistence + hydration.
  - `app/item_catalog.py`: global item-type properties.
  - `app/models.py`: packet/data schemas.
- `deploy/`: Apache snippet + systemd unit examples.

## Build, Test, and Development Commands
- Client dev: `cd client && npm install && npm run dev -- --host 0.0.0.0 --port 5173`
- Client build: `cd client && npm run build`
- Server run: `cd server && cp config.example.toml config.toml && uv run python main.py --config config.toml`
- Server tests: `cd server && uv run --extra dev pytest`

## Coding Style & Naming Conventions
- TypeScript: strict typing, `camelCase`, small focused modules.
- Python: PEP 8, 4 spaces, `snake_case`, typed Pydantic models.
- The web app is the supported player interface. The grid owns world state and resolves player intents against current state. Recheck eligibility when applying an intent, including when an editor or menu was opened against older state.
- Keep physical input, focus, unsaved text, device preferences, decoding and time-sensitive audio interpolation on the device.
- For a gameplay feature, name the server projection that offers the action and the handler that applies it. The web app consumes the grid's ordered targets, fields, constraints, labels, help and denial feedback. Keep raw role permissions inside the server and its administrative editor. Send effective capabilities to sessions.
- Route shortcuts, touch buttons and command palettes through the current `commandAccess` grant. An absent offer disables the control. For relative world edits, send the adjustment intent and present the accepted value.
- Keep one-time choices in their interaction. Normal text commands request a prompt from the grid, then submit through the existing intent handler. Display device toggles from the same preferences used by keyboard shortcuts.
- Test a changed permission, choice or field constraint through the browser's normal controls using the corresponding server case. Submit from a screen opened before the change and check the server's response. When replacing an intent, retire its old write path and test that the old packet leaves world state intact.
- Backward compatibility: not required during current development phase; prefer simpler clean-cut changes over compatibility shims/migrations unless the user asks otherwise.
- Python docstrings: for `server/app` changes, include module docstring, class docstring, and docstrings for public functions/methods where behavior/contracts matter.
- Shared logic first: when behavior is reused across modes/features, implement it in shared helpers/modules rather than duplicating branch-specific logic.
- For new settings, follow [the controls reference](docs/controls.md#property-editors) and reuse `listController.ts` and `propertyControls.ts` in `client/src/input/`. Verify what the new screen announces through navigation, adjustment, any server confirmation, and Space help.
- Check keyboard focus on entry and return, held-key timing, Space help, and that adjustments announce the value once, including when the server confirms it. Reserve audible speech and playback checks for an explicitly requested listening session.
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
- Bump `client/public/version.js` on every user-visible client change using shared release version + client revision metadata (`CHGRID_RELEASE_VERSION` and `CHGRID_CLIENT_REVISION`, for example `0.1.1` + `R350`).
- Keep the server-only revision in `server/app/version.py` (for example `S350`); server revisions do not require a client version bump unless browser code/assets changed.
- Commit each completed logical change; include the version bump in that same commit when client behavior changes.
- Docs-only changes do not require a version bump unless explicitly requested.
- Do not duplicate version constants elsewhere in client code.
- `server/config.toml` is deployment-local and must not be committed.
- Production should use TLS (`network.allow_insecure_ws = false`).

## Audio Asset Rules
- Keep all runtime sounds in `client/public/sounds/`.
- Reference sounds as absolute web paths (example: `/sounds/roll.ogg`).

## Changelog Policy
- Footer changelog content is sourced from `client/public/changelog.json`.
- Do not add or edit changelog lines unless the user explicitly instructs to do so.
- Within each date section, keep newest items at the top (reverse chronological order for that day).
