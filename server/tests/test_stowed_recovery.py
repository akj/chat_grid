"""Items stowed for a missing account return to the world, and admins recover stowed items."""

import asyncio
import json

import pytest

from app.item_definitions import ItemDefinition
from app.item_service import ItemService
from app.item_stacks import stack_for
from app.protocol_models.administration import AdminActionResultPacket
from app.protocol_models.items import (
    ItemProtection,
    ItemRemovePacket,
    ItemUpsertPacket,
)
from app.protocol_models.session import WelcomePacket, WorldRestoredPacket
from app.world_events import WorldEvent
from .conftest import World
from .test_ban_pending_connections import log_in
from .test_item_rules import chat, heard, place, rule, say, use
from .test_persistent_inventory import checkpoint, enter, hold, packet, retire


def grid(make_world, tmp_path, monkeypatch, **options) -> World:
    world = make_world(
        auth_db_path=tmp_path / "auth.db",
        state_file=tmp_path / "world.json",
        state_save_debounce_ms=1,
        **options,
    )
    monkeypatch.setattr(
        world.server.admission, "failure_jitter", lambda: asyncio.sleep(0)
    )
    return world


def administrator(world: World, name: str = "rootuser", **fields):
    account = world.server.auth_service.register(name, "password99", role="admin")
    return world.join("Admin", user_id=account.user.id, username=name, **fields)


async def interact(world: World, actor, action, request_id: str):
    await packet(
        world,
        actor,
        type="admin_interaction",
        requestId=request_id,
        action=action if isinstance(action, dict) else action.model_dump(),
    )
    return next(
        result
        for result in reversed(
            world.transport.packets_of_type(actor, AdminActionResultPacket)
        )
        if result.requestId == request_id
    )


async def delete_account(world: World, admin, user_id: str) -> None:
    result = await interact(
        world,
        admin,
        {"id": "admin.user.delete", "data": {"userId": user_id}},
        f"delete-{user_id}",
    )
    assert result.ok, result.message
    assert world.server.auth_service.get_user_by_id(user_id) is None


def contain(world: World, parent, owner):
    child = world.server.item_service.default_item(owner, "widget")
    child.parentItemId = parent.id
    world.server.item_service.add_item(child)
    return child


def saved_records(world: World) -> dict[str, dict]:
    path = world.server.item_service.state_file
    assert path is not None
    raw = json.loads(path.read_text())
    rows = raw["items"] if isinstance(raw, dict) else raw
    records = {row["id"]: row for row in rows}
    assert len(records) == len(rows), "An item was saved more than once"
    return records


async def saved(world: World) -> dict[str, dict]:
    """Wait for the requested save, without flushing it ourselves."""
    for _ in range(100):
        if world.server._pending_state_save_handle is None:
            break
        await asyncio.sleep(0.01)
    return saved_records(world)


def oversized(item):
    """Wider than any platform, so no square anywhere can hold it."""
    item.endX = item.x + 60
    item.endY = item.y
    return item


# Stowed items whose holder account no longer exists


