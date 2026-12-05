"""Walk, describe, edit and persist inclines through the real packet handlers."""

import json

import pytest

import app.world_state as storage
from app.builder_authoring import revision
from app.command_palette import command_access, project
from app.world_readouts import item_label
from app.models import (
    BroadcastPositionPacket,
    CheckpointResultPacket,
    ClimbRefusedPacket,
    CommandMenuRequestPacket,
    DoorActionResultPacket,
    DoorActionsPacket,
    InclineActionResultPacket,
    InclineAuthoringResultPacket,
    ItemActionResultPacket,
    ItemHandTargetsResultPacket,
    ItemRemovePacket,
    ItemUpsertPacket,
    LocationArrivalPacket,
    LocateResultPacket,
    NamedRegion,
    PlatformActionResultPacket,
    TeleportTargetResultPacket,
    WallDoor,
    WorldReadoutResultPacket,
    WorldRestoredPacket,
    WorldSoundPacket,
)

# A 20-square flight rising 2 per square from the ground floor to the second floor.
FLIGHT = dict(
    name="Grand stairs",
    lowerX=5,
    lowerY=10,
    lowerZ=0,
    direction="east",
    length=20,
    riseTenths=20,
    travelTimeMs=200,
)
PRESETS = {
    "brick": {
        "title": "Brick",
        "movementBlocked": True,
        "contactSound": "/sounds/brick.ogg",
    },
    "curtain": {
        "title": "Curtain",
        "movementBlocked": False,
        "contactSound": "/sounds/curtain.ogg",
    },
}


async def _instant(seconds):
    return None


def position(client):
    return (client.x, client.y, client.z)


class Grid:
    """One world on a test clock, with the packet round trips these tests repeat."""

    def __init__(self, world, monkeypatch, state_dir):
        self.world = world
        self.server = world.server
        self.transport = world.transport
        self.state_dir = state_dir
        self.now = [100_000]
        monkeypatch.setattr(self.server.item_service, "now_ms", lambda: self.now[0])
        self.server.travelator_runtime.now_ms = lambda: self.now[0]
        self.server.item_runtime.teleport._sleep = _instant
        self.builder = world.join("Builder", x=30, y=30)

    def join(self, name, x, y, z=0, *, account=False, **fields):
        """Add a player; `account` registers one, as handoffs and saved positions need."""
        if account:
            auth = self.server.auth_service
            user = auth.register(f"{name.lower()}_user", "password99").user
            fields.update(user_id=user.id, username=name)
        return self.world.join(name, x=x, y=y, z=z, **fields)

    async def send(self, client, **packet):
        await self.server._handle_message(client, json.dumps(packet))

    async def reply(self, client, packet_type, **packet):
        self.transport.clear()
        await self.send(client, **packet)
        return self.transport.last_packet_of_type(client, packet_type)

    def labels(self, client):
        packets = self.transport.packets_of_type(client, LocationArrivalPacket)
        return [packet.labels for packet in packets]

    def sounds(self, client):
        """Return (sound, z, zone) for each non-footstep sound the client received."""
        return [
            (packet.sound, packet.z, packet.acousticZoneId)
            for packet in self.transport.packets_of_type(client, WorldSoundPacket)
            if "/steps/" not in packet.sound
        ]

    async def step(self, client, dx, dy=0):
        """Take one ordinary arrow step and return its arrival labels."""
        self.transport.clear()
        self.now[0] += self.server.movement_tick_ms
        await self.send(client, type="move", dx=dx, dy=dy)
        return self.labels(client)

    async def page(self, client, direction):
        """Press a named Page key once and return its arrival labels."""
        return (await self.climb(client, direction))[1]

    async def climb(self, client, direction, steps=1):
        """Press Page Up or Page Down once per movement window; return heights, labels and refusals."""
        heights, said, refused = [], [], []
        for _ in range(steps):
            self.transport.clear()
            self.now[0] += self.server.movement_tick_ms
            await self.send(client, type="climb", direction=direction)
            heights.append(client.z)
            said += self.labels(client)
            refused += [
                packet.message
                for packet in self.transport.packets_of_type(client, ClimbRefusedPacket)
            ]
        return heights, said, refused

    async def walk(self, client, dx, dy, steps):
        """Take several steps; return the heights reached and everything announced."""
        heights, said = [], []
        for _ in range(steps):
            said += await self.step(client, dx, dy)
            heights.append(client.z)
        return heights, said

    async def flight(self, client, direction, steps):
        """Hold a named Page key and keep height and arrival results."""
        heights, said, _ = await self.climb(client, direction, steps)
        return heights, said

    async def create(self, **values):
        return await self.reply(
            self.builder,
            InclineAuthoringResultPacket,
            type="incline_authoring",
            action="create",
            requestId="req",
            draft=FLIGHT | values,
        )

    async def ramp(self):
        """Add a 0.1 ramp from (5,2,0) east to a mezzanine at (15,2,1), over the floor."""
        self.platform(1, name="Mezzanine")
        created = await self.create(name="Ramp", lowerY=2, length=10, riseTenths=1)
        assert created.ok
        return created

    async def edit(self, incline_id, expected, field, value):
        return await self.reply(
            self.builder,
            InclineAuthoringResultPacket,
            type="incline_authoring",
            action="set",
            requestId="req",
            inclineId=incline_id,
            expectedRevision=expected,
            field=field,
            value=value,
        )

    async def delete(self, incline_id, expected, client=None):
        return await self.reply(
            client or self.builder,
            InclineActionResultPacket,
            type="incline_delete",
            requestId="del",
            inclineId=incline_id,
            expectedRevision=expected,
        )

    def platform(self, z, **values):
        return self.server.platform_service.mutate(
            None,
            dict(name=f"Level {z}", startX=15, startY=0, endX=20, endY=5, z=z) | values,
        )

    def wall(self, preset, x, y, z, direction, door=None, **door_fields):
        """Add a one-edge wall beside (x, y, z), with an optional door titled `door`."""
        placer = self.world.connect("Placer", x=x, y=y, z=z)
        wall = self.server.structure_service.add_wall(
            placer, preset_id=preset, direction=direction
        )
        if door:
            wall.doors.append(
                WallDoor(id=door.lower(), title=door, offset=0, **door_fields)
            )
        return wall

    async def use_door(self, client, wall):
        door = wall.doors[0]
        return await self.reply(
            client,
            DoorActionResultPacket,
            type="door_action",
            structureId=wall.id,
            doorId=door.id,
            action="interact",
            revision=door.revision,
        )

    def item(self, x, y, z=0, carrier=None):
        placer = self.world.connect("Placer", x=x, y=y, z=z)
        item = self.server.item_service.default_item(placer, "widget")
        item.carrierId = carrier.id if carrier else None
        self.server.item_service.add_item(item)
        return item

    def carry(self, client):
        return self.item(client.x, client.y, client.z, carrier=client)

    async def location(self, client):
        result = await self.reply(
            client,
            WorldReadoutResultPacket,
            type="world_readout",
            requestId="c",
            kind="location",
        )
        return result.text

    async def users(self, client):
        result = await self.reply(
            client,
            WorldReadoutResultPacket,
            type="world_readout",
            requestId="u",
            kind="users",
        )
        return {entry.label: entry.description for entry in result.entries}

    def commands(self, client, *ids):
        request = CommandMenuRequestPacket(
            type="command_menu", requestId="menu", supportedIds=list(ids)
        )
        return [row["id"] for row in project(self.server, client, request).actions]

    async def teleport(self, client, target):
        """List-teleport to a user; return the arrival announcements."""
        result = await self.reply(
            client,
            TeleportTargetResultPacket,
            type="teleport_to",
            targetKind="user",
            targetId=target.id,
        )
        assert result.ok, result.message
        await self.server.item_runtime.teleport._tasks[client.id]
        return self.labels(client)

    async def checkpoint(self, action, **fields):
        return await self.reply(
            self.builder,
            CheckpointResultPacket,
            type="checkpoint_action",
            action=action,
            **fields,
        )

    async def restore(self, checkpoint_id):
        preview = await self.checkpoint("preview", checkpointId=checkpoint_id)
        return await self.checkpoint(
            "restore",
            checkpointId=checkpoint_id,
            worldRevision=preview.preview.worldRevision,
        )

    def saved(self, item_id, directory=None):
        """Return (carrierId, x, y, z) of an item in a saved items.json."""
        path = (directory or self.state_dir) / "items.json"
        entry = next(e for e in json.loads(path.read_text()) if e["id"] == item_id)
        return (entry.get("carrierId"), entry["x"], entry["y"], entry["z"])


