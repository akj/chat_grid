"""Choose world movement recordings once from canonical geometry and boarding state."""

import random
import json
from pathlib import Path
from typing import TYPE_CHECKING

from .acoustic_zones import client_acoustic_zone_id
from .client import ClientConnection
from .models import WorldSoundPacket

if TYPE_CHECKING:
    from .server import SignalingServer

MOTION_AUDIO = json.loads(Path(__file__).with_suffix(".json").read_text())
_RANDOM = random.SystemRandom()


def landing_sounds(
    server: "SignalingServer",
    client: ClientConnection,
    origin: tuple[int, int, int],
    *,
    walking: bool,
    boarded: bool = False,
) -> list[WorldSoundPacket]:
    """Return only confirmed landing events, keeping ordinary forced moves silent."""
    sounds: list[tuple[str, bool]] = []
    changed = origin != (client.x, client.y, client.z)
    on_incline = server.incline_service.position(client) is not None
    belt = (
        server.travelator_service.at(client.x, client.y, client.z)
        if client.elevator_id is None and not on_incline
        else None
    )
    entrance = belt is not None and (client.x, client.y) == (belt.startX, belt.startY)
    if changed and entrance:
        sounds.append(("/sounds/travelator_entrance.ogg", False))
    elif changed and walking:
        platform = (
            None
            if on_incline
            else server.platform_service.platform_at(client.x, client.y, client.z)
        )
        selected = platform.footstepSet if platform is not None else "default"
        sets = server.platform_service.footstep_sets
        urls = next(
            (entry.urls for entry in sets if entry.id == selected and entry.urls), []
        )
        if not urls:
            urls = next(
                (entry.urls for entry in sets if entry.id == "default"), []
            ) or ["/sounds/steps/default/step-1.ogg"]
        sounds.append((_RANDOM.choice(urls), True))
    if boarded and client.riding_travelator_id is not None:
        sounds.append(("/sounds/travelator_start.ogg", False))
    return [
        WorldSoundPacket(
            type="world_sound",
            sound=sound,
            x=client.x,
            y=client.y,
            z=client.z,
            acousticZoneId=client_acoustic_zone_id(client),
            actorId=client.id,
            localFeedback=feedback,
            gain=MOTION_AUDIO["gain"],
        )
        for sound, feedback in sounds
    ]