@pytest.mark.asyncio
async def test_deleting_an_offline_holder_puts_every_stowed_item_on_supported_ground(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    observer = world.join("Observer", x=21, y=20)
    keeper = await enter(world, "keeper", register=True)
    keeper_id = keeper.user_id
    borrowed = hold(world, keeper, observer, quantity=5)
    own = hold(world, keeper, keeper)
    own.protection = ItemProtection(
        authorityId=observer.user_id, authorityName="Observer", handDrop=True
    )
    inner = contain(world, own, keeper)
    await world.server._disconnect_client(keeper)
    owned = {
        owner: world.server.item_runtime._owned_item_count(owner)
        for owner in (observer.user_id, keeper_id)
    }
    assert owned == {observer.user_id: 1, keeper_id: 2}
    world.transport.clear()

    # Direct requests can identify the same numeric account with leading zeroes.
    await delete_account(world, admin, "0" + keeper_id)

    spawn = world.server.platform_service.spawn()
    for item in (borrowed, own):
        assert world.server.items[item.id] is item
        assert (item.x, item.y, item.z, item.carrierId) == (*spawn, None)
    assert (borrowed.quantity, borrowed.createdBy, borrowed.ruleState) == (
        5,
        observer.user_id,
        {"vars": {"count": 3}},
    )
    assert (own.createdBy, own.protection.handDrop) == (keeper_id, True)
    assert world.server.item_service.contained[inner.id].parentItemId == own.id
    assert keeper_id not in world.server.item_service.stowed
    assert {
        owner: world.server.item_runtime._owned_item_count(owner) for owner in owned
    } == owned
    published = {
        p.item.id: p.item
        for p in world.transport.packets_of_type(observer, ItemUpsertPacket)
    }
    assert {borrowed.id, own.id} <= set(published)
    assert all(
        (published[i].x, published[i].y, published[i].carrierId) == (*spawn[:2], None)
        for i in (borrowed.id, own.id)
    )
    records = await saved(world)
    assert "holderId" not in records[borrowed.id]
    assert records[own.id]["x"] == spawn[0]
    assert records[inner.id]["parentItemId"] == own.id
    await retire(world)


@pytest.mark.parametrize("already_leaving", [False, True])
async def test_deleting_a_connected_holder_publishes_each_item_once(
    make_world, tmp_path, monkeypatch, already_leaving
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    observer = world.join("Observer", x=21, y=20)
    keeper = await enter(world, "keeper", register=True)
    item = hold(world, keeper, observer)
    child = contain(world, item, observer)
    definition = ItemDefinition.from_item(item)
    world.server.item_service.attach_definition(item, definition)
    world.transport.clear()

    if already_leaving:
        # The account is deleted after stowing but before the departure is published.
        disconnect = world.server.runtime_events.disconnected

        async def delete_during_disconnect(client):
            await delete_account(world, admin, client.user_id)
            await disconnect(client)

        monkeypatch.setattr(
            world.server.runtime_events, "disconnected", delete_during_disconnect
        )
    else:
        await delete_account(world, admin, "0" + keeper.user_id)
        assert keeper.revoked and keeper.websocket.closed
    # Closing the socket ends the session later, as the message loop unwinds.
    await world.server._disconnect_client(keeper)

    spawn = world.server.platform_service.spawn()
    assert world.server.items[item.id] is item
    assert (item.x, item.y, item.z, item.carrierId) == (*spawn, None)
    assert keeper.user_id not in world.server.item_service.stowed
    about_item = [
        p
        for p in world.transport.packets_to(observer)
        if (isinstance(p, ItemUpsertPacket) and p.item.id == item.id)
        or (isinstance(p, ItemRemovePacket) and p.itemId == item.id)
    ]
    assert len(about_item) == 1
    assert isinstance(about_item[0], ItemUpsertPacket)
    assert about_item[0].item.carrierId is None
    assert "holderId" not in (await saved(world))[item.id]
    loaded = ItemService(world.server.item_service.state_file)
    assert loaded.items[item.id].definitionId == definition.id
    assert loaded.contained[child.id].parentItemId == item.id
    await retire(world)


async def test_delete_saves_the_recovered_inventory_even_when_publication_fails(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    keeper = await enter(world, "keeper", register=True)
    item = hold(world, keeper, admin)
    world.server._flush_state_save()
    assert saved_records(world)[item.id]["holderId"] == keeper.user_id
    await delete_account(world, admin, keeper.user_id)
    send = world.transport.deliver

    async def fail_upsert(client, message):
        if isinstance(message, ItemUpsertPacket):
            raise OSError("observer disconnected")
        return await send(client, message)

    monkeypatch.setattr(world.transport, "deliver", fail_upsert)
    await world.server._disconnect_client(keeper)
    assert "holderId" not in (await saved(world))[item.id]
    await retire(world)


@pytest.mark.asyncio
async def test_an_item_with_no_supported_square_stays_stowed_instead_of_lost(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    keeper = await enter(world, "keeper", register=True)
    keeper_id = keeper.user_id
    wide = oversized(hold(world, keeper, keeper))
    small = hold(world, keeper, keeper)
    small.endX = small.x + 1
    # Even the smaller item overhangs the start, but it fits on the ground floor.
    world.server.platform_service.set_start_square((40, 20, 40))
    await world.server._disconnect_client(keeper)

    await delete_account(world, admin, keeper_id)

    assert small.id in world.server.items
    assert (small.x, small.y, small.z, small.endX) == (0, 0, 0, 1)
    assert wide.id not in world.server.items
    assert [i.id for i in world.server.item_service.stowed[keeper_id]] == [wide.id]
    assert (await saved(world))[wide.id]["holderId"] == keeper_id
    capture = await checkpoint(world, admin, "capture", label="Before making room")
    assert capture.ok, capture.message
    preview = await checkpoint(
        world, admin, "preview", checkpointId=capture.checkpoints[0].id
    )
    assert preview.ok, preview.message
    await retire(world)


@pytest.mark.asyncio
async def test_startup_places_items_of_missing_accounts_and_keeps_banned_ones_stowed(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    keeper = await enter(world, "keeper", register=True)
    gone = hold(world, keeper, keeper, quantity=3)
    banned = await enter(world, "banned", register=True)
    kept = hold(world, banned, banned)
    keeper_id, banned_id = keeper.user_id, banned.user_id
    await world.server._disconnect_client(keeper)
    await world.server._disconnect_client(banned)
    auth = world.server.auth_service
    auth.set_user_status("banned", "disabled")
    # The account row goes, as an operator or an interrupted deletion would leave it.
    auth.delete_user("keeper")
    world.server.grid_settings.set("startSquare", "7, 9, 40", 0)
    assert keeper_id in world.server.item_service.stowed
    world.server._flush_state_save()
    await retire(world)
    auth.close()

    restarted = grid(make_world, tmp_path, monkeypatch)

    placed = restarted.server.items[gone.id]
    assert (placed.x, placed.y, placed.z, placed.carrierId) == (7, 9, 40, None)
    assert placed.quantity == 3
    assert keeper_id not in restarted.server.item_service.stowed
    assert [i.id for i in restarted.server.item_service.stowed[banned_id]] == [kept.id]
    records = saved_records(restarted)
    assert "holderId" not in records[gone.id]
    assert records[kept.id]["holderId"] == banned_id


async def test_deletion_while_sending_the_login_snapshot(world):
    admin = administrator(world)
    holder, (item,) = await stow_for(world, "keeper", admin)
    joining = await log_in(world, "keeper")
    snapshot = world.server.admission.activate(joining)
    assert snapshot and item.carrierId == joining.id
    welcome, _ = snapshot
    [record] = world.server.item_service.dump_state()
    assert record["holderId"] == holder and "carrierId" not in record
    world.transport.clear()
    # The world snapshot has bound the inventory but hasn't put the player on the roster.
    deletion = asyncio.create_task(delete_account(world, admin, holder))
    async with asyncio.timeout(2):
        while not joining.revoked:
            await asyncio.sleep(0)
        assert not await world.server.delivery.admit(joining, welcome)
        await deletion
    [record] = world.server.item_service.dump_state()
    assert record.get("holderId") == holder and "carrierId" not in record
    await world.server._disconnect_client(joining)
    assert world.server.item_service.items_on_square(0, 0, 0) == [item]
    assert (
        world.transport.last_packet_of_type(admin, ItemUpsertPacket).item.id == item.id
    )
    await retire(world)


async def test_failed_inventory_broadcast_does_not_block_replacement_login(
    world, monkeypatch
):
    admin = administrator(world)
    keeper = await enter(world, "keeper", register=True)
    echo = heard("grid", rule_id="echo", line="heard")
    echo["cooldownMs"] = 60_000
    item = place(world, admin, rules=[echo])
    item.carrierId = keeper.id
    await world.server._disconnect_client(keeper)
    joining = await log_in(world, "keeper")
    snapshot = world.server.admission.activate(joining)
    assert snapshot
    welcome, _ = snapshot
    event = WorldEvent("public_chat", admin.id, text="hello")
    await world.server.world_events.publish(event)
    await world.server.item_runtime.rules.settle()
    assert chat(world, admin).count("heard") == 1
    joining.revoked = True
    assert not await world.server.delivery.admit(joining, welcome)
    send = world.transport.deliver

    async def fail_remove(client, message):
        if isinstance(message, ItemRemovePacket):
            raise OSError("observer disconnected")
        return await send(client, message)

    monkeypatch.setattr(world.transport, "deliver", fail_remove)
    replacement = await enter(world, "keeper")
    assert world.server.items[item.id].carrierId == replacement.id
    # A firing during the failed login must not keep the replacement on cooldown.
    await world.server.world_events.publish(event)
    await world.server.item_runtime.rules.settle()
    assert chat(world, admin).count("heard") == 2
    await retire(world)


@pytest.mark.asyncio
async def test_a_restore_places_checkpoint_items_held_by_a_deleted_account(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world, x=21, y=20)
    away = await enter(world, "away", register=True)
    away_id = away.user_id
    left = hold(world, away, away)
    await world.server._disconnect_client(away)
    keeper, (held,) = await stow_for(world, "keeper", admin)
    captured = await checkpoint(world, admin, "capture", label="Held")
    checkpoint_id = captured.checkpoints[0].id
    await delete_account(world, admin, away_id)
    world.server.item_runtime.forget_item(world.server.items[left.id])
    world.transport.clear()

    # A second player is entering on a platform that the restore will remove.
    world.server.platform_service.mutate(
        None, dict(name="Island", startX=100, startY=100, endX=105, endY=105, z=40)
    )
    joining = await log_in(world, "keeper")
    joining.x, joining.y, joining.z = 102, 102, 40
    snapshot = world.server.admission.activate(joining)
    assert snapshot
    welcome, inventory_ids = snapshot
    preview = await checkpoint(world, admin, "preview", checkpointId=checkpoint_id)
    restoring = asyncio.create_task(
        checkpoint(
            world,
            admin,
            "restore",
            checkpointId=checkpoint_id,
            worldRevision=preview.preview.worldRevision,
        )
    )
    async with asyncio.timeout(5):
        while not world.transport.packets_of_type(admin, WorldRestoredPacket):
            await asyncio.sleep(0)
        assert await world.server.delivery.admit(joining, welcome)
        restored = await restoring
        await world.server.admission._publish(joining, inventory_ids)

    assert restored.ok, restored.message
    assert keeper not in world.server.item_service.stowed
    assert world.server.items[held.id].carrierId == joining.id
    update = world.transport.last_packet_of_type(joining, WorldRestoredPacket)
    assert any(
        row["id"] == held.id and row["carrierId"] == joining.id for row in update.items
    )
    assert away_id not in world.server.item_service.stowed
    spawn = world.server.platform_service.spawn()
    assert (joining.x, joining.y, joining.z) == spawn
    carried = world.transport.last_packet_of_type(admin, ItemUpsertPacket).item
    assert (carried.id, carried.x, carried.y, carried.z) == (held.id, *spawn)
    placed = world.server.items[left.id]
    assert (placed.x, placed.y, placed.z, placed.carrierId) == (*spawn, None)
    published = world.transport.last_packet_of_type(admin, WorldRestoredPacket)
    assert left.id in {row["id"] for row in published.items}
    assert "holderId" not in (await saved(world))[left.id]
    await retire(world)


# Administration > Recover stowed items


def root_offer(world: World, actor):
    return next(
        (
            action
            for action in world.server._build_admin_menu_actions_for_client(actor)
            if action.id == "recover_items"
        ),
        None,
    )


def labels(result) -> list[str]:
    return [choice.label for choice in result.menu.choices]


async def choose(world: World, actor, result, label: str, request_id: str):
    choice = next(row for row in result.menu.choices if row.label == label)
    return await interact(world, actor, choice.executor.action, request_id)


async def stow_for(world: World, username: str, *owners, register=True):
    """Log in, take one item per owner, and log out; return the account id and items."""
    holder = await enter(world, username, register=register)
    items = [hold(world, holder, owner) for owner in owners]
    await world.server._disconnect_client(holder)
    return holder.user_id, items


@pytest.mark.asyncio
async def test_recovery_is_offered_and_applied_only_with_item_recover(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    auth = world.server.auth_service
    holder_id, (item,) = await stow_for(world, "keeper", world.join("Owner"))
    editor_account = auth.register("editor1", "password99", role="editor").user
    editor = world.join("Editor", user_id=editor_account.id, username="editor1")
    world.server._refresh_client_permissions(editor)
    assert "item.pickup_drop.any" in editor.permissions
    assert root_offer(world, editor) is None

    opened = await interact(
        world,
        editor,
        {"id": "admin.open", "data": {"action": "recover_items"}},
        "direct-open",
    )
    assert not opened.ok and opened.menu is None
    placed = await interact(
        world,
        editor,
        {
            "id": "admin.recover.place",
            "data": {"holderId": holder_id, "itemId": item.id},
        },
        "direct-place",
    )
    assert not placed.ok
    assert [i.id for i in world.server.item_service.stowed[holder_id]] == [item.id]

    auth.set_role_permission("editor", "item.recover", True)
    world.server._refresh_client_permissions(editor)
    assert root_offer(world, editor) is not None
    assert "item.recover" not in auth.get_user_permissions(
        auth.register("member", "password99", role="user").user.id
    )
    await retire(world)


@pytest.mark.asyncio
async def test_lists_accounts_then_items_then_places_one_where_the_admin_stands(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world, x=25, y=22)
    observer = world.join("Observer", x=21, y=20)
    owner = await enter(world, "owner", register=True)
    await world.server._disconnect_client(owner)
    zed_id, _ = await stow_for(world, "zed", owner)
    alpha = await enter(world, "alpha", register=True)
    alpha_id = alpha.user_id
    first, second = hold(world, alpha, owner), hold(world, alpha, owner)
    stack = hold(world, alpha, owner, quantity=5)
    for item in (first, second):
        item.title = "Key"
    stack.title = "Ticket"
    await world.server._disconnect_client(alpha)
    owned = world.server.item_runtime._owned_item_count(owner.user_id)

    root = await interact(world, admin, root_offer(world, admin).executor.action, "a")
    assert (root.ok, root.action, root.menu.title) == (
        True,
        "item_recover",
        "Stowed items",
    )
    assert labels(root) == ["alpha, 3 items", "zed, 1 item"]

    held = await choose(world, admin, root, "alpha, 3 items", "b")
    assert held.menu.title == "Items held by alpha"
    assert labels(held) == [
        "Key (widget), owned by owner, 1 of 2",
        "Key (widget), owned by owner, 2 of 2",
        "Ticket, 5 (widget), owned by owner",
    ]
    choices = await choose(
        world, admin, held, "Ticket, 5 (widget), owned by owner", "c"
    )
    assert choices.menu.title == "Recover Ticket, 5"
    assert [row.id for row in choices.menu.choices] == ["place", "return"]
    world.transport.clear()

    result = await choose(world, admin, choices, "Place here", "d")

    assert result.ok and result.menu is None
    assert result.message == "Placed Ticket, 5 at 25, 22, 0, Ground floor."
    assert world.server.items[stack.id] is stack
    assert (stack.x, stack.y, stack.z, stack.carrierId) == (25, 22, 0, None)
    assert (stack.quantity, stack.createdBy) == (5, owner.user_id)
    assert [i.id for i in world.server.item_service.stowed[alpha_id]] == [
        first.id,
        second.id,
    ]
    assert zed_id in world.server.item_service.stowed
    assert world.server.item_runtime._owned_item_count(owner.user_id) == owned
    upsert = world.transport.last_packet_of_type(observer, ItemUpsertPacket)
    assert (upsert.item.id, upsert.item.x, upsert.item.y) == (stack.id, 25, 22)
    assert "holderId" not in (await saved(world))[stack.id]
    await retire(world)


@pytest.mark.asyncio
async def test_place_here_is_refused_where_the_item_does_not_fit(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world, x=30, y=20)
    keeper = await enter(world, "keeper", register=True)
    keeper_id = keeper.user_id
    wide = oversized(hold(world, keeper, keeper))
    await world.server._disconnect_client(keeper)
    await delete_account(world, admin, keeper_id)
    assert keeper_id in world.server.item_service.stowed

    root = await interact(world, admin, root_offer(world, admin).executor.action, "a")
    assert labels(root) == [f"Deleted account {keeper_id}, 1 item"]
    held = await choose(world, admin, root, labels(root)[0], "b")
    choices = await choose(world, admin, held, labels(held)[0], "c")
    returning = next(row for row in choices.menu.choices if row.id == "return")
    assert returning.executor.kind == "client"
    assert returning.executor.data == {
        "message": "The owner's account no longer exists."
    }

    placing = next(row for row in choices.menu.choices if row.id == "place")
    assert placing.executor.kind == "client"
    assert placing.executor.data == {
        "message": "The item footprint does not fit at this position."
    }
    result = await interact(
        world,
        admin,
        {
            "id": "admin.recover.place",
            "data": {"holderId": keeper_id, "itemId": wide.id},
        },
        "direct-place",
    )

    assert not result.ok
    assert result.message == "The item footprint does not fit at this position."
    assert wide.id not in world.server.items
    assert [i.id for i in world.server.item_service.stowed[keeper_id]] == [wide.id]
    await retire(world)


async def open_choices(world: World, admin, request_prefix: str):
    """Open the first account's first item and return its destination menu."""
    root = await interact(
        world, admin, root_offer(world, admin).executor.action, f"{request_prefix}-1"
    )
    held = await choose(world, admin, root, labels(root)[0], f"{request_prefix}-2")
    return await choose(world, admin, held, labels(held)[0], f"{request_prefix}-3")


async def test_return_to_an_owner_at_the_grid_limit_keeps_linked_items_loadable(world):
    admin = administrator(world)
    owner = await enter(world, "owner", register=True)
    world.server.platform_service.mutate(
        None,
        dict(name="Edge", startX=999999, startY=0, endX=1000000, endY=5, z=0),
    )
    owner.x = 1_000_000
    _, (item,) = await stow_for(world, "keeper", owner)
    item.endX = item.x + 1
    service = world.server.item_service
    service.attach_definition(item, ItemDefinition.from_item(item))
    ItemService().restore_state(service.dump_state())

    choices = await open_choices(world, admin, "edge")
    returned = await choose(world, admin, choices, "Return to owner", "return")
    assert returned.ok, returned.message
    data = service.dump_state()
    restored = ItemService()
    restored.restore_state(data)
    (held,) = restored.stowed[owner.user_id]
    assert (held.id, held.x, held.endX) == (item.id, 1_000_000, 1_000_001)

    # The same footprint on the grid would exceed the coordinate limit.
    del data["items"][0]["holderId"]
    with pytest.raises(ValueError, match="coordinates"):
        ItemService().restore_state(data)
    await retire(world)


async def test_return_during_ban_counts_the_items_still_in_hand(world):
    admin = administrator(world)
    world.server.max_carried_items = 1
    owner = await enter(world, "owner", register=True)
    holder, (lent,) = await stow_for(world, "keeper", owner)
    choices = await open_choices(world, admin, "offered")
    spare = hold(world, owner, owner)
    ban = await interact(
        world, admin, {"id": "admin.user.ban", "data": {"userId": owner.user_id}}, "ban"
    )
    assert ban.ok and owner.revoked
    reply = await choose(world, admin, choices, "Return to owner", "return")
    await world.server._disconnect_client(owner)
    assert not reply.ok
    assert world.server.item_service.stowed[owner.user_id] == [spare]
    assert world.server.item_service.stowed[holder] == [lent]
    await retire(world)


@pytest.mark.parametrize("route", ["place", "online", "offline", "deleted"])
async def test_recovery_resumes_one_emitter_and_one_heard_rule(
    world, monkeypatch, route
):
    admin = administrator(world)
    owner = await enter(world, "owner", register=True)
    keeper = await enter(world, "keeper", register=True)
    now = 10_000
    monkeypatch.setattr(world.server.item_service, "now_ms", lambda: now)
    echo = heard("grid", rule_id="echo", line="heard")
    echo["authorId"] = admin.user_id
    item = place(
        world, owner, enabled=True, emitSound="/sounds/clock.ogg", rules=[echo]
    )
    item.carrierId = keeper.id
    runtime = world.server.item_runtime
    await runtime.broadcast_item(item)
    first = world.transport.last_packet_of_type(
        admin, ItemUpsertPacket
    ).item.soundPlayback
    assert first and first.sequence and first.elapsedMs == 0

    async def speak():
        await world.server.world_events.publish(
            WorldEvent("public_chat", admin.id, text="hello")
        )
        await runtime.rules.settle()

    await speak()
    assert chat(world, admin).count("heard") == 1
    now += 2_500
    if route == "offline":
        await world.server._disconnect_client(owner)
    await world.server._disconnect_client(keeper)
    world.transport.clear()
    await speak()
    assert "heard" not in chat(world, admin)
    now += 10_000
    if route == "deleted":
        await delete_account(world, admin, keeper.user_id)
    else:
        choices = await open_choices(world, admin, "recovery")
        label = "Place here" if route == "place" else "Return to owner"
        assert (await choose(world, admin, choices, label, "apply")).ok
    if route == "offline":
        await speak()
        assert "heard" not in chat(world, admin)
        assert not world.transport.packets_of_type(admin, ItemUpsertPacket)
        returning = await enter(world, "owner")
        welcome = world.transport.last_packet_of_type(returning, WelcomePacket)
        (clock,) = [entry for entry in welcome.items if entry["id"] == item.id]
        assert clock["soundPlayback"]["sequence"] == first.sequence
        assert clock["soundPlayback"]["elapsedMs"] == 12_500
        assert not world.transport.packets_of_type(returning, ItemUpsertPacket)

    updates = world.transport.packets_of_type(admin, ItemUpsertPacket)
    assert [update.item.id for update in updates] == [item.id]
    resumed = updates[0].item.soundPlayback
    assert resumed and resumed.url == "/sounds/clock.ogg"
    assert (resumed.sequence, resumed.elapsedMs) == (first.sequence, 12_500)
    await speak()
    assert chat(world, admin).count("heard") == 1
    await retire(world)


async def expect_completion(work, description: str):
    try:
        async with asyncio.timeout(5):
            return await work
    except TimeoutError:
        pytest.fail(f"Timed out waiting for {description}.")


async def drain(*work: asyncio.Future) -> None:
    """Cancel unfinished work and wait briefly, so a failing test leaves nothing running."""
    if not work:
        return
    for task in work:
        if not task.done():
            task.cancel()
    await asyncio.wait(work, timeout=5)
    for task in work:
        if task.done() and not task.cancelled():
            task.exception()  # Mark a late error seen without replacing the test's failure.


async def stop_firings(runtime) -> None:
    """Let released rule firings finish, then cancel any still running after 5 s."""
    settling = asyncio.ensure_future(runtime.rules.settle())
    await asyncio.wait([settling], timeout=5)
    await drain(settling, *runtime.rules._running)


async def test_return_during_welcome_publishes_the_borrowed_emitter_once(
    world, monkeypatch
):
    admin = administrator(world)
    owner = await enter(world, "owner", register=True)
    original = hold(world, owner, owner)
    keeper = await enter(world, "keeper", register=True)
    clock = place(world, owner, enabled=True, emitSound="/sounds/clock.ogg")
    clock.carrierId = keeper.id
    await world.server._disconnect_client(keeper)
    choices = await open_choices(world, admin, "login")
    await world.server._disconnect_client(owner)
    joining = await log_in(world, "owner")
    world.transport.clear()

    writing, published = asyncio.Event(), asyncio.Event()
    deliver = world.transport.deliver

    async def hold_welcome(client, message):
        if client is joining and isinstance(message, WelcomePacket):
            writing.set()
            await published.wait()
        if client is admin and isinstance(message, ItemUpsertPacket):
            if message.item.id == clock.id:
                published.set()
        return await deliver(client, message)

    monkeypatch.setattr(world.transport, "deliver", hold_welcome)

    async def return_during_login():
        await writing.wait()
        return await choose(world, admin, choices, "Return to owner", "return")

    _, result = await expect_completion(
        asyncio.gather(
            packet(world, joining, type="welcome_ready"), return_during_login()
        ),
        "the return to reach the admin while the owner's welcome is pending",
    )

    assert result.ok and joining.world_ready
    welcome = world.transport.last_packet_of_type(joining, WelcomePacket)
    assert [row["id"] for row in welcome.items] == [original.id]
    for recipient in (admin, joining):
        updates = world.transport.packets_of_type(recipient, ItemUpsertPacket)
        returned = [p.item for p in updates if p.item.id == clock.id]
        assert len(returned) == 1
        assert returned[0].carrierId == joining.id
        assert returned[0].soundPlayback.url == "/sounds/clock.ogg"
        assert [p.item.id for p in updates if p.item.id == original.id] == (
            [original.id] if recipient is admin else []
        )
    await retire(world)


async def test_first_chat_after_recovery_survives_cleanup_of_both_held_items(
    world, monkeypatch
):
    admin = administrator(world)
    keeper = await enter(world, "keeper", register=True)
    entered, resume = asyncio.Event(), asyncio.Event()
    runtime = world.server.item_runtime

    async def pause(_seconds):
        entered.set()
        await resume.wait()

    monkeypatch.setattr(runtime.rules, "sleep", pause)
    wait = {"kind": "wait", "args": {"seconds": 1}}
    first = place(world, admin, rules=[rule([wait])])
    echo = heard("grid", rule_id="echo", line="heard")
    echo["actions"].insert(0, wait)
    second = place(world, admin, rules=[echo])
    first.carrierId = second.carrierId = keeper.id
    action = {
        "id": "admin.recover.place",
        "data": {"holderId": keeper.user_id, "itemId": second.id},
    }
    steps: list[asyncio.Future] = []
    try:
        # The first item has work to join. The second must retire before that await.
        await expect_completion(
            packet(world, keeper, type="item_use", itemId=first.id),
            "the first item's use to start its Wait",
        )
        await expect_completion(entered.wait(), "the first item's rule to reach Wait")
        # Queue the placement and chat for the very first yield of disconnect.
        steps = [
            asyncio.create_task(world.server._disconnect_client(keeper)),
            asyncio.create_task(interact(world, admin, action, "place")),
            asyncio.create_task(
                world.server.world_events.publish(
                    WorldEvent("public_chat", admin.id, text="hi")
                )
            ),
        ]
        joined = asyncio.gather(*steps)
        steps.append(joined)
        # Shield the steps so a timeout reports instead of waiting on their cancellation.
        _, placed, _ = await expect_completion(
            asyncio.shield(joined),
            "disconnect, placement and the first chat to finish",
        )
        assert placed.ok, placed.message
        resume.set()
        await expect_completion(runtime.rules.settle(), "the Heard firing to finish")
    finally:
        # Unblock the old firing even when disconnect never cancelled it.
        resume.set()
        await drain(*steps)
        await stop_firings(runtime)
    assert chat(world, admin).count("heard") == 1
    await retire(world)


async def test_disconnect_preserves_a_recovered_items_new_firing_and_cooldown(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    keeper = await enter(world, "keeper", register=True)
    wait = {"kind": "wait", "args": {"seconds": 1}}
    action = rule(
        [say("started", "actor"), wait, say("{actor} finished", where="grid")]
    )
    action["cooldownMs"] = 60_000
    item = place(world, admin, rules=[action])
    item.carrierId = keeper.id
    waiting, cancel_or_exit = asyncio.Event(), asyncio.Event()
    finish_cleanup, resume = asyncio.Event(), asyncio.Event()

    async def pause(_seconds):
        waiting.set()
        try:
            await resume.wait()
        except asyncio.CancelledError:
            cancel_or_exit.set()
            await finish_cleanup.wait()
            raise

    runtime = world.server.item_runtime
    monkeypatch.setattr(runtime.rules, "sleep", pause)
    work: list[asyncio.Future] = []
    try:
        # pause() holds a cancelled firing until finally, so shield this step too.
        work.append(
            asyncio.create_task(packet(world, keeper, type="item_use", itemId=item.id))
        )
        await expect_completion(
            asyncio.shield(work[-1]), "the holder's use to start its rule"
        )
        await expect_completion(waiting.wait(), "the holder's rule to reach Wait")
        waiting.clear()
        closing = asyncio.create_task(world.server._disconnect_client(keeper))
        closing.add_done_callback(lambda _: cancel_or_exit.set())
        work.append(closing)
        await expect_completion(
            cancel_or_exit.wait(), "disconnect to cancel the old firing"
        )
        if closing.done():
            await closing  # Surface any early disconnect error.
            pytest.fail("Disconnect returned without waiting for the old firing.")

        # Start a new firing while the old one is still unwinding.
        async def recover_and_use():
            choices = await open_choices(world, admin, "closing")
            assert (await choose(world, admin, choices, "Place here", "place")).ok
            runtime.item_last_use_ms.clear()
            await packet(world, admin, type="item_use", itemId=item.id)

        work.append(asyncio.create_task(recover_and_use()))
        await expect_completion(
            asyncio.shield(work[-1]),
            "Place here and the new use while the old cleanup is held",
        )
        await expect_completion(
            waiting.wait(), "the recovered item's rule to reach Wait"
        )
        finish_cleanup.set()
        await expect_completion(
            asyncio.shield(closing), "disconnect to finish the old cleanup"
        )
        resume.set()
        await expect_completion(runtime.rules.settle(), "the new firing to finish")
    finally:
        # Unblock both firings even when the expected cancellation never arrived.
        finish_cleanup.set()
        resume.set()
        await drain(*work)
        await stop_firings(runtime)

    assert not world.transport.packets_of_type(admin, ItemRemovePacket)
    assert "holderId" not in (await saved(world))[item.id]
    assert "keeper finished" not in chat(world, admin)
    assert chat(world, admin).count("Admin finished") == 1
    await use(world, admin, item)
    assert chat(world, admin).count("started") == 1
    assert chat(world, admin).count("Admin finished") == 1
    await retire(world)


@pytest.mark.asyncio
async def test_return_to_an_online_owner_puts_the_item_in_their_hands_within_capacity(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch, max_carried_items=1)
    admin = administrator(world)
    owner = await enter(world, "owner", register=True)
    _, (item,) = await stow_for(world, "keeper", owner)
    item.title = "Key"
    item.stackable = True
    choices = await open_choices(world, admin, "room")
    # The owner's hands fill after the choice was offered.
    spare = hold(world, owner, owner)
    spare.title = item.title
    spare.stackable = True
    assert stack_for(item, [spare], item.quantity) is spare
    full = await open_choices(world, admin, "full")
    offered = next(row for row in full.menu.choices if row.id == "return")
    assert offered.executor.kind == "client"
    assert offered.executor.adapter == "admin.denial"
    assert offered.executor.data == {"message": "owner cannot carry any more items."}

    refused = await choose(world, admin, choices, "Return to owner", "full-return")
    assert not refused.ok
    assert refused.message == "owner cannot carry any more items."
    assert item.id not in world.server.items

    world.server.max_carried_items = 2
    world.transport.clear()
    returned = await choose(world, admin, choices, "Return to owner", "return")

    assert returned.ok and returned.message == "Returned Key to owner."
    assert {
        (i.id, i.quantity)
        for i in world.server.item_service.find_carried_items(owner.id)
    } == {(spare.id, 1), (item.id, 1)}
    assert world.server.items[item.id] is item
    assert (item.carrierId, item.x, item.y) == (owner.id, owner.x, owner.y)
    assert "keeper" not in {
        world.server.auth_service.get_username_by_id(holder)
        for holder in world.server.item_service.stowed
    }
    upsert = world.transport.last_packet_of_type(owner, ItemUpsertPacket)
    assert (upsert.item.id, upsert.item.carrierId) == (item.id, owner.id)
    assert chat(world, owner) == ["An administrator returned Key to your inventory."]
    assert chat(world, admin) == []
    await retire(world)


@pytest.mark.asyncio
async def test_return_to_an_offline_owner_stows_it_for_their_next_login(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    owner = await enter(world, "owner", register=True)
    owner_id = owner.user_id
    keeper = await enter(world, "keeper", register=True)
    item = hold(world, keeper, owner)
    child = contain(world, item, owner)
    await world.server._disconnect_client(owner)
    await world.server._disconnect_client(keeper)
    choices = await open_choices(world, admin, "offline")

    returned = await choose(world, admin, choices, "Return to owner", "return")

    assert returned.ok
    assert keeper.user_id not in world.server.item_service.stowed
    assert [i.id for i in world.server.item_service.stowed[owner_id]] == [item.id]
    assert (await saved(world))[item.id]["holderId"] == owner_id
    again = await enter(world, "owner")
    borrower = await enter(world, "keeper")
    assert not world.server.item_service.find_carried_items(borrower.id)
    assert world.server.items[item.id].carrierId == again.id
    assert world.server.item_service.contained[child.id].parentItemId == item.id
    assert (await saved(world))[child.id]["parentItemId"] == item.id
    await retire(world)


@pytest.mark.asyncio
async def test_return_is_not_offered_for_the_holders_own_item_and_a_direct_request_fails(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    keeper = await enter(world, "keeper", register=True)
    keeper_id = keeper.user_id
    item = hold(world, keeper, keeper)
    await world.server._disconnect_client(keeper)
    choices = await open_choices(world, admin, "own")
    returning = next(row for row in choices.menu.choices if row.id == "return")
    assert returning.executor.kind == "client"
    assert returning.executor.adapter == "admin.denial"
    assert returning.executor.data == {"message": "keeper already owns this item."}

    direct = await interact(
        world,
        admin,
        {
            "id": "admin.recover.return",
            "data": {"holderId": keeper_id, "itemId": item.id},
        },
        "direct-return",
    )

    assert not direct.ok and direct.message == "keeper already owns this item."
    assert [i.id for i in world.server.item_service.stowed[keeper_id]] == [item.id]
    await retire(world)


@pytest.mark.asyncio
async def test_a_choice_opened_before_the_holder_logged_in_changes_nothing(
    make_world, tmp_path, monkeypatch
):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world, x=25, y=22)
    owner = await enter(world, "owner", register=True)
    _, (item,) = await stow_for(world, "keeper", owner)
    choices = await open_choices(world, admin, "stale")
    keeper = await enter(world, "keeper")
    assert item.carrierId == keeper.id

    for label in ("Place here", "Return to owner"):
        stale = await choose(world, admin, choices, label, f"stale-{label}")
        assert not stale.ok
        assert stale.message == "That item is no longer stowed."
        assert item.carrierId == keeper.id
        assert (item.x, item.y) == (keeper.x, keeper.y)

    await world.server._disconnect_client(keeper)
    choices = await open_choices(world, admin, "demoted")
    world.server.auth_service.register("spare", "password99", role="admin")
    world.server.auth_service.set_user_role("rootuser", "editor")
    denied = await choose(world, admin, choices, "Place here", "demoted-place")
    assert not denied.ok and denied.message == "Not authorized."
    assert item.id not in world.server.items
    await retire(world)


@pytest.mark.asyncio
async def test_no_stowed_items_has_a_clear_message(make_world, tmp_path, monkeypatch):
    world = grid(make_world, tmp_path, monkeypatch)
    admin = administrator(world)
    result = await interact(world, admin, root_offer(world, admin).executor.action, "a")
    assert (result.ok, result.message, result.menu) == (True, "No stowed items.", None)
    await retire(world)
