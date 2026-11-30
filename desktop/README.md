# ChatGrid for Windows

The native x64 Windows client is in development. Open **Connect to server** and enter the same grid URL you would visit in your browser, including its path. Each new installation starts with an empty list. After connecting, choose **Register** for a new account or **Log in** for an existing account on that grid.

The first milestone covers connecting, registration, login, movement, facing, public and private chat, speech announcements, and focus shortcuts. The Help menu uses the web client's command reference and changelog. The command reference describes the full game. Individual Windows features are being brought online in stages.

Use `/msg Alex Hello` or `'Alex Hello` in chat. Quote full names containing spaces, for example `/msg "Alex Lee" Hello`. The server owns command syntax and recipient matching. Sending keeps the compose draft until the server confirms delivery. Validation or delivery errors keep it for correction, and changing focus while waiting does not redirect focus when the result arrives. The connected server must advertise `chat_submit` support before the native client transmits compose text.

## Building and checking

Install the x64 MSVC Build Tools with the Windows SDK and redistributables, Rust via rustup, CMake and Ninja. Run these commands in `desktop`. Rustup reads the pinned version from `rust-toolchain.toml`.

```powershell
cargo build --locked
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
uv run --project ../server --frozen --all-groups python scripts/test_session.py
./tests/ui-smoke.ps1 -Executable ./target/debug/chatgrid.exe
```

The session test starts the actual signaling service with a temporary database and two independent logins. UI Automation checks native accessible controls on an interactive Windows desktop. Use headphones and a screen reader for the listening and speech checks.

## Installer and updates

With NSIS on PATH, run `./installer/package.ps1`. The per-user installer is written to `dist/ChatGrid-<version>-windows-x64.exe`. You can also pass the path to `makensis.exe` with `-MakeNsis`. The Windows CI workflow builds the installer as a downloadable artifact.

For a public release, set the Cargo package version, build and test that version, then attach the installer to a published GitHub release tagged `windows-v<version>`. **Help → Check for updates** checks the ChatGrid repository independently of any connected server. An update requires user confirmation. The client verifies the release asset's size and SHA-256 digest before running setup.

## Shared behavior

The desktop client uses the existing grid WebSocket under the selected URL, including path-based deployments. The server authenticates users, checks permissions, validates actions, and publishes the resulting state. The desktop process owns Windows controls, focus, speech, and sound playback. Shared help, changelog, and bundled Ogg recordings come directly from `client/public`.

Web parity work includes the full item and builder menus, travelator and elevator controls, positional world and streaming audio, LiveKit microphone and remote voice tracks, and device calibration. Keep the server authoritative for actions in both clients. Where the browser predicts movement for responsiveness, native input should consume a confirmed outcome before reporting it.
