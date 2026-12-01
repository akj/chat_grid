"""Run the real UI test grid with a deterministic event before command menu replies."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))

from app import server  # noqa: E402
from app.client import ClientConnection  # noqa: E402
from app.models import ClientPacket, CommandMenuRequestPacket  # noqa: E402


class InterleavedCommandServer(server.SignalingServer):
    """Exercise client refresh between requesting and receiving canonical command rows."""

    async def _handle_world_packet(
        self, client: ClientConnection, packet: ClientPacket
    ) -> None:
        if isinstance(packet, CommandMenuRequestPacket):
            # Send a real unchanged permission snapshot before the normal result.
            # WebSocket ordering makes the pending-menu refresh deterministic.
            await self._send_auth_permissions(client)
        await super()._handle_world_packet(client, packet)


if __name__ == "__main__":
    server.SignalingServer = InterleavedCommandServer
    server.run()
