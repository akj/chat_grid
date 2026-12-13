# Chat Grid
## An Audio-first, Multiplayer Interactive Playground

Chat Grid is one of those projects that started with a random idea, and then grew to be many things, but most with spacial audio as its core. Briefly put, Chat Grid allows users to move around a grid and interact with each other, or with items placed on the grid. Your voice, as well as items are shared as positional audio. Item types currently range from dice and a wheel to a fully-playable toy piano and media players with directional audio. New item types can be added as plugins.

The web app is the supported player interface. It connects to the grid, where the server decides which actions each player can take and what happens when they act. The web client presents those choices and handles local input, accessibility, and playback. It is most thoroughly tested in Windows browsers.

## Local Run

1) Start server
```bash
cd server
cp config.example.toml config.toml
cp .env.sample .env
# for local dev set CHGRID_HOST_ORIGIN=http://localhost:5173 in .env
uv run python main.py --allow-insecure-ws
```

2) Start client
```bash
cd client
npm install
npm run dev
```

3) Open `http://localhost:5173`

From `client/`, run `npm run typecheck` for TypeScript validation, `npm test` for
client tests, or `npm run build` to typecheck and produce a production bundle.

Notes:
- Server defaults to `config.toml` when present.
- Server bind/port defaults are `127.0.0.1:8765` unless changed in config or CLI flags.
- Client dev defaults to Vite local host/port (`localhost:5173`) unless flags override.
- Server runtime env lives in `server/.env`; `server/.env.sample` shows the required variables.

Common server overrides:
- `uv run python main.py --config /path/to/config.toml`
- `uv run python main.py --host 0.0.0.0 --port 9000`
- `uv run python main.py --allow-insecure-ws` (local/dev without TLS)
- `uv run python main.py --ssl-cert /path/fullchain.pem --ssl-key /path/privkey.pem`
- `uv run python main.py --bootstrap-admin` (one-time admin creation)

## Production Deploy

For a Docker Compose install, follow the [Docker guide](deploy/docker/README.md). For Apache and systemd on the host, follow the [host deployment guide](deploy/README.md).

Summary:
1. Copy repo to your server.
2. Run `./deploy/scripts/install_server.sh`.
3. Publish the client with `./deploy/scripts/up.sh`.
4. Add websocket/auth proxy routes using `deploy/apache/chgrid-vhost-snippet.conf`.

## Key Paths

- Grid release, web app build and oldest supported web app build: `client/public/version.js`. The Python package version in `server/pyproject.toml` is packaging metadata.
- Client sounds: `client/public/sounds/`
- Server config template: `server/config.example.toml`
- Server runtime items: `server/runtime/items.json`

## Documentation

- Controls/keymap: `docs/controls.md`
- [Listening Lab](docs/listening-lab.md) for playing and reviewing audio tests
- Audio architecture and layers: `docs/audio-architecture.md`
- Item behavior by type: `docs/item-types.md`
- Runtime lifecycle flow: `docs/runtime-flow.md`
- Protocol behavior notes: `docs/protocol-notes.md`
- Item schema reference: `docs/item-schema.md`
- Local dev commands: `docs/local.md`

## Contributing
Contributions and ideas are welcome. The grid is already home to several rather absurd ideas, and yours may fit right in. Please look over the docs and other files for guidance, or ask for help.

When changing a grid rule, start with the [worked example of testing shared behavior](docs/runtime-flow.md#testing-a-grid-rule-from-the-browser).

## Notes on AI Coding
This project has been largely coded using AI tools, with a lot of human prompting and hand-holding to enforce best practices. All ideas for improving the project or its design are welcome.

## Sound credits

The Bridge platform footsteps use wooden boardwalk recordings from [Zapsplat](https://www.zapsplat.com), licensed under the Zapsplat Standard License.

## License
- MIT
This project is licensed under the MIT License. See `LICENSE`.
