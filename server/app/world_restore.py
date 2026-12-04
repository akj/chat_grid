"""Public world hydration and runtime reconciliation after an atomic restore."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, TypedDict

from .acoustic_zones import client_position_packet
from .models import WorldRestoredPacket
from .rectangle_editor import public_entity
from .builder_list import public_wall, with_sort_key

if TYPE_CHECKING:
    from .server import SignalingServer


class PublicWorld(TypedDict):
    """Authored world data visible to roster members."""

    items: list[dict]
    structures: list[dict]
    regions: list[dict]
    ambiances: list[dict]
    platforms: list[dict]
    travelators: list[dict]
    inclines: list[dict]


def public_world(server: SignalingServer) -> PublicWorld:
    """Use the welcome packet's public representation for every full refresh."""
    return PublicWorld(
        platforms=[
            public_entity(server, value).model_dump(exclude_none=True)
            for value in server.platform_service.platforms.values()
        ],
        travelators=[
            with_sort_key(value).model_dump(exclude_none=True)
            for value in server.travelator_service.travelators.values()
        ],
        inclines=[
            with_sort_key(value).model_dump(exclude_none=True)
            for value in server.incline_service.inclines.values()
        ],
        items=[
            server.item_runtime.outbound_item(item).model_dump(exclude_none=True)
            for item in server.items.values()
        ],
        structures=[
            public_wall(server.structure_service, wall).model_dump(exclude_none=True)
            for wall in server.structure_service.structures.values()
        ],
        regions=[
            public_entity(server, region).model_dump(exclude_none=True)
            for region in server.region_service.regions.values()
        ],
        ambiances=[
            with_sort_key(entry).model_dump(exclude_none=True)
            for entry in server.ambiance_service.ambiances.values()
        ],
    )


def incline_landings(server: SignalingServer) -> dict[str, tuple[int, int, int]]:
    """Capture each incline rider's nearest endpoint before the world is replaced."""
    return {
        client.id: landing
        for client in server.clients.values()
        if (landing := server.incline_service.nearest_endpoint(client)) is not None
    }


async def reconcile_world_restore(
    server: SignalingServer, landings: Mapping[str, tuple[int, int, int]]
) -> None:
    """Retire old tasks before yielding, then publish the restored public world.

    `landings` holds the pre-restore endpoint for each incline rider, captured
    with `incline_landings`, so a rider never stays mid-flight on a replaced incline.
    """
    items_running = server.item_runtime.running
    doors_running = server.door_runtime.running
    previous_riders = {
        client.id
        for client in server.clients.values()
        if client.riding_travelator_id is not None
    }
    travelators_running = server.travelator_runtime.running
    travelators_stopped = server.travelator_runtime.stop()
    doors_stopped = server.door_runtime.stop()
    try:
        await server.item_runtime.shutdown()
        await doors_stopped
        await travelators_stopped
        corrected = []
        for client in server.clients.values():
            prior = (client.x, client.y, client.z, client.elevator_id)
            client.elevator_id = None
            client.motion_generation += 1
            client.incline_id = None
            if client.id in landings:
                client.x, client.y, client.z = landings[client.id]
            # Walls occupy edges. A valid tile remains a valid standing position.
            if not server.platform_service.contains(client.x, client.y, client.z):
                landing = (
                    server.platform_service.landing_position(
                        client.x, client.y, client.z
                    )
                    if prior[3] is not None
                    else None
                )
                client.x, client.y, client.z = (
                    landing or server.platform_service.spawn()
                )
            if (client.x, client.y, client.z, client.elevator_id) != prior:
                server._persist_client_position(client, force=True)
            if (
                client.x,
                client.y,
                client.z,
                client.elevator_id,
            ) != prior or client.id in previous_riders:
                corrected.append(client)
        await server.delivery.broadcast(
            WorldRestoredPacket(type="world_restored", **public_world(server))
        )
        for client in corrected:
            await server.delivery.broadcast(client_position_packet(client))
    finally:
        if items_running:
            server.item_runtime.start()
        if doors_running:
            server.door_runtime.start()
        if travelators_running:
            server.travelator_runtime.start()