@pytest.fixture
def grid(make_world, tmp_path, monkeypatch):
    world = make_world(state_file=tmp_path / "items.json", structure_presets=PRESETS)
    return Grid(world, monkeypatch, tmp_path)


@pytest.mark.parametrize(
    "rise_tenths, heights",
    [
        (1, [0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
        (7, [0, 1, 2, 2, 3, 4, 4, 5, 6, 7]),
    ],
)
async def test_ramp_heights_are_derived_from_progress_in_both_directions(
    grid, rise_tenths, heights
):
    grid.platform(heights[-1], name="Mezzanine")
    created = await grid.create(
        name="Ramp", lowerY=2, length=10, riseTenths=rise_tenths
    )
    assert created.ok, created.message
    walker = grid.join("Walker", 5, 2)
    assert (await grid.flight(walker, "up", 10))[0] == heights
    assert position(walker) == (15, 2, heights[-1]) and walker.incline_id is None
    published = grid.transport.last_packet_of_type(walker, BroadcastPositionPacket)
    assert (published.z, published.acousticZoneId, published.movement) == (
        heights[-1],
        f"floor:{heights[-1]}",
        "walk",
    )
    # Descend midway, climb two squares, then descend to the bottom.
    walked = []
    for dx in [-1] * 5 + [1] * 2 + [-1] * 7:
        await grid.page(walker, "up" if dx == 1 else "down")
        walked.append((walker.x, walker.z))
    expected = {5 + d: z for d, z in enumerate([0, *heights])}
    assert walked == [(x, expected[x]) for x, _ in walked]
    assert [x for x, _ in walked] == [
        14, 13, 12, 11, 10, 11, 12, 11, 10, 9, 8, 7, 6, 5
    ]  # fmt: skip
    # Climbing again reaches the same whole elevation: no drift after reversing.
    assert (await grid.flight(walker, "up", 10))[0] == heights


@pytest.mark.parametrize(
    "direction, lower, step, downhill",
    [
        ("north", (10, 5), (0, 1), "south"),
        ("east", (5, 10), (1, 0), "west"),
        ("south", (10, 25), (0, -1), "north"),
        ("west", (25, 10), (-1, 0), "east"),
    ],
)
async def test_flights_are_walked_from_both_ends_in_every_direction(
    grid, direction, lower, step, downhill
):
    dx, dy = step
    side = (-dy, dx)
    diagonal = (dx + side[0], dy + side[1])

    def square(progress, sideways=0):
        return (
            lower[0] + dx * progress + side[0] * sideways,
            lower[1] + dy * progress + side[1] * sideways,
        )

    created = await grid.create(
        name="Flight", lowerX=lower[0], lowerY=lower[1], direction=direction
    )
    assert created.ok
    walker = grid.join("Walker", *square(-2))
    up, down = [[f"Flight, up {direction}"]], [[f"Flight, down {downhill}"]]
    assert await grid.step(walker, dx, dy) == []
    assert await grid.step(walker, dx, dy) == up
    # Stepping sideways off an endpoint is ordinary platform movement.
    assert await grid.step(walker, *side) == []
    assert position(walker) == (*square(0, 1), 0)
    assert await grid.step(walker, -side[0], -side[1]) == up

    assert await grid.page(walker, "up") == [["Flight"]]
    assert await grid.flight(walker, "up", 9) == (list(range(4, 21, 2)), [])
    # Reversing midway announces nothing; side and diagonal steps meet the edge.
    assert await grid.page(walker, "down") == []
    assert await grid.page(walker, "up") == []
    for blocked in (side, (-side[0], -side[1]), diagonal, (-diagonal[0], -diagonal[1])):
        assert await grid.step(walker, *blocked) == []
        assert position(walker) == (*square(10), 20)
        resent = grid.transport.last_packet_of_type(walker, BroadcastPositionPacket)
        assert (resent.x, resent.y, resent.z) == (*square(10), 20)
        assert grid.sounds(walker) == [("/sounds/wall.ogg", 20, "floor:20")]

    assert await grid.flight(walker, "up", 9) == (list(range(22, 39, 2)), [])
    assert await grid.page(walker, "up") == [["Second floor"]]
    assert position(walker) == (*square(20), 40) and walker.incline_id is None
    # Arrival leaves the traveler free to walk in any direction.
    for move, expected in (
        (side, square(20, 1)),
        (diagonal, square(21, 2)),
        (step, square(22, 2)),
        ((-diagonal[0], -diagonal[1]), square(21, 1)),
        ((-side[0], -side[1]), square(21)),
    ):
        await grid.step(walker, *move)
        assert position(walker) == (*expected, 40)

    assert await grid.step(walker, -dx, -dy) == down
    # Page Down enters the flight from the landing.
    assert await grid.page(walker, "down") == [["Flight"]]
    assert position(walker) == (*square(19), 38)
    assert await grid.flight(walker, "down", 18) == (list(range(36, 0, -2)), [])
    assert await grid.page(walker, "down") == [["Ground floor"]]
    assert position(walker) == (*square(0), 0) and walker.incline_id is None
    await grid.step(walker, -dx, -dy)
    assert position(walker) == (*square(-1), 0)


async def test_entrances_are_announced_once_per_arrival(grid):
    assert (await grid.create(name="West stairs")).ok
    assert (await grid.create(name="North ramp", direction="north")).ok
    walker = grid.join("Walker", 3, 10)
    both = [["North ramp, up north", "West stairs, up east"]]
    assert await grid.step(walker, 1) == []
    assert await grid.step(walker, 1) == both
    # Turning, or standing still, does not repeat them; walking off and back does.
    for turn in ("left", "right"):
        grid.transport.clear()
        await grid.send(walker, type="turn", direction=turn)
        assert grid.labels(walker) == []
    assert await grid.step(walker, -1) == []
    assert await grid.step(walker, 1) == both
    # Arriving from the stairs names only the landing, not their own entrance.
    walker.facing_deg = 90
    assert (await grid.flight(walker, "up", 20))[1] == [
        ["West stairs"],
        ["Second floor"],
    ]
    assert await grid.step(walker, 1) == []
    assert await grid.step(walker, -1) == [["West stairs, down west"]]
    # Another incline's entrance at the landing still follows the landing.
    assert (await grid.flight(walker, "down", 20))[1] == [
        ["West stairs"],
        ["Ground floor", "North ramp, up north"],
    ]

    # A wide staircase of parallel inclines reads its entrance once along its foot.
    for y in (20, 21, 22):
        assert (
            await grid.create(name="Stairs", lowerX=30, lowerY=y, direction="west")
        ).ok
    strider = grid.join("Strider", 30, 18)
    assert (await grid.walk(strider, 0, 1, 5))[1] == [["Stairs, up west"]]
    assert position(strider) == (30, 23, 0)
    assert await grid.step(strider, 0, -1) == [["Stairs, up west"]]


async def test_page_keys_climb_and_descend_from_landings_and_along_inclines(
    grid, monkeypatch
):
    assert (await grid.create(name="West stairs")).ok
    grid.platform(50, name="Roof", startX=20, endX=30, startY=15, endY=25)
    roof_stairs = dict(
        lowerX=25, lowerZ=40, direction="north", length=10, riseTenths=10
    )
    assert (await grid.create(name="Roof stairs", **roof_stairs)).ok
    walker = grid.join("Walker", 4, 10)
    await grid.step(walker, 1)
    walker.facing_deg = 270  # Climbing follows the incline, not the player's heading.
    assert await grid.climb(walker, "down") == (
        [0],
        [],
        ["No incline goes down from here."],
    )
    # Holding Page Up climbs both flights through their shared landing, then
    # stops quietly at the top; a fresh press says why.
    assert await grid.climb(walker, "up", 33) == (
        list(range(2, 41, 2)) + list(range(41, 51)) + [50] * 3,
        [
            ["West stairs"],
            ["Second floor", "Roof stairs, up north"],
            ["Roof stairs"],
            ["Roof"],
        ],
        [],
    )
    assert position(walker) == (25, 20, 50)
    grid.now[0] += grid.server.movement_tick_ms * 3
    assert await grid.climb(walker, "up", 3) == (
        [50] * 3,
        [],
        ["No incline goes up from here."],
    )
    # At the shared landing, Page Down takes the lower flight down.
    assert (await grid.climb(walker, "down", 13))[:2] == (
        [49, 48, 47, 46, 45, 44, 43, 42, 41, 40, 38, 36, 34],
        [
            ["Roof stairs"],
            ["Second floor", "West stairs, down west"],
            ["West stairs"],
        ],
    )
    # Page Up reverses along the incline.
    assert (await grid.climb(walker, "up"))[0] == [36]
    assert await grid.climb(walker, "down", 19) == (
        list(range(34, -1, -2)) + [0],
        [["Ground floor"]],
        [],
    )
    assert position(walker) == (5, 10, 0) and walker.facing_deg == 270
    # In an elevator or mid-teleport, climbing is corrected like walking, without a refusal.
    # The elevator goes last: leaving its acoustic zone announces the landing again.
    for riding in ("teleport", "elevator"):
        grid.now[0] += (
            grid.server.movement_tick_ms * 3
        )  # A refusal here would be spoken.
        with monkeypatch.context() as patch:
            if riding == "elevator":
                patch.setattr(walker, "elevator_id", "cabin")
            else:
                patch.setattr(
                    grid.server.item_runtime, "is_teleporting", lambda c: c is walker
                )
            assert await grid.climb(walker, "down") == ([0], [], [])
            resent = grid.transport.last_packet_of_type(walker, BroadcastPositionPacket)
            assert (resent.x, resent.y, resent.z) == (5, 10, 0)
    # Where two inclines go up from one square, Page Up asks for a direction.
    assert (await grid.create(name="North ramp", direction="north")).ok
    assert await grid.climb(walker, "up") == (
        [0],
        [],
        [
            "More than one incline goes up from here. North ramp, up north; West stairs, up east. Use Q or E to face the incline, then press Page Up or Page Down."
        ],
    )
    assert position(walker) == (5, 10, 0)
    walker.facing_deg = 0
    assert (await grid.climb(walker, "up"))[0] == [2]
    assert position(walker) == (5, 11, 2)


async def test_arrows_leave_landings_and_never_enter_or_advance_inclines(grid):
    await grid.ramp()
    walker = grid.join("Walker", 5, 2)
    await grid.send(walker, type="move", dx=1, dy=0)
    assert position(walker) == (6, 2, 0)
    assert walker.incline_id is None
    grid.now[0] += grid.server.movement_tick_ms
    await grid.send(walker, type="move", dx=-1, dy=0)
    assert position(walker) == (5, 2, 0)
    assert (await grid.climb(walker, "up"))[0] == [0]
    assert position(walker) == (6, 2, 0) and walker.incline_id is not None
    grid.now[0] += grid.server.movement_tick_ms
    await grid.send(walker, type="move", dx=1, dy=0)
    assert position(walker) == (6, 2, 0)
    await grid.climb(walker, "up", 9)
    assert position(walker) == (15, 2, 1) and walker.incline_id is None
    grid.now[0] += grid.server.movement_tick_ms
    await grid.send(walker, type="move", dx=1, dy=0)
    assert position(walker) == (16, 2, 1)


async def test_one_square_steps_apply_walls_and_doors_from_both_landings(grid):
    grid.platform(3, name="Dais", startX=6, endX=8, startY=10, endY=18)
    for name, y in (
        ("Low step", 10),
        ("Mid step", 12),
        ("Door step", 14),
        ("Shared step", 16),
        ("Step", 18),
    ):
        created = await grid.create(name=name, lowerY=y, length=1, riseTenths=30)
        assert created.ok
    grid.wall("brick", 5, 10, 0, "east")  # On the ground floor.
    grid.wall("brick", 6, 12, 3, "west")  # On the dais floor.
    door = grid.wall("brick", 5, 14, 0, "east", door="Door")
    # One edge, two floors: a ground gate and a dais brick.
    grid.wall("brick", 5, 16, 0, "east", door="Gate")
    grid.wall("brick", 6, 16, 3, "west")
    walker = grid.join("Walker", 3, 18)

    # A plain step has no interior; each landing is still announced.
    assert await grid.step(walker, 1) == []
    for direction, dx, said, landed in (
        (None, 1, [["Step, up east"]], (5, 18, 0)),
        ("up", 0, [["Dais"]], (6, 18, 3)),
        (None, 1, [], (7, 18, 3)),
        (None, -1, [["Step, down west"]], (6, 18, 3)),
        ("down", 0, [["Ground floor"]], (5, 18, 0)),
        ("up", 0, [["Dais"]], (6, 18, 3)),
    ):
        assert (
            await grid.page(walker, direction)
            if direction
            else await grid.step(walker, dx)
        ) == said
        assert position(walker) == landed

    # Both floors' walls on the shared edge apply, and C names each of them.
    for start, dx, readout in (
        ((5, 10, 0), 1, "5, 10, 0, Ground floor. Structures: Brick east."),
        ((6, 10, 3), -1, "6, 10, 3, Dais. Structures: Brick west."),
        ((5, 12, 0), 1, "5, 12, 0, Ground floor. Structures: Brick east."),
        ((6, 12, 3), -1, "6, 12, 3, Dais. Structures: Brick west."),
        (
            (5, 16, 0),
            1,
            "5, 16, 0, Ground floor. Structures: Gate, east, closed, unlocked, "
            "Brick east.",
        ),
        (
            (6, 16, 3),
            -1,
            "6, 16, 3, Dais. Structures: Brick west, Gate, west, closed, unlocked.",
        ),
    ):
        walker.x, walker.y, walker.z = start
        assert (await grid.location(walker)) == readout
        await grid.page(walker, "up" if dx == 1 else "down")
        assert position(walker) == start
        if start[1] != 16:
            z = start[2]
            assert grid.sounds(walker) == [("/sounds/brick.ogg", z, f"floor:{z}")]

    # A ground door on the step's edge is found and opened from the dais.
    walker.x, walker.y, walker.z = 8, 14, 3
    await grid.step(walker, -1)
    assert await grid.step(walker, -1) == [["Door step, down west", "Door west"]]
    await grid.page(walker, "down")
    assert position(walker) == (6, 14, 3)
    opened = await grid.use_door(walker, door)
    assert opened.ok and door.doors[0].isOpen, opened.message
    await grid.page(walker, "down")
    assert position(walker) == (5, 14, 0)


async def test_door_offers_follow_a_step_created_and_removed_beside_a_player(grid):
    grid.platform(3, name="Dais", startX=6, endX=8, startY=18, endY=18)
    grid.wall("brick", 5, 18, 0, "east", door="Door")
    stander = grid.join("Stander", 6, 18, 3)

    def offers():
        return [
            [(target["doorId"], target["direction"]) for target in packet.targets]
            for packet in grid.transport.packets_of_type(stander, DoorActionsPacket)
        ]

    created = await grid.create(name="Late step", lowerY=18, length=1, riseTenths=30)
    assert created.ok
    assert offers() == [[("door", "west")]]
    assert (await grid.delete(created.inclineId, created.revision)).ok
    assert offers() == [[]]


async def test_endpoint_edge_walls_block_sound_and_read_on_their_floor(grid):
    grid.server.region_service.regions["lobby"] = NamedRegion(
        id="lobby", name="Lobby", floorZ=0, startX=0, startY=0, endX=20, endY=20
    )
    for name, y in (("Grand stairs", 10), ("Back stairs", 12), ("Side stairs", 14)):
        assert (await grid.create(name=name, lowerY=y)).ok
    # Grand stairs: bricks at both endpoint edges.
    grid.wall("brick", 5, 10, 0, "east")
    grid.wall("brick", 24, 10, 40, "east")
    # Back stairs: a curtain below, a brick above, and ground bricks under the flight.
    grid.wall("curtain", 5, 12, 0, "east")
    grid.wall("brick", 24, 12, 40, "east")
    grid.wall("brick", 7, 12, 0, "east")
    grid.wall("brick", 15, 12, 0, "north")
    # Side stairs: a curtain at the top edge.
    grid.wall("curtain", 24, 14, 40, "east")
    walker = grid.join("Walker", 5, 10)
    listener = grid.builder

    def heard(sound, mover_z, wall_z):
        """The mover hears a wall at their own height, others on the wall's floor."""
        return (
            [(f"/sounds/{sound}.ogg", mover_z, f"floor:{mover_z}")],
            [(f"/sounds/{sound}.ogg", wall_z, f"floor:{wall_z}")],
        )

    def sounds():
        return (grid.sounds(walker), grid.sounds(listener))

    await grid.page(walker, "up")
    assert sounds() == heard("brick", 0, 0) and position(walker) == (5, 10, 0)
    walker.x, walker.z = 25, 40
    await grid.page(walker, "down")
    assert sounds() == heard("brick", 40, 40) and position(walker) == (25, 10, 40)

    walker.x, walker.y, walker.z = 5, 12, 0
    await grid.page(walker, "up")
    assert sounds() == heard("curtain", 2, 0) and position(walker) == (6, 12, 2)
    assert (await grid.location(walker)) == (
        "6, 12, 2, Lobby, Back stairs. Structures: Curtain west."
    )
    await grid.page(walker, "up")
    await grid.page(walker, "up")  # Past the ground brick between interior squares.
    assert sounds() == ([], []) and position(walker) == (8, 12, 6)
    await grid.flight(walker, "up", 7)
    # Mid-flight, the ground brick beside the square is not reported.
    assert (await grid.location(walker)) == "15, 12, 20, Lobby, Back stairs."
    assert (await grid.users(listener))["Walker"].endswith(
        "15, 12, 20, Lobby, Back stairs"
    )
    listener.x, listener.y = 15, 12
    assert (await grid.location(listener)) == (
        "15, 12, 0, Lobby, Ground floor. Structures: Brick north."
    )
    await grid.flight(walker, "up", 9)
    assert (await grid.location(walker)) == (
        "24, 12, 38, Back stairs. Structures: Brick east."
    )
    await grid.page(walker, "up")
    assert sounds() == heard("brick", 38, 40) and position(walker) == (24, 12, 38)
    await grid.flight(walker, "down", 19)
    assert (await grid.location(walker)) == (
        "5, 12, 0, Lobby, Ground floor. Structures: Curtain east."
    )

    walker.x, walker.y = 5, 14
    await grid.flight(walker, "up", 19)
    await grid.page(walker, "up")
    assert sounds() == heard("curtain", 40, 40) and position(walker) == (25, 14, 40)


async def test_endpoint_edge_doors_are_found_opened_and_heard_from_the_incline(grid):
    grid.platform(10, name="Mezzanine")
    assert (await grid.create(name="Ramp", lowerY=2, length=10, riseTenths=10)).ok
    bottom = grid.wall("brick", 5, 2, 0, "east", door="Bottom")
    top = grid.wall("brick", 15, 2, 10, "west", door="Top", isOpen=True)
    rider = grid.join("Rider", 16, 2, 10)
    keeper = grid.join("Keeper", 17, 2, 10)

    assert await grid.step(rider, -1) == []
    assert await grid.page(rider, "down") == [["Ramp", "Door east (Top)"]]
    assert (await grid.flight(rider, "down", 7))[1] == []
    assert await grid.page(rider, "down") == [["Door west (Bottom)"]]
    assert position(rider) == (6, 2, 1)
    assert (await grid.location(rider)) == (
        "6, 2, 1, Ramp. Structures: Bottom, west, closed, unlocked."
    )
    assert await grid.page(rider, "down") == []
    assert position(rider) == (6, 2, 1)
    opened = await grid.use_door(rider, bottom)
    assert opened.ok, opened.message
    # The rider hears the door at their own height; others hear it on its floor.
    assert [
        [
            (p.sound, p.x, p.y, p.z, p.acousticZoneId, p.doorOrientation)
            for p in grid.transport.packets_of_type(client, WorldSoundPacket)
        ]
        for client in (rider, keeper)
    ] == [
        [("/sounds/door_open.ogg", 6, 2, 1, "floor:1", "vertical")],
        [("/sounds/door_open.ogg", 6, 2, 0, "floor:0", "vertical")],
    ]
    assert await grid.page(rider, "down") == [["Ground floor", "Door east (Bottom)"]]

    # Someone on the landing closes the top door behind the rider.
    keeper.x = 15
    assert (await grid.use_door(keeper, top)).ok and not top.doors[0].isOpen
    keeper.x = 17
    assert await grid.page(rider, "up") == [["Ramp", "Door west (Bottom)"]]
    assert (await grid.flight(rider, "up", 7))[1] == []
    assert await grid.page(rider, "up") == [["Door east (Top)"]]
    assert await grid.page(rider, "up") == []
    assert position(rider) == (14, 2, 9)
    assert (await grid.use_door(rider, top)).ok
    assert await grid.page(rider, "up") == [["Mezzanine", "Door west (Top)"]]
    assert position(rider) == (15, 2, 10)


async def test_the_floor_below_a_shallow_ramp_is_out_of_reach(grid):
    await grid.ramp()
    floor_item = grid.item(8, 2)
    door = grid.wall("brick", 8, 2, 0, "north", door="Door")
    rider = grid.join("Rider", 4, 2)
    stroller = grid.join("Stroller", 10, 2)

    # Someone on the floor finds the item and door there.
    assert await grid.step(stroller, -1) == []
    assert await grid.step(stroller, -1) == [[item_label(floor_item), "Door north"]]
    assert grid.commands(stroller, "useItem") == ["useItem"]
    await grid.step(stroller, 1)

    granted = command_access(grid.server, rider)
    assert granted["addItem"] is True
    await grid.step(rider, 1)
    assert (await grid.flight(rider, "up", 3))[1] == [["Ramp"]]
    assert position(rider) == (8, 2, 0) and rider.incline_id is not None
    # Grants do not change on an incline; placement is refused when applied.
    assert command_access(grid.server, rider) == granted
    assert grid.commands(rider, "useItem") == []
    refused = await grid.use_door(rider, door)
    assert (refused.ok, refused.message) == (
        False,
        "Step off the incline to use doors.",
    )
    assert not door.doors[0].isOpen
    for action in ("item_use", "item_pickup", "item_delete"):
        denied = await grid.reply(
            rider, ItemActionResultPacket, type=action, itemId=floor_item.id
        )
        assert not denied.ok, action
    assert floor_item.carrierId is None and floor_item.id in grid.server.items
    offered = {
        action.id
        for action in grid.server.item_runtime.available_actions(rider, floor_item)
    }
    assert not offered & {"use", "secondary_use", "pickup", "delete", "duplicate"}

    held = grid.carry(rider)
    # Drop stays offered so its refusal is spoken.
    assert "drop" in {
        action.id for action in grid.server.item_runtime.available_actions(rider, held)
    }
    assert grid.commands(rider, "pickupDropItem") == ["pickupDropItem"]
    before = grid.server.item_service.dump_state()
    for packet, message in (
        (dict(type="item_drop", itemId=held.id), "Step off the incline to drop items."),
        (
            dict(type="item_add", itemType="widget"),
            "Step off the incline to place items.",
        ),
        (
            dict(type="item_duplicate", itemId=held.id),
            "Step off the incline to place items.",
        ),
    ):
        result = await grid.reply(rider, ItemActionResultPacket, **packet)
        assert (result.ok, result.message) == (False, message)
    assert grid.server.item_service.dump_state() == before

    await grid.flight(rider, "down", 3)
    assert position(rider) == (5, 2, 0) and rider.incline_id is None
    assert command_access(grid.server, rider) == granted
    for packet in (
        dict(type="item_drop", itemId=held.id),
        dict(type="item_add", itemType="widget"),
    ):
        assert (await grid.reply(rider, ItemActionResultPacket, **packet)).ok


async def test_locate_and_users_describe_riders_across_elevations(grid):
    assert (await grid.create()).ok
    lower = grid.join("Lower", 5, 10)
    upper = grid.join("Upper", 5, 10)
    await grid.climb(lower, "up")
    await grid.climb(upper, "up", 3)
    assert grid.commands(lower, "locateNearestUser") == ["locateNearestUser"]

    result = await grid.reply(lower, LocateResultPacket, type="locate", kind="user")
    assert result.target.id == upper.id and result.target.z == 6
    assert (
        result.target.description
        == "Upper, 2 squares directly east, uphill, 8, 10, 6, Grand stairs"
    )
    assert (await grid.users(upper))[
        "Lower"
    ] == "Lower, 2 squares directly west, downhill, 6, 10, 2, Grand stairs"
    upper.revoked = True
    grid.builder.revoked = True
    assert grid.commands(lower, "locateNearestUser") == []


async def test_people_share_a_place_only_on_the_same_surface(grid):
    await grid.ramp()
    below = grid.join("Below", 6, 2, account=True)
    rider = grid.join("Rider", 5, 2)
    alongside = grid.join("Alongside", 5, 2, account=True)
    await grid.page(rider, "up")
    await grid.flight(alongside, "up", 2)
    assert position(rider) == position(below) == (6, 2, 0)
    assert position(alongside) == (7, 2, 0) and alongside.incline_id is not None

    assert (await grid.users(rider))["Below"] == (
        "Below, 0.1 squares below, 6, 2, 0, Ground floor"
    )
    assert (await grid.users(below))[
        "Rider"
    ] == "Rider, 0.1 squares above, 6, 2, 0.1, Ramp"
    grid.builder.x, grid.builder.y = 6, 2
    assert (await grid.users(below))["Builder"] == (
        "Builder, here, 6, 2, 0, Ground floor"
    )

    # Handoffs need the same surface, not just the same coordinates.
    box = grid.carry(rider)
    offered = await grid.reply(
        rider, ItemHandTargetsResultPacket, type="item_hand_targets", itemId=box.id
    )
    assert [target.username for target in offered.targets] == ["Alongside"]
    refused = await grid.reply(
        rider,
        ItemActionResultPacket,
        type="item_hand",
        itemId=box.id,
        targetUserId=below.user_id,
    )
    assert (refused.ok, refused.message) == (
        False,
        "That user is not nearby or cannot receive the item.",
    )
    assert box.carrierId == rider.id

    # Different surfaces at the same square and exact height read "same square".
    assert (await grid.create(name="East flight")).ok
    assert (
        await grid.create(name="North flight", lowerX=15, lowerY=0, direction="north")
    ).ok
    ann = grid.join("Ann", 5, 10)
    bea = grid.join("Bea", 15, 0)
    await grid.flight(ann, "up", 10)
    await grid.flight(bea, "up", 10)
    assert position(ann) == position(bea) == (15, 10, 20)
    assert (await grid.users(ann))["Bea"] == (
        "Bea, same square, 15, 10, 20, North flight"
    )


async def test_list_teleports_to_and_from_incline_riders(grid):
    await grid.ramp()
    assert (await grid.create()).ok
    climber = grid.join("Climber", 5, 10)
    below = grid.join("Below", 6, 2)
    widget = grid.item(6, 2)
    rider = grid.join("Rider", 4, 2)
    await grid.flight(climber, "up", 12)
    # The heights 24 and 0 here are no floor and the floor under the ramp.
    assert position(climber) == (17, 10, 24)
    assert await grid.step(rider, 1) == []
    # Over the floor walker and their widget, the rider hears only the ramp.
    assert await grid.page(rider, "up") == [["Ramp"]]
    assert position(rider) == (6, 2, 0) and rider.incline_id is not None

    # Teleporting to a rider lands at their incline's nearest endpoint.
    for target, landing in ((climber, (25, 10, 40)), (rider, (5, 2, 0))):
        visitor = grid.join(f"Visitor {target.nickname}", 30, 31)
        await grid.teleport(visitor, target)
        assert position(visitor) == landing and visitor.incline_id is None

    # From the ramp, someone at the same coordinates below is a real destination.
    assert await grid.teleport(rider, below) == [[item_label(widget), "Below"]]
    assert position(rider) == (6, 2, 0) and rider.incline_id is None
    await grid.step(rider, 0, 1)
    assert position(rider) == (6, 3, 0)


async def test_creation_requires_whole_supported_unique_endpoints(grid):
    duplicate = "Grand stairs already starts at that endpoint in the same direction."
    unsupported = await grid.create(lowerZ=5)
    assert (unsupported.ok, unsupported.message) == (
        False,
        "Both incline endpoints need a platform at their elevations.",
    )
    fractional = await grid.create(length=3, riseTenths=5)
    assert (fractional.ok, fractional.message) == (
        False,
        "The upper endpoint must reach a whole elevation.",
    )
    assert (await grid.create()).ok
    # A second flight from the same entry, and one arriving from below whose upper
    # end steps into the same entry, are both rejected.
    grid.platform(-10, startX=15, endX=15, startY=10, endY=10)
    for values in (
        dict(name="Second flight"),
        dict(
            name="Basement stairs",
            lowerX=15,
            lowerZ=-10,
            direction="west",
            length=10,
            riseTenths=10,
        ),  # fmt: skip
    ):
        result = await grid.create(**values)
        assert (result.ok, result.message) == (False, duplicate)
    assert len(grid.server.incline_service.inclines) == 1


async def test_platform_edits_keep_endpoint_support_and_ignore_interior_riders(grid):
    assert (await grid.create()).ok
    gantry = grid.platform(8, name="Gantry", startX=8, endX=10, startY=9, endY=11)
    walker = grid.join("Walker", 5, 10)
    await grid.flight(walker, "up", 4)
    assert position(walker) == (9, 10, 8)

    async def platform_packet(**values):
        return await grid.reply(grid.builder, PlatformActionResultPacket, **values)

    second = grid.server.platform_service.platforms["second-floor"]
    denied = await platform_packet(
        type="platform_delete", platformId=second.id, expectedRevision=revision(second)
    )
    assert (denied.ok, denied.message) == (
        False,
        "Grand stairs needs platform support.",
    )
    assert "second-floor" in grid.server.platform_service.platforms
    # Adding, shrinking and deleting a platform at the rider's height all succeed
    # and leave the rider on the incline.
    for values in (
        dict(
            type="platform_add", name="Balcony", startX=0, startY=0, endX=3, endY=3, z=8
        ),
        dict(
            type="platform_update",
            platformId=gantry.id,
            field="startX",
            value=10,
            expectedRevision=revision(gantry),
        ),
        dict(type="platform_delete", platformId=gantry.id),
    ):
        if values["type"] == "platform_delete":
            values["expectedRevision"] = revision(
                grid.server.platform_service.platforms[gantry.id]
            )
        result = await platform_packet(**values)
        assert result.ok, result.message
        assert position(walker) == (9, 10, 8) and walker.incline_id is not None
    assert gantry.id not in grid.server.platform_service.platforms
    await grid.page(walker, "up")
    assert position(walker) == (10, 10, 10)


async def test_occupied_incline_allows_rename_and_timing_but_not_geometry_or_deletion(
    grid,
):
    created = await grid.create()
    incline_id = created.inclineId
    walker = grid.join("Alex", 5, 10)
    await grid.page(walker, "up")
    moved = await grid.edit(incline_id, created.revision, "lowerY", 11)
    assert (moved.ok, moved.message) == (False, "Alex is on Grand stairs.")
    deleted = await grid.delete(incline_id, created.revision)
    assert (deleted.ok, deleted.message) == (False, "Alex is on Grand stairs.")
    renamed = await grid.edit(incline_id, created.revision, "name", "West stairs")
    assert renamed.ok and renamed.draft["name"] == "West stairs"
    retimed = await grid.edit(incline_id, renamed.revision, "travelTimeMs", 100)
    assert retimed.ok and retimed.draft["travelTimeMs"] == 100
    assert position(walker) == (6, 10, 2)

    await grid.page(walker, "down")
    slid = await grid.edit(incline_id, retimed.revision, "lowerY", 11)
    assert slid.ok and slid.draft["lowerY"] == 11
    deleted = await grid.delete(incline_id, slid.revision)
    assert (deleted.ok, deleted.message, deleted.requestId) == (
        True,
        "Deleted West stairs.",
        "del",
    )
    assert not grid.server.incline_service.inclines


def test_endpoint_index_follows_update_and_remove(grid):
    service = grid.server.incline_service

    def ends(x, y, z):
        return [(e.incline.id, e.end) for e in service.entrances_at(x, y, z)]

    incline = service.add(FLIGHT)
    assert ends(5, 10, 0) == [(incline.id, "lower")]
    assert ends(25, 10, 40) == [(incline.id, "upper")]
    service.update(incline.id, {"lowerY": 12})
    assert ends(5, 10, 0) == ends(25, 10, 40) == []
    assert ends(5, 12, 0) == [(incline.id, "lower")]
    assert ends(25, 12, 40) == [(incline.id, "upper")]
    service.remove(incline.id)
    assert ends(5, 12, 0) == ends(25, 12, 40) == []


async def test_saved_inclines_reload_and_remain_walkable(
    grid, make_world, tmp_path, monkeypatch
):
    assert (await grid.create()).ok
    grid.server._flush_state_save()
    saved = json.loads((tmp_path / "inclines.json").read_text())
    assert [{k: v for k, v in entry.items() if k != "id"} for entry in saved] == [
        FLIGHT
    ]

    world = make_world(state_file=tmp_path / "items.json", structure_presets=PRESETS)
    reloaded = Grid(world, monkeypatch, tmp_path)
    walker = reloaded.join("Walker", 5, 10)
    await reloaded.flight(walker, "up", 20)
    assert position(walker) == (25, 10, 40)


async def test_checkpoint_restore_returns_the_incline_and_lands_riders(grid):
    created = await grid.create()
    captured = await grid.checkpoint("capture", label="Stairs")
    assert captured.ok and captured.checkpoints[0].counts["inclines"] == 1
    checkpoint_id = captured.checkpoints[0].id
    grid.server.incline_service.remove(created.inclineId)
    preview = await grid.checkpoint("preview", checkpointId=checkpoint_id)
    assert preview.preview.changes["inclines"].added == 1
    grid.server.incline_service.add(FLIGHT | {"name": "Other", "lowerY": 12})
    walker = grid.join("Walker", 5, 12)
    await grid.flight(walker, "up", 12)
    assert position(walker) == (17, 12, 24)

    restored = await grid.restore(checkpoint_id)
    assert restored.ok, restored.message
    # The rider's incline is gone; they land on its nearest (upper) endpoint.
    assert position(walker) == (25, 12, 40) and walker.incline_id is None
    hydrated = grid.transport.last_packet_of_type(walker, WorldRestoredPacket)
    assert [entry["name"] for entry in hydrated.inclines] == ["Grand stairs"]
    walker.x, walker.y, walker.z = 5, 10, 0
    await grid.flight(walker, "up", 20)
    assert position(walker) == (25, 10, 40)


async def test_checkpoint_support_is_validated_and_older_checkpoints_restore(grid):
    assert (await grid.create()).ok
    checkpoint_id = (await grid.checkpoint("capture", label="Old")).checkpoints[0].id
    directory = grid.state_dir / "world-checkpoints" / checkpoint_id
    manifest_path = directory / "manifest.json"

    def rewrite(name, transform):
        value = transform(json.loads((directory / f"{name}.json").read_text()))
        (directory / f"{name}.json").write_text(json.dumps(value))
        manifest = json.loads(manifest_path.read_text())
        manifest["checksums"][name] = storage._digest(value)
        manifest["counts"][name] = len(value)
        manifest_path.write_text(json.dumps(manifest))

    # A checkpoint whose incline has lost the second floor under its upper end.
    rewrite("platforms", lambda value: [p for p in value if p["z"] != 40])
    before = grid.server.world_store.fingerprint()
    rejected = await grid.checkpoint(
        "restore", checkpointId=checkpoint_id, worldRevision=before
    )
    assert (rejected.ok, rejected.message) == (
        False,
        "Checkpoint is missing, corrupt, or incompatible.",
    )
    assert grid.server.world_store.fingerprint() == before

    # Without its inclines dataset, as before inclines existed, it is accepted.
    (directory / "inclines.json").unlink()
    manifest = json.loads(manifest_path.read_text())
    del manifest["checksums"]["inclines"], manifest["counts"]["inclines"]
    manifest_path.write_text(json.dumps(manifest))
    listed = await grid.checkpoint("list")
    assert [entry.id for entry in listed.checkpoints] == [checkpoint_id]
    assert "inclines" not in listed.checkpoints[0].counts
    preview = await grid.checkpoint("preview", checkpointId=checkpoint_id)
    assert preview.preview.changes["inclines"].model_dump() == dict(
        added=0, removed=1, modified=0
    )
    assert (await grid.restore(checkpoint_id)).ok
    assert grid.server.incline_service.inclines == {}
    hydrated = grid.transport.last_packet_of_type(grid.builder, WorldRestoredPacket)
    assert hydrated.inclines == []


async def test_recovery_position_is_the_nearest_endpoint(grid):
    assert (await grid.create()).ok
    walker = grid.join("Walker", 5, 10, account=True)

    def saved():
        user = grid.server.auth_service.get_user_by_id(walker.user_id)
        return (user.last_x, user.last_y, user.last_z)

    await grid.flight(walker, "up", 10)
    grid.server._persist_client_position(walker, force=True)
    assert saved() == (5, 10, 0)  # A tie at the midpoint goes to the lower end.
    await grid.page(walker, "up")
    grid.server._persist_client_position(walker, force=True)
    assert saved() == (25, 10, 40)
    await grid.server._disconnect_client(walker)
    assert saved() == position(walker) == (25, 10, 40)


async def test_a_rider_disconnecting_mid_incline_lands_before_anything_else_runs(
    grid, monkeypatch
):
    ramp = await grid.ramp()
    rider = grid.join("Rider", 5, 2, account=True)
    deleter = grid.join("Deleter", 5, 2)
    await grid.flight(rider, "up", 3)
    box = grid.carry(rider)
    await grid.server.item_runtime.sync_carried_items(rider)
    assert position(rider) == (box.x, box.y, box.z) == (8, 2, 0)

    # Saves and checkpoints keep a carried item at the nearest endpoint.
    grid.server._flush_state_save()
    assert grid.saved(box.id) == (None, 5, 2, 0)
    captured = await grid.checkpoint("capture", label="Carry")
    directory = grid.state_dir / "world-checkpoints" / captured.checkpoints[0].id
    assert grid.saved(box.id, directory) == (None, 5, 2, 0)

    # While the disconnect awaits cleanup: a save runs, a builder deletes the ramp,
    # and someone at the endpoint deletes the dropped box.
    runtime = grid.server.item_runtime
    release = runtime.prepare_client_disconnect
    during = []

    async def interleave(client):
        grid.server._flush_state_save()
        during.append(grid.saved(box.id))
        during.append((await grid.delete(ramp.inclineId, ramp.revision)).ok)
        await grid.send(deleter, type="item_delete", itemId=box.id)
        await release(client)

    monkeypatch.setattr(runtime, "prepare_client_disconnect", interleave)
    grid.transport.clear()
    await grid.server._disconnect_client(rider)
    assert during == [(None, 5, 2, 0), True]
    assert not grid.server.incline_service.inclines
    user = grid.server.auth_service.get_user_by_id(rider.user_id)
    assert (user.last_x, user.last_y, user.last_z) == (5, 2, 0)
    # The deleted box is not republished after its removal.
    assert box.id not in grid.server.items
    assert [
        type(packet).__name__
        for packet in grid.transport.packets_to(grid.builder)
        if isinstance(packet, (ItemUpsertPacket, ItemRemovePacket))
        and (packet.item.id if isinstance(packet, ItemUpsertPacket) else packet.itemId)
        == box.id
    ] == ["ItemRemovePacket"]


async def test_a_failed_elevator_landing_still_drops_carried_items(grid, monkeypatch):
    rider = grid.join("Rider", 5, 2)
    box = grid.carry(rider)

    def broken_landing(client):
        raise RuntimeError("landing failed")

    monkeypatch.setattr(
        grid.server.item_runtime.elevator, "restore_rider_to_landing", broken_landing
    )
    await grid.server._disconnect_client(rider)
    assert (box.carrierId, box.x, box.y, box.z) == (None, 5, 2, 0)


async def test_incline_rider_ignores_belts_and_platform_footsteps_below(grid):
    # A belt and a bridge-floored ledge share the rider's floored square.
    grid.platform(
        2, name="Ledge", startX=5, startY=10, endX=9, endY=10, footstepSet="bridge"
    )
    grid.server.travelator_service.add(
        dict(name="Belt", startX=5, startY=10, endX=9, endY=10, floorZ=2)
    )
    grid.server.incline_service.add(FLIGHT)
    walker = grid.join("Walker", 5, 10)
    await grid.page(walker, "up")
    assert position(walker) == (6, 10, 2) and walker.incline_id is not None
    sounds = [p.sound for p in grid.transport.packets_of_type(walker, WorldSoundPacket)]
    assert len(sounds) == 1 and sounds[0].startswith("/sounds/steps/default/")
    runtime = grid.server.travelator_runtime
    await runtime.tick()
    grid.now[0] += 1000
    await runtime.tick()
    assert position(walker) == (6, 10, 2) and walker.riding_travelator_id is None


async def test_travelator_through_a_lower_endpoint_stays_on_the_floor(grid):
    grid.server.incline_service.add(FLIGHT)
    grid.server.travelator_service.add(
        dict(name="Belt", startX=3, startY=10, endX=9, endY=10, floorZ=0)
    )
    rider = grid.join("Rider", 4, 10)
    runtime = grid.server.travelator_runtime
    await runtime.tick()
    assert rider.riding_travelator_id is not None
    visited = []
    for _ in range(6):
        grid.now[0] += 100
        await runtime.tick()
        visited.append((*position(rider), rider.incline_id))
    assert visited == [(x, 10, 0, None) for x in range(5, 11)]


async def test_stepping_off_a_belt_onto_an_incline_and_back(grid):
    grid.server.incline_service.add(FLIGHT)
    belt = grid.server.travelator_service.add(
        dict(name="Belt", startX=5, startY=7, endX=5, endY=13, floorZ=0)
    )
    walker = grid.join("Walker", 5, 10)
    runtime = grid.server.travelator_runtime
    await runtime.tick()
    assert walker.riding_travelator_id == belt.id

    await grid.page(walker, "up")
    published = grid.transport.last_packet_of_type(walker, BroadcastPositionPacket)
    assert (published.x, published.y, published.z, published.ridingTravelatorId) == (
        6,
        10,
        2,
        None,
    )
    for _ in range(3):
        grid.now[0] += 1000
        await runtime.tick()
    assert position(walker) == (6, 10, 2) and walker.incline_id is not None

    assert await grid.page(walker, "down") == [["Ground floor"]]
    assert position(walker) == (5, 10, 0) and walker.riding_travelator_id == belt.id
    assert "/sounds/travelator_start.ogg" in [
        packet.sound
        for packet in grid.transport.packets_of_type(walker, WorldSoundPacket)
    ]
