"""Run a disposable grid for browser tests or a Listening Lab scene.

Browser tests get two admins and optional LiveKit. The lab gets a regular
player and no voice connection, even when the host has LiveKit credentials.
"""

import argparse
import asyncio
import logging
import os
import tempfile
from contextlib import suppress
from pathlib import Path
from threading import Thread
from typing import cast

from app.client import ClientConnection
from app.config import RateLimitsConfigSection
from app.server import SignalingServer
from websockets.asyncio.server import ServerConnection


def seed_clock(server: SignalingServer, password: str) -> None:
    """Put the standard clock two steps east of the player's starting square."""
    player = server.auth_service.register("tester", password).user
    x, y, z = server.platform_service.spawn()
    creator = ClientConnection(
        websocket=cast(ServerConnection, object()),
        id=player.id,
        username=player.username,
        x=x + 2,
        y=y,
        z=z,
    )
    server.item_service.add_item(server.item_service.default_item(creator, "clock"))


async def run_lab(server: SignalingServer) -> None:
    """Stop on stdin EOF, including when the lab process exits unexpectedly."""
    loop = asyncio.get_running_loop()
    grid = asyncio.create_task(server.start())

    def watch_parent() -> None:
        with suppress(OSError):
            os.read(0, 1)
        # Ctrl+C can close the event loop while the parent's pipe is closing.
        with suppress(RuntimeError):
            loop.call_soon_threadsafe(grid.cancel)

    Thread(target=watch_parent, daemon=True).start()
    with suppress(asyncio.CancelledError):
        await grid


def run_grid(root: Path, *, clock: bool) -> None:
    """Start the grid on CHGRID_E2E_PORT until the test runner stops it."""
    server = SignalingServer(
        "127.0.0.1",
        int(os.environ["CHGRID_E2E_PORT"]),
        None,
        None,
        auth_db_path=root / "state.db",
        state_file=root / "world.json",
        auth_token_hash_secret="e2e-secret",
        host_origin=os.environ["CHGRID_E2E_ORIGIN"],
        grid_name="Listening Lab" if clock else "Browser test grid",
        # The chat history scenario submits six messages without pacing them.
        rate_limits=RateLimitsConfigSection(chat_messages=6),
        # A short hearing range keeps voice tests' walks brief.
        hearing_radius=6,
        structure_presets={
            preset: {
                "title": preset.title(),
                "movementBlocked": True,
                "soundTransmission": transmission,
                "occlusionLowpassHz": 800,
                "contactSound": "/sounds/wall.ogg",
            }
            for preset, transmission in (("brick", 0.0), ("curtain", 0.5))
        },
        livekit_url=None if clock else os.getenv("LIVEKIT_URL"),
        livekit_api_key=None if clock else os.getenv("LIVEKIT_API_KEY"),
        livekit_api_secret=None if clock else os.getenv("LIVEKIT_API_SECRET"),
    )
    password = os.environ["CHGRID_E2E_PASSWORD"]
    if clock:
        seed_clock(server, password)
        asyncio.run(run_lab(server))
        return

    server.auth_service.bootstrap_admin("tester", password)
    # A second admin lets one session change state under another's open editor.
    server.auth_service.register("helper", password, role="admin")
    # A creator who cannot edit new items still has the Add item command.
    server.auth_service.create_role("maker")
    server.auth_service.set_role_permission("maker", "item.create", True)
    asyncio.run(server.start())


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clock", action="store_true", help="Run the lab clock scene.")
    with tempfile.TemporaryDirectory(prefix="chgrid-e2e-") as root:
        run_grid(Path(root), clock=parser.parse_args().clock)
