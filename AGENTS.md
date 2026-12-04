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
- `desktop/`: native Windows client using Rust, wxDragon, quiet-list and Prism. Build and test it from this directory with the pinned Rust toolchain. See the [Windows client guide](desktop/README.md).

## Build, Test, and Development Commands
- Client dev: `cd client && npm install && npm run dev -- --host 0.0.0.0 --port 5173`
- Client build: `cd client && npm run build`
- Server run: `cd server && cp config.example.toml config.toml && uv run python main.py --config config.toml`
- Server tests: `cd server && uv run --extra dev pytest`

## Coding Style & Naming Conventions
- TypeScript: strict typing, `camelCase`, small focused modules.
- Python: PEP 8, 4 spaces, `snake_case`, typed Pydantic models.
- The grid owns the world. It resolves player intents against current state and supplies available actions, fields, constraints, permissions and outcomes to both clients. Recheck eligibility when applying an intent, including when an editor or menu was opened against older state.
- Web and Windows render those results through their global controls. Keep physical input, focus, unsaved text, device preferences, decoding and time-sensitive audio interpolation on the device. For a rule used by both clients, use a server projection or shared presentation definition. Document a concrete latency, device, accessibility or offline requirement when independent client implementations are necessary.
- When adding or porting a shared feature, name the server projection that offers the action and the handler that applies it. Both clients consume its ordered targets, labels, help and denial feedback. Keep raw role permissions inside the server and its administrative editor. Send effective capabilities to sessions.
- Route each normal-mode entry point through the current `commandAccess` grant, including touch buttons and native menus. An absent offer disables the control. For relative world edits, send the adjustment intent and present the accepted value.
- Build native command menus from the grid's palette sections and semantic IDs. Keep one-time choices in their interaction. Normal text commands request a prompt from the grid, then submit through the existing intent handler. Read device toggle checkmarks from the same preferences used by keyboard shortcuts.
- Test a changed permission, choice or field constraint through both clients' normal controls using the same server case. Submit from a screen opened before the change and check the server's response. When replacing an intent, retire its old write path and test that the old packet leaves world state intact.
- Backward compatibility: not required during current development phase; prefer simpler clean-cut changes over compatibility shims/migrations unless the user asks otherwise.
- Python docstrings: for `server/app` changes, include module docstring, class docstring, and docstrings for public functions/methods where behavior/contracts matter.
- Shared logic first: when behavior is reused across modes/features, implement it in shared helpers/modules rather than duplicating branch-specific logic.
- For new settings, follow [the controls reference](docs/controls.md#property-editors) and reuse `listController.ts` and `propertyControls.ts` in `client/src/input/`. Verify what the new screen announces through navigation, adjustment, any server confirmation, and Space help.
- In Windows editors, use the same server-provided fields, choices, permissions and help as the browser. Present rows through quiet-list. Map arrow and Page keys to relative server operations for live edits. Use `property_controls::adjust` for local form and device values. For numeric input, derive `NumericEntry` from the field metadata. Use the existing deferred dialog flow so incoming grid packets continue to be processed.
- Test native controls from the keyboard. Check focus on entry and return, Space help, and that adjustments announce the value once, including when the server confirms it. The Windows UI Automation harness in `desktop/scripts/test_ui.py` exercises the packaged application against a disposable grid.
- Prefer the hosted Windows client check for unattended GUI tests. For local UI automation, build the current executable and run the silent harness. Reserve audible speech and playback checks for an explicitly requested listening session.
- Keep `main.ts` as orchestration glue. Move reusable feature logic to focused modules; ask before large/structural refactors.
- For protocol changes, check the server models, the browser decoder in `client/src/network/protocol.ts`, and the native packet consumer in `desktop/src/session/`. For a shared behavior change, link the server case and the client tests that consume it in the change description. See the [worked example](docs/runtime-flow.md#testing-a-grid-rule-across-clients).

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
