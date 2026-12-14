"""Item templates: export one authored item as text and import it as a fresh item."""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.item_rules.model import validate_rules, validate_variables
from app.models import (
    BroadcastChatMessagePacket,
    ItemActionsResultPacket,
    ItemTemplateResultPacket,
    ItemUseSoundPacket,
)
from app.protocol_models.items import ItemProtection
from app.sound_library import SoundResource

from .conftest import World

IMPORTER_PERMISSIONS = {"item.create", "item.edit.own", "item.rules", "item.use"}


def result_of(world: World, client) -> dict:
    """The last template result sent to `client`, as JSON the browser would read."""
    packet = world.transport.last_packet_of_type(client, ItemTemplateResultPacket)
    return packet.model_dump(mode="json", exclude_none=True)


def revoke(client, permission: str) -> None:
    assert client.permissions is not None
    client.permissions.discard(permission)


async def request(world: World, client, **packet) -> dict:
    world.transport.clear()
    await world.server._handle_message(
        client,
        json.dumps({"type": "item_template", "requestId": f"t-{id(packet)}", **packet}),
    )
    return result_of(world, client)


async def export(world: World, client, item_id: str) -> dict:
    return await request(world, client, action="export", itemId=item_id)


async def preview(world: World, client, text: str) -> dict:
    return await request(world, client, action="preview", text=text)


async def place(world: World, client, text: str, token: str | None = None) -> dict:
    """Confirm a preview, as the browser does: check the text, then send its token.

    Text the preview refuses is still sent, so import's own refusal is the result.
    """
    if token is None:
        token = (await preview(world, client, text)).get("previewToken")
    confirmed = {} if token is None else {"previewToken": token}
    return await request(world, client, action="import", text=text, **confirmed)


def score_game(world: World, owner) -> str:
    """A widget authored by `owner` with a counter, a sound and runtime state."""
    item = world.server.item_service.default_item(owner, "widget")
    item.title = "Score game"
    item.endX = item.x + 1
    item.params.update(
        description="Counts each use.",
        tags="game",
        useSound="sound:builtin-spin",
        useCooldownMs=2500,
        ruleVariables=validate_variables(
            [{"name": "score", "valueType": "number", "initial": 5, "shown": True}]
        ),
        rules=validate_rules(
            [
                {
                    "id": "count",
                    "when": {"kind": "used"},
                    "actions": [
                        {
                            "kind": "say",
                            "args": {"text": "Score {var:score}.", "who": "actor"},
                        },
                        {
                            "kind": "set_variable",
                            "args": {"name": "score", "operation": "add", "value": "1"},
                        },
                    ],
                    "authorId": owner.user_id,
                }
            ]
        ),
    )
    # Runtime state a template must never carry.
    item.ruleState = {
        "vars": {"score": 42},
        "once": {"someone": 1},
        # Where a playlist's Sequential or Shuffle order has reached.
        "useSound": {"source": "sound:mix", "mode": "sequential", "next": 1},
        "picks": {"count": {"0": {"source": "sound:mix", "mode": "shuffle"}}},
    }
    world.server.item_service.add_item(item)
    return item.id


EXPECTED_SCORE_GAME: dict[str, Any] = {
    "version": 1,
    "type": "widget",
    "label": "Score game",
    "title": "Score game",
    "params": {
        "description": "Counts each use.",
        "width": 2,
        "useSound": {"name": "Spin", "kind": "recording"},
        "useCooldownMs": 2500,
        "tags": "game",
        "ruleVariables": [
            {"name": "score", "valueType": "number", "initial": 5, "shown": True}
        ],
        "rules": [
            {
                "id": "count",
                "enabled": True,
                "when": {"kind": "used"},
                "conditions": [],
                "actions": [
                    {
                        "kind": "say",
                        "args": {
                            "text": "Score {var:score}.",
                            "who": "actor",
                            "where": "nearby",
                        },
                    },
                    {
                        "kind": "set_variable",
                        "args": {"name": "score", "operation": "add", "value": "1"},
                    },
                ],
                "cooldownMs": 0,
            }
        ],
    },
}


async def test_configured_widget_moves_to_a_fresh_world_as_another_account(
    make_world,
):
    source_world = make_world()
    alice = source_world.join("Alice", user_id="alice", x=20, y=20)
    exported = await export(source_world, alice, score_game(source_world, alice))
    assert exported["ok"], exported
    assert exported["message"] == "Template for Score game is ready."
    assert json.loads(exported["text"]) == EXPECTED_SCORE_GAME

    target = make_world()
    bob = target.join("Bob", user_id="bob", x=5, y=6, permissions=IMPORTER_PERMISSIONS)
    watcher = target.join("Watcher", user_id="watcher", x=6, y=6)
    before = dict(target.server.items)
    checked = await preview(target, bob, exported["text"])
    assert checked == {
        "type": "item_template_result",
        "requestId": checked["requestId"],
        "action": "preview",
        "ok": True,
        "message": (
            "Place Score game, a widget, at 5, 6, 0, Ground floor? "
            "It has 1 rule and 1 variable. Use sound will use the local recording Spin."
        ),
        "previewToken": checked["previewToken"],
    }
    assert target.server.items == before

    placed = await place(target, bob, exported["text"], checked["previewToken"])
    assert placed["ok"], placed
    assert (
        placed["message"] == "You placed Score game (widget) at 5, 6, 0, Ground floor."
    )
    item = target.server.items[placed["itemId"]]
    assert item.id not in source_world.server.items
    assert (item.x, item.y, item.z, item.endX) == (5, 6, 0, 6)
    assert (item.createdBy, item.updatedBy, item.version) == ("bob", "bob", 1)
    assert item.protection is None and item.definitionId is None
    assert item.ruleState == {}
    assert [rule["authorId"] for rule in item.params["rules"]] == ["bob"]
    assert item.params["useSound"] == "sound:builtin-spin"
    assert item.params["useCooldownMs"] == 2500
    assert [
        packet.message
        for packet in target.transport.packets_of_type(
            watcher, BroadcastChatMessagePacket
        )
    ] == ["Bob placed Score game (widget) at 5, 6, 0, Ground floor."]
    # Import runs no rule: nothing was said and the counter has its starting value.
    assert not target.transport.packets_of_type(bob, BroadcastChatMessagePacket)

    target.server.item_runtime.item_last_use_ms.clear()
    target.transport.clear()
    await target.server._handle_message(
        bob, json.dumps({"type": "item_use", "itemId": item.id})
    )
    await target.server.item_runtime.rules.settle()
    assert [
        packet.message
        for packet in target.transport.packets_of_type(bob, BroadcastChatMessagePacket)
    ] == ["Score 5."]
    assert item.ruleState["vars"]["score"] == 6


async def test_export_is_offered_only_to_people_who_may_share_the_item(world: World):
    alice = world.join("Alice", user_id="alice")
    viewer = world.join(
        "Viewer", user_id="viewer", permissions={"item.create", "item.edit.own"}
    )
    item_id = score_game(world, alice)

    async def offered(client) -> bool:
        world.transport.clear()
        await world.server._handle_message(
            client,
            json.dumps({"type": "item_actions", "requestId": "a", "itemId": item_id}),
        )
        projection = world.transport.last_packet_of_type(
            client, ItemActionsResultPacket
        ).items[item_id]
        return any(action.id == "export_template" for action in projection)

    assert await offered(alice)
    assert not await offered(viewer)
    refused = await export(world, viewer, item_id)
    assert refused == {
        "type": "item_template_result",
        "requestId": refused["requestId"],
        "action": "export",
        "ok": False,
        "message": "You do not have permission to edit this item.",
    }


async def test_export_refuses_locked_carried_and_rule_sharing_without_rights(
    world: World,
):
    alice = world.join("Alice", user_id="alice", permissions=set(IMPORTER_PERMISSIONS))
    issuer = world.join("Issuer", user_id="issuer")
    item = world.server.items[score_game(world, alice)]

    item.protection = ItemProtection(
        authorityId="issuer", authorityName="Issuer", duplicate=True
    )
    assert (await export(world, alice, item.id))["message"] == (
        "This item is protected from duplication."
    )
    assert (await export(world, issuer, item.id))["ok"]
    item.protection = None

    item.carrierId = issuer.id
    assert (await export(world, alice, item.id))["message"] == (
        "Item is carried by another user."
    )
    item.carrierId = None

    revoke(alice, "item.rules")
    assert (await export(world, alice, item.id))["message"] == (
        "You do not have permission to share item rules."
    )


async def test_export_names_dependencies_a_template_cannot_carry(world: World):
    alice = world.join("Alice", user_id="alice")
    item = world.server.items[score_game(world, alice)]
    world.server.sound_library.resources["door-bell"] = SoundResource(
        id="door-bell",
        name="Door bell",
        source="link",
        kind="recording",
        url="https://example.com/bell.ogg",
    )
    item.params["useSound"] = "sound:door-bell"
    item.params["rules"] = validate_rules(
        [
            {
                **item.params["rules"][0],
                "id": "rule-3fa9c1d2e4b7",
                "actions": [
                    *item.params["rules"][0]["actions"],
                    {"kind": "create_item", "args": {"source": item.id}},
                ],
            }
        ]
    )
    refused = await export(world, alice, item.id)
    assert refused["ok"] is False
    assert refused["message"] == (
        "Check these template dependencies. "
        "Rule 1, action 3, Create item, Source names a particular item. "
        "To share it, use the item selected by Choose, a tag or any item, "
        "or remove that part of the rule."
    )


async def test_import_rebinds_every_rule_author_and_requires_authoring_rights(
    world: World,
):
    bob = world.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    template = {
        **EXPECTED_SCORE_GAME,
        "params": {
            **EXPECTED_SCORE_GAME["params"],
            "rules": [
                {**rule, "authorId": "preset"}
                for rule in EXPECTED_SCORE_GAME["params"]["rules"]
            ],
        },
    }
    placed = await place(world, bob, json.dumps(template))
    assert placed["ok"], placed
    rules = world.server.items[placed["itemId"]].params["rules"]
    assert [rule["authorId"] for rule in rules] == ["bob"]

    revoke(bob, "item.rules")
    before = dict(world.server.items)
    for action in ("preview", "import"):
        refused = await request(world, bob, action=action, text=json.dumps(template))
        assert refused["message"] == (
            "You do not have permission to add item rules or variables."
        )
    plain = {"version": 1, "type": "widget", "title": "Plain", "params": {}}
    assert (await preview(world, bob, json.dumps(plain)))["ok"]

    revoke(bob, "item.edit.own")
    for draft in (json.dumps(plain), "not a template"):
        assert (await preview(world, bob, draft))["message"] == (
            "You need permission to edit your own items to import a template."
        )
    revoke(bob, "item.create")
    assert (await place(world, bob, json.dumps(plain)))["message"] == (
        "Not authorized to create items."
    )
    assert world.server.items == before


MALFORMED = [
    ("not json", "This isn't template text. Paste a whole exported template."),
    ("[1, 2]", "A template is one JSON object."),
    (
        '{"version": 1, "version": 1, "type": "widget", "title": "A", "params": {}}',
        "A template repeats the key version.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"useCooldownMs": NaN}}',
        "Templates hold only finite numbers.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"useCooldownMs": 1e999}}',
        "Templates hold only finite numbers.",
    ),
    ("[" * 5000 + "]" * 5000, "This template nests too deeply."),
    (
        '{"version": 2, "type": "widget", "title": "A", "params": {}}',
        "This grid reads template version 1.",
    ),
    (
        '{"version": true, "type": "widget", "title": "A", "params": {}}',
        "This grid reads template version 1.",
    ),
    (
        '{"version": 1, "type": "jukebox", "title": "A", "params": {}}',
        "Unknown item type jukebox.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {}, "owner": "x"}',
        "A template can't hold owner.",
    ),
    (
        '{"version": 1, "type": "widget", "title": " ", "params": {}}',
        "A template needs a title of 1 to 80 characters.",
    ),
    (
        '{"version": 1, "type": "whiteboard", "title": "A", "params": {"entries": []}}',
        "A whiteboard template can't set entries.",
    ),
    (
        '{"version": 1, "type": "piano", "title": "A", "params": {"songId": "x"}}',
        "A piano template can't set songId.",
    ),
    (
        '{"version": 1, "type": "radio_station", "title": "A", "params": {"nowPlaying": "x"}}',
        "A radio template can't set nowPlaying.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"useCooldownMs": -5}}',
        "Use cooldown ms: Keep the value within the current property limits.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"rules": '
        '[{"id": "r", "when": {"kind": "used"}, "actions": [{"kind": "launch"}]}]}}',
        "Rule 1, action 1 uses launch, which this grid doesn't have.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"rules": '
        '[{"id": "r", "when": {"kind": "used"}, "actions": '
        '[{"kind": "say", "args": {"text": "hi", "loud": true}}]}]}}',
        "Rule 1, action 1, Say can't set loud.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"rules": '
        '[{"id": "r", "when": {"kind": "used"}, "actions": [], "runs": 3}]}}',
        "Rule 1 can't hold runs.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"ruleVariables": '
        '[{"name": "n", "valueType": "number", "current": 3}]}}',
        "Variable n can't hold current.",
    ),
    (
        '{"version": 1, "type": "widget", "title": "A", "params": {"width": 0}}',
        "Item dimensions must be whole numbers between 1 and 1000.",
    ),
]


@pytest.mark.parametrize(
    ("text", "message"), MALFORMED, ids=[message for _, message in MALFORMED]
)
async def test_malformed_and_unsupported_templates_are_refused_cleanly(
    world: World, text: str, message: str
):
    bob = world.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    before = dict(world.server.items)
    for action in ("preview", "import"):
        refused = await request(world, bob, action=action, text=text)
        assert (refused["ok"], refused["message"]) == (False, message)
    assert world.server.items == before


async def test_oversized_template_is_refused_by_its_utf8_size(world: World):
    from app.protocol_models.items import MAX_TEMPLATE_BYTES

    bob = world.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    # Fewer characters than the limit, but more bytes.
    description = "é" * (MAX_TEMPLATE_BYTES // 2)
    text = json.dumps(
        {
            "version": 1,
            "type": "widget",
            "title": "A",
            "params": {"description": description},
        },
        ensure_ascii=False,
    )
    assert len(text) < MAX_TEMPLATE_BYTES < len(text.encode())
    refused = await preview(world, bob, text)
    assert refused["message"] == "This template is larger than the 64 KB limit."


async def test_import_refuses_item_links_and_library_sounds_even_when_ids_match(
    world: World,
):
    bob = world.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    existing = world.server.items[score_game(world, bob)]
    world.server.sound_library.resources["door-bell"] = SoundResource(
        id="door-bell",
        name="Door bell",
        source="upload",
        kind="recording",
        blob="0" * 64,
        mime="audio/ogg",
    )
    template = json.loads(json.dumps(EXPECTED_SCORE_GAME))
    template["params"]["useSound"] = "sound:door-bell"
    template["params"]["rules"][0]["actions"].append(
        {"kind": "play_sound", "args": {"sound": "https://example.com/x.ogg"}}
    )
    template["params"]["rules"][0]["actions"].append(
        {"kind": "create_item", "args": {"source": existing.id}}
    )
    before = dict(world.server.items)
    refused = await preview(world, bob, json.dumps(template))
    assert refused["message"] == (
        "Check these template dependencies. "
        "Use sound needs a sound name and kind instead of a library ID. "
        "Rule 1, action 3, Play sound, Sound cannot use a web or stream URL. "
        "Rule 1, action 4, Create item, Source names a particular item. "
        "Leave that setting empty to choose an item after placing."
    )
    assert world.server.items == before


async def test_preview_warns_about_fixed_destinations_and_import_keeps_them(
    world: World,
):
    bob = world.join("Bob", user_id="bob", x=3, y=4, permissions=IMPORTER_PERMISSIONS)
    template = {
        "version": 1,
        "type": "widget",
        "label": "Home portal",
        "title": "Portal",
        "params": {
            "rules": [
                {
                    "id": "rule-3fa9c1d2e4b7",
                    "when": {"kind": "used"},
                    "actions": [
                        {"kind": "teleport", "args": {"destination": "10, 5, 0"}}
                    ],
                }
            ]
        },
    }
    checked = await preview(world, bob, json.dumps(template))
    assert checked["message"] == (
        "Template Home portal. Place Portal, a widget, at 3, 4, 0, Ground floor? It has 1 rule and no variables. "
        "Rule 1, action 1, Teleport, goes to 10, 5, 0, a fixed position in this grid."
    )
    placed = await place(world, bob, json.dumps(template))
    rule = world.server.items[placed["itemId"]].params["rules"][0]
    assert rule["actions"][0]["args"]["destination"] == "10, 5, 0"


async def test_import_revalidates_placement_quota_and_footprint_at_commit(
    world: World,
):
    bob = world.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    text = json.dumps(EXPECTED_SCORE_GAME)
    token = (await preview(world, bob, text))["previewToken"]

    world.server.item_runtime.host.max_items_per_user = 0
    assert (await place(world, bob, text, token))["message"] == (
        "You already own the maximum of 0 items. Delete one before placing another."
    )
    world.server.item_runtime.host.max_items_per_user = 100

    # The template is two squares wide; the ground floor ends at x 40.
    bob.x = 40
    assert (await place(world, bob, text, token))["message"] == (
        "The item footprint does not fit at this position."
    )


def test_every_built_in_preset_is_a_valid_template(world: World):
    from app.item_presets import ITEM_PRESETS
    from app.item_templates import parse_template

    for preset in ITEM_PRESETS.values():
        template = parse_template(
            json.dumps(
                {
                    "version": 1,
                    "type": preset["type"],
                    "label": preset["label"],
                    "title": preset["title"],
                    "params": preset["params"],
                }
            ),
            world.server.sound_library,
        )
        assert template.title == preset["title"]


async def test_exports_of_each_preset_import_with_the_same_authored_values(
    make_world,
):
    from app.item_presets import ITEM_PRESETS

    source = make_world()
    target = make_world()
    alice = source.join("Alice", user_id="alice")
    bob = target.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    for preset_id, preset in ITEM_PRESETS.items():
        await source.server._handle_message(
            alice,
            json.dumps(
                {"type": "item_add", "itemType": preset["type"], "preset": preset_id}
            ),
        )
        original = next(
            item
            for item in source.server.items.values()
            if item.title == preset["title"]
        )
        exported = await export(source, alice, original.id)
        assert exported["ok"], (preset_id, exported)
        placed = await place(target, bob, exported["text"])
        assert placed["ok"], (preset_id, placed)
        copy = target.server.items[placed["itemId"]]
        assert copy.title == original.title

        def authored(params: dict) -> dict:
            return {
                **params,
                "rules": [
                    {k: v for k, v in rule.items() if k != "authorId"}
                    for rule in params.get("rules", [])
                ],
            }

        assert authored(copy.params) == authored(original.params), preset_id
        assert all(rule["authorId"] == "bob" for rule in copy.params["rules"])


async def test_type_settings_travel_but_local_content_and_default_rule_authors_do_not(
    make_world,
):
    source, target = make_world(), make_world()
    alice, bob = source.join("Alice"), target.join("Bob", user_id="bob")
    runtime = source.server.item_runtime
    for kind, local in (
        ("piano", {"songId": "private-recording"}),
        ("whiteboard", {"entries": [{"id": "1", "text": "private-note"}]}),
        (
            "radio_station",
            {"stationName": "private-station", "nowPlaying": "private-song"},
        ),
    ):
        item = runtime.prepare_authored_item(alice, kind)
        source.server.item_service.add_item(item)
        item.params.update(local)
        if kind == "piano":
            for key, value in (
                ("instrument", "guitar"),
                ("attack", 88),
                ("octave", -1),
            ):
                runtime.apply_field(
                    item, key, value, (alice.user_id, "Alice"), editor=alice
                )
        text = (await export(source, alice, item.id))["text"]
        assert "private-" not in text
        copy = target.server.items[(await place(target, bob, text))["itemId"]]
        if kind == "piano":
            assert [copy.params[k] for k in ("instrument", "attack", "octave")] == [
                "guitar",
                88,
                -1,
            ]
        if kind == "radio_station":
            assert [rule["authorId"] for rule in copy.params["rules"]] == ["bob"]


def on_use(action: dict) -> dict:
    return {"rules": [{"id": "run", "when": {"kind": "used"}, "actions": [action]}]}


@pytest.mark.parametrize(
    "params",
    [
        {"emitEffects": [{"effect": "unknown"}]},
        {"emitEffects": [{"effect": "echo"}] * 13},
        {"enabled": "maybe"},
        {"ruleVariables": [{"name": "score", "valueType": "number", "min": "oops"}]},
        {"ruleVariables": [{"name": "score", "valueType": "number", "max": 10**400}]},
        {"rules": [{"id": "run", "enabled": "false", "when": {"kind": "used"}}]},
        on_use({"kind": "go_to", "args": {"target": "absent"}}),
        on_use({"kind": "create_item", "args": {"source": "other"}}),
        on_use({"kind": "say", "args": {"text": "{var:unknown}"}}),
        on_use({"kind": "set_variable", "args": {"name": "missing"}}),
        on_use({"kind": "play_sound", "args": {"sound": "sounds/missing.ogg"}}),
        on_use(
            {
                "kind": "say",
                "conditions": [
                    {"kind": "holding", "args": {"match": "source", "source": "other"}}
                ],
            }
        ),
    ],
)
async def test_import_cannot_publish_malformed_settings_or_broken_rules(
    world: World, params
):
    bob = world.join("Bob")
    before = dict(world.server.items)
    refused = await place(
        world,
        bob,
        json.dumps({"version": 1, "type": "widget", "title": "Test", "params": params}),
    )
    assert refused["ok"] is False and refused["message"]
    assert world.server.items == before


async def test_radio_import_cannot_bypass_authoring_by_omitting_or_clearing_rules(
    world: World,
):
    bob = world.join("Bob", permissions={"item.create", "item.edit.own"})
    params: dict
    for params in ({}, {"rules": []}):
        refused = await place(
            world,
            bob,
            json.dumps(
                {
                    "version": 1,
                    "type": "radio_station",
                    "title": "Radio",
                    "params": params,
                }
            ),
        )
        assert not refused["ok"]
        assert refused["message"] == (
            "A radio includes built-in rules. You need permission to write rules to import it."
        )


async def test_import_preserves_stackable_setting_but_not_quantity(world: World):
    actor = world.join("Owner")
    item = world.server.item_runtime.prepare_authored_item(actor, "widget")
    item.stackable = True
    item.quantity = 12
    world.server.item_service.add_item(item)
    text = (await export(world, actor, item.id))["text"]
    copy = world.server.items[(await place(world, actor, text))["itemId"]]
    assert (copy.stackable, copy.quantity) == (True, 1)


async def test_inactive_item_references_do_not_travel_or_change_the_source(
    world: World,
):
    actor = world.join("Builder")
    original = world.server.items[score_game(world, actor)]
    rule = original.params["rules"][0]
    rule["actions"] = [
        {
            "kind": "create_item",
            "args": {"source_from": "selected", "source": "old-source-id"},
        }
    ]
    original.params["rules"] = validate_rules([rule])
    text = (await export(world, actor, original.id))["text"]
    assert "old-source-id" not in text
    assert (
        original.params["rules"][0]["actions"][0]["args"]["source"] == "old-source-id"
    )
    copy = world.server.items[(await place(world, actor, text))["itemId"]]
    args = copy.params["rules"][0]["actions"][0]["args"]
    assert args["source_from"] == "selected" and args["source"] == ""


@pytest.mark.parametrize("kind", ["list", "choose", "pick_random"])
@pytest.mark.parametrize(
    "text",
    ["North, South,\nEast, West", '"North\nWest", South', '"North\rWest", South'],
)
async def test_malformed_choices_refused_before_placement(world: World, kind, text):
    actor = world.join("Builder")
    if kind == "list":
        params = {
            "ruleVariables": [{"name": "way", "valueType": "list", "options": text}]
        }
    else:
        params = on_use({"kind": kind, "args": {"choices": text}})
    draft = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, actor, draft)
        assert not result["ok"]
        assert "Write choices on one line, separated by commas." in result["message"]
    assert not world.server.items


async def test_malformed_choices_supplied_at_runtime_do_not_interrupt_play(
    world: World,
):
    from .test_item_presets import use

    actor = world.join("Builder")
    params = on_use({"kind": "choose", "args": {"choices": "{var:options}"}})
    params["ruleVariables"] = [
        {"name": "options", "valueType": "text", "initial": "a, b,\nc"}
    ]
    draft = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    item_id = (await place(world, actor, draft))["itemId"]
    assert await use(world, actor, item_id) == ["There are no eligible choices."]


@pytest.mark.parametrize("quantity", ["0", "1.5", "1000000001"])
async def test_consume_quantity_cannot_be_clamped_on_import(world: World, quantity):
    actor = world.join("Builder")
    params = on_use(
        {"kind": "consume_item", "args": {"match": "any", "quantity": quantity}}
    )
    draft = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, actor, draft)
        assert not result["ok"]
        assert "Rule 1, action 1, Consume item, Quantity" in result["message"]
    assert not world.server.items


async def test_import_offer_requires_edit_rights_and_tracks_role_changes(world: World):
    from app.models import AuthPermissionsPacket

    server = world.server
    auth = server.auth_service
    auth.create_role("maker")
    auth.set_role_permission("maker", "item.create", True)
    account = auth.register("maker", "password99", role="maker").user
    actor = world.join(
        "Maker",
        user_id=account.id,
        role=account.role,
        permissions=set(account.permissions),
    )
    welcome = server._build_ui_definitions(actor)
    assert welcome["commandAccess"]["addItem"] is True
    assert "itemTemplateImport" not in welcome
    draft = json.dumps({"version": 1, "type": "widget", "title": "Game", "params": {}})
    for key in ("item.edit.own", "item.edit.any"):
        auth.set_role_permission("maker", key, True)
        await server._send_auth_permissions(actor)
        update = world.transport.last_packet_of_type(actor, AuthPermissionsPacket)
        assert (
            update.itemTemplateImport
            and update.itemTemplateImport["label"] == "Import template"
        )
        assert (await preview(world, actor, draft))["ok"]
        auth.set_role_permission("maker", key, False)
        await server._send_auth_permissions(actor)
        assert (
            world.transport.last_packet_of_type(
                actor, AuthPermissionsPacket
            ).itemTemplateImport
            is None
        )
        for send in (preview, place):
            refused = await send(world, actor, draft)
            assert not refused["ok"]
            assert refused["message"] == (
                "You need permission to edit your own items to import a template."
            )
        assert not server.items


async def test_validation_uses_the_rule_number_shown_in_the_editor(world: World):
    actor = world.join("Builder")
    malformed = {"id": "{choice}", "when": {"kind": "used"}, "extra": True}
    refused = await place(
        world,
        actor,
        json.dumps({**EXPECTED_SCORE_GAME, "params": {"rules": [malformed]}}),
    )
    assert refused["message"] == "Rule 1 can't hold extra."


async def test_rule_id_cannot_overlap_action_memory(world: World):
    actor = world.join("Builder")
    params = on_use({"kind": "say"})
    params["rules"][0]["id"] = "win#0"
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    refused = await place(world, actor, text)
    assert not refused["ok"]
    assert refused["message"] == "Rule 1 has a reserved # in its id."


async def test_numeric_fields_need_recognized_placeholders(world: World):
    actor = world.join("Builder")
    params = on_use({"kind": "roll", "args": {"sides": "{RESULT}"}})
    template = {**EXPECTED_SCORE_GAME, "params": params}
    assert (await preview(world, actor, json.dumps(template)))["ok"]
    params["rules"][0]["actions"][0]["args"]["sides"] = "{missing}"
    refused = await place(world, actor, json.dumps(template))
    assert not refused["ok"]
    assert refused["message"] == (
        "Rule 1, action 1, Random number, has an unknown numeric placeholder {missing}."
    )


async def test_teleport_starting_coordinates_match_rule_number_format(world: World):
    from app.models import TeleportTransitionPacket
    from .test_item_presets import use

    actor = world.join("Builder")
    params = on_use({"kind": "teleport", "args": {"destination": "{var:x}, 5, 0"}})
    params["ruleVariables"] = [{"name": "x", "valueType": "number", "initial": 12.0}]
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    assert (
        "Its starting coordinates are 12, 5, 0."
        in (await preview(world, actor, text))["message"]
    )
    await use(world, actor, (await place(world, actor, text))["itemId"])
    transition = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    assert (transition.x, transition.y, transition.z) == (12, 5, 0)


async def test_large_preview_counts_remaining_teleports_and_still_checks_them(
    world: World,
):
    actor = world.join("Builder")
    rules: list[dict] = [
        {
            "id": str(i),
            "when": {"kind": "used"},
            "actions": [{"kind": "teleport"}] * 500,
        }
        for i in range(6)
    ]
    data = {**EXPECTED_SCORE_GAME, "params": {"rules": rules}}
    checked = await preview(world, actor, json.dumps(data, separators=(",", ":")))
    assert checked["ok"], checked
    assert len(checked["message"]) < 2000
    assert checked["message"].endswith(
        "2994 more teleport actions. Review the template text before placing it."
    )
    rules[-1]["actions"][-1] = {"kind": "teleport", "args": {"destination": "broken"}}
    refused = await place(world, actor, json.dumps(data, separators=(",", ":")))
    assert not refused["ok"] and "Rule 6, action 500, Teleport" in refused["message"]


async def test_linked_switch_exports_its_authored_state_only_for_definition_editors(
    world: World,
):
    from app.item_definitions import ItemDefinition
    from .test_item_presets import add, use

    owner = world.join("Owner", user_id="owner")
    user = world.join("Other", user_id="other", permissions=IMPORTER_PERMISSIONS)
    service = world.server.item_service
    switch = world.server.items[(await add(world, owner, "widget", "switch")).itemId]
    definition = ItemDefinition.from_item(switch)
    service.attach_definition(switch, definition)
    await use(world, owner, switch.id)
    assert switch.params["enabled"] is False

    text = (await export(world, owner, switch.id))["text"]
    imported = world.server.items[(await place(world, user, text))["itemId"]]
    assert imported.definitionId is None and imported.params["enabled"] is True
    assert switch.params["enabled"] is False

    service.attach_definition(imported, definition)
    assert "export_template" not in [
        a.id for a in world.server.item_runtime.available_actions(user, imported)
    ]
    assert (await export(world, user, imported.id))[
        "message"
    ] == "Detach this item before exporting its shared properties."


async def test_runtime_teleport_uses_the_value_set_by_the_rule(world: World):
    from app.models import TeleportTransitionPacket
    from .test_item_presets import use

    actor = world.join("Builder")
    params = on_use({"kind": "teleport", "args": {"destination": "{var:goal}"}})
    params["ruleVariables"] = [{"name": "goal", "valueType": "text", "initial": ""}]
    params["rules"][0]["actions"].insert(
        0, {"kind": "set_variable", "args": {"name": "goal", "value": "12, 3, 0"}}
    )
    data = {**EXPECTED_SCORE_GAME, "params": params}
    checked = await preview(world, actor, json.dumps(data))
    assert (
        checked["ok"]
        and "uses a destination calculated at run time" in checked["message"]
    )
    item_id = (await place(world, actor, json.dumps(data)))["itemId"]
    assert (await export(world, actor, item_id))["ok"]
    params["ruleVariables"][0]["initial"] = "1, 2, 0"
    message = (await preview(world, actor, json.dumps(data)))["message"]
    assert (
        "calculated at run time" in message
        and "1, 2, 0" in message
        and "fixed position" not in message
    )
    await use(world, actor, item_id)
    transition = world.transport.last_packet_of_type(actor, TeleportTransitionPacket)
    assert (transition.x, transition.y, transition.z) == (12, 3, 0)


async def test_preview_reports_all_destinations_and_locates_bad_ones(world: World):
    actor = world.join("Builder")
    actions: list[dict] = [
        {"kind": "teleport", "args": {"destination": f"{i}, 5, 0"}} for i in range(1, 7)
    ]
    template = {
        **EXPECTED_SCORE_GAME,
        "params": {
            "rules": [{"id": "portal", "when": {"kind": "used"}, "actions": actions}]
        },
    }
    assert (
        "action 6, Teleport, goes to 6, 5, 0"
        in (await preview(world, actor, json.dumps(template)))["message"]
    )
    for invalid in ("abc", "{bad", "{unknown}"):
        actions[5]["args"]["destination"] = invalid
        failed = await place(world, actor, json.dumps(template))
        assert not failed["ok"] and "Rule 1, action 6, Teleport" in failed["message"]


@pytest.mark.parametrize("kind", ["whiteboard", "radio_station"])
async def test_switch_target_must_be_editable_for_this_type(world: World, kind):
    actor = world.join("Builder")
    template = {
        **EXPECTED_SCORE_GAME,
        "type": kind,
        "params": on_use(
            {"kind": "switch_setting", "args": {"setting": "directional"}}
        ),
    }
    assert (await place(world, actor, json.dumps(template)))[
        "message"
    ] == "Rule 1, action 1, Switch setting, needs an on/off setting on this item."


async def test_inactive_rule_fields_cannot_invalidate_a_portable_item(world: World):
    actor = world.join("Builder")
    item = world.server.item_service.default_item(actor, "widget")
    item.params["ruleVariables"] = validate_variables(
        [{"name": "choice", "valueType": "list", "options": ["red", "blue"]}]
    )
    params = on_use(
        {
            "kind": "set_variable",
            "args": {"name": "choice", "operation": "next", "value": "{var:deleted}"},
        }
    )
    item.params["rules"] = validate_rules(params["rules"])
    world.server.item_service.add_item(item)
    result = await export(world, actor, item.id)
    assert result["ok"] and "deleted" not in result["text"]
    assert (await place(world, actor, result["text"]))["ok"]


async def test_invalid_template_envelope_refuses_without_logging_draft(
    world: World, caplog
):
    actor = world.join("Builder")
    await world.server._handle_message(
        actor,
        json.dumps(
            {
                "type": "item_template",
                "action": "import",
                "requestId": "too-big",
                "text": "private-draft-" + "x" * 70000,
            }
        ),
    )
    assert "private-draft" not in caplog.text
    assert result_of(world, actor) == {
        "type": "item_template_result",
        "requestId": "too-big",
        "action": "import",
        "ok": False,
        "message": "This template is larger than the 64 KB limit.",
    }
    assert not world.server.items


async def test_documented_hi_lo_example_can_be_shared_and_played(
    world: World, monkeypatch
):
    from pathlib import Path
    from .test_rule_prompts import start, reply, view
    from .test_item_rules import chat

    actor = world.join("Builder")
    text = (Path(__file__).parents[2] / "docs/examples/hi-lo.json").read_text(
        encoding="utf-8"
    )
    placed = await place(world, actor, text)
    assert placed["ok"], placed["message"]
    item = world.server.items[placed["itemId"]]
    exported = await export(world, actor, item.id)
    assert exported["ok"], exported["message"]
    assert json.loads(exported["text"])["title"] == "Hi-Lo"
    question = await start(world, actor, item)
    assert [row.label for row in view(question).rows] == ["Low", "High"]
    monkeypatch.setattr(
        "app.item_rules.kinds.actions.random.randint", lambda low, high: 6
    )
    await reply(world, actor, item, question, view(question).rows[1].action)
    assert chat(world, actor) == ["6. You win!"]


async def test_library_sounds_use_only_a_unique_name_and_kind_across_grids(make_world):
    source, target = make_world(), make_world()
    alice, bob = source.join("Alice"), target.join("Bob")
    item = source.server.items[score_game(source, alice)]
    item.params["useSound"] = "sound:bell"
    item.params["rules"][0]["actions"].append(
        {"kind": "play_sound", "args": {"sound": "sound:bell"}}
    )
    bell = SoundResource(
        id="bell",
        name="Door bell",
        kind="recording",
        source="link",
        url="https://example.org/a.ogg",
    )
    source.server.sound_library.resources["bell"] = bell
    text = (await export(source, alice, item.id))["text"]
    assert "sound:bell" not in text and "https:" not in text
    params = json.loads(text)["params"]
    assert (
        params["useSound"]
        == params["rules"][0]["actions"][2]["args"]["sound"]
        == {"name": "Door bell", "kind": "recording"}
    )
    assert item.params["useSound"] == "sound:bell"
    library = target.server.sound_library
    library.resources["bell"] = bell.model_copy(update={"name": "Unrelated"})
    library.resources["stream"] = bell.model_copy(
        update={"id": "stream", "kind": "stream"}
    )
    for state in ("missing", "unique", "ambiguous", "unavailable"):
        if state == "unique":
            library.resources["other"] = bell.model_copy(update={"id": "other"})
        elif state == "ambiguous":
            library.resources["duplicate"] = bell.model_copy(update={"id": "duplicate"})
        elif state == "unavailable":
            del library.resources["duplicate"]
            library.resources["other"] = bell.model_copy(
                update={"id": "other", "blob": "0" * 64, "source": "upload"}
            )
        message = (await preview(target, bob, text))["message"]
        assert (
            "Use sound" in message and "Rule 1, action 3, Play sound, Sound" in message
        )
        assert (
            "will use the local recording Door bell"
            if state == "unique"
            else "without the recording Door bell"
        ) in message
        copy = target.server.items[(await place(target, bob, text))["itemId"]]
        expected = "sound:other" if state == "unique" else ""
        assert (
            copy.params["useSound"]
            == copy.params["rules"][0]["actions"][2]["args"]["sound"]
            == expected
        )


async def test_local_ambiance_is_never_resolved_by_id_or_treated_as_a_shipped_path(
    make_world, tmp_path
):
    def grid(ext):
        directory = tmp_path / ext
        directory.mkdir()
        (directory / ("acme." + ext)).touch()
        return make_world(ambiance_sounds_dir=directory)

    source, target = grid("ogg"), grid("mp3")
    alice, bob = source.join("Alice"), target.join("Bob")
    item = source.server.items[score_game(source, alice)]
    item.params["useSound"] = "sound:builtin-ambiance-acme"
    text = (await export(source, alice, item.id))["text"]
    assert json.loads(text)["params"]["useSound"] == {
        "name": "Acme",
        "kind": "recording",
    }
    assert (
        "will use the local recording Acme"
        in (await preview(target, bob, text))["message"]
    )
    target.server.sound_library.builtins["builtin-ambiance-acme"].name = "Other"
    assert "without the recording Acme" in (await preview(target, bob, text))["message"]
    copy = target.server.items[(await place(target, bob, text))["itemId"]]
    assert copy.params["useSound"] == ""
    for invalid in (
        "sound:builtin-ambiance-acme",
        "/sounds/ambiances/acme.mp3",
        "sound:builtin-spin",
        {"id": "bell", "name": "Acme", "kind": "recording"},
        {"name": "Acme", "kind": []},
        {"name": "", "kind": "playlist"},
    ):
        draft = json.dumps({**EXPECTED_SCORE_GAME, "params": {"useSound": invalid}})
        assert not (await place(target, bob, draft))["ok"]


async def test_sound_descriptions_apply_to_continuous_fields_and_refuse_raw_streams(
    world: World,
):
    user = world.join("Builder")
    station = world.server.item_service.default_item(user, "radio_station")
    world.server.item_service.add_item(station)
    address = "https://example.org/radio.mp3"
    station.params["emitSound"] = address
    draft = json.dumps(
        {
            "version": 1,
            "type": "radio_station",
            "title": "Station",
            "params": {"emitSound": address},
        }
    )
    for failure in (
        await export(world, user, station.id),
        await preview(world, user, draft),
    ):
        assert (
            not failure["ok"]
            and "Emitted sound cannot use a web or stream URL." in failure["message"]
        )
    world.server.sound_library.resources["radio"] = SoundResource(
        id="radio", name="Station", kind="stream", source="link", url=address
    )
    station.params["emitSound"] = "sound:radio"
    text = (await export(world, user, station.id))["text"]
    assert json.loads(text)["params"]["emitSound"] == {
        "name": "Station",
        "kind": "stream",
    }
    assert (
        "Emitted sound will use the local stream Station"
        in (await preview(world, user, text))["message"]
    )
    # A playlist of streams can be emitted but has no recording for a use sound.
    world.server.sound_library.save_playlist(None, "Stations", ["radio"])
    stations = {"name": "Stations", "kind": "playlist"}
    draft = json.dumps(
        {
            **EXPECTED_SCORE_GAME,
            "params": {"emitSound": stations, "useSound": stations},
        }
    )
    message = (await preview(world, user, draft))["message"]
    assert "Emitted sound will use the local playlist Stations." in message
    assert (
        "Use sound has no unique available match. "
        "Importing without the playlist Stations."
    ) in message
    # A use sound cannot be a live stream, here as in its picker.
    one_shot = {"useSound": {"name": "Station", "kind": "stream"}}
    draft = json.dumps({**EXPECTED_SCORE_GAME, "params": one_shot})
    assert (
        "Use sound has no unique available match. Importing without the stream Station."
        in (await preview(world, user, draft))["message"]
    )
    del world.server.sound_library.resources["radio"]
    copy = world.server.items[(await place(world, user, text))["itemId"]]
    assert not copy.params.get("emitSound")


@pytest.mark.parametrize(
    "kind,args,label",
    [
        ("ask", {"answer": "number", "minimum": 10, "maximum": 1}, "Ask"),
        ("roll", {"minimum": "10", "sides": "1"}, "Random number"),
        ("ask", {"answer": "text", "min_length": 10, "max_length": 1}, "Ask"),
    ],
)
async def test_invalid_literal_limits_identify_the_action(
    world: World, kind, args, label
):
    user = world.join("Builder")
    params = on_use({"kind": "say"})
    params["rules"].append(
        {
            "id": "other",
            "when": {"kind": "used"},
            "actions": [{"kind": "say"}, {"kind": kind, "args": args}],
        }
    )
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, user, text)
        assert not result["ok"]
        assert f"Rule 2, action 2, {label}," in result["message"]
        assert ("Shortest" if "min_length" in args else "Minimum") in result["message"]
    assert not world.server.items


async def test_limits_allow_variables_hidden_bounds_and_equal_limits(world: World):
    user = world.join("Builder")
    for part in [
        {"kind": "roll", "args": {"minimum": "{result}", "sides": 1}},
        {"kind": "ask", "args": {"answer": "number", "minimum": 1, "maximum": 1}},
        {"kind": "ask", "args": {"answer": "text", "minimum": 10, "maximum": 1}},
    ]:
        assert (
            await preview(
                world, user, json.dumps({**EXPECTED_SCORE_GAME, "params": on_use(part)})
            )
        )["ok"]


@pytest.mark.parametrize(
    "choices",
    [
        ["North\nWest", "South"],
        ["North\rWest", "South"],
        '"North\nWest", South',
        ["   "],
        ["North", " West "],
        [str(i) * 60 for i in range(18)],
    ],
)
async def test_imported_variable_choices_must_survive_the_editor(world: World, choices):
    user = world.join("Builder")
    params = {
        "ruleVariables": [{"name": "way", "valueType": "list", "options": choices}]
    }
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, user, text)
        assert not result["ok"] and "Variable way, Choices" in result["message"]


async def test_invalid_input_feedback_is_short_and_locates_the_field(world: World):
    user = world.join("Builder")
    for extra in ({"type": {"a": 1}}, {"x" * 5000: 0}, {"type": "y" * 5000}):
        result = await preview(
            world, user, json.dumps({**EXPECTED_SCORE_GAME, **extra})
        )
        assert not result["ok"] and len(result["message"]) < 140
        assert "{'a': 1}" not in result["message"]
    params = on_use({"kind": "consume_item", "args": {"quantity": "bad"}})
    result = await preview(
        world, user, json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    )
    assert "Rule 1, action 1, Consume item, Quantity" in result["message"]


async def test_preview_accounts_for_unmatched_sounds_beyond_the_spoken_list(
    world: World,
):
    user = world.join("Builder")
    params = on_use({"kind": "say"})
    params["rules"][0]["actions"] = [
        {"kind": "play_sound", "args": {"sound": {"name": name, "kind": "recording"}}}
        for name in ["Spin"] * 6 + ["Missing", "Also missing"]
    ]
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    result = await preview(world, user, text)
    assert result["ok"]
    assert result["message"].count("will use the local recording Spin") == 5
    assert "3 more sound references. 1 matched, 2 omitted." in result["message"]


@pytest.mark.parametrize(
    "bounds,message",
    [
        ({"min": 10, "max": 5, "initial": 7}, "Minimum is above Maximum"),
        ({"min": 1, "max": 3, "initial": 4}, "Starting value"),
        ({"min": "bad"}, "Minimum"),
    ],
)
async def test_variable_refusal_identifies_the_name_and_field(
    world: World, bounds, message
):
    actor = world.join("Builder")
    params = {
        "ruleVariables": [
            {"name": "greeting", "valueType": "text"},
            {"name": "score", "valueType": "number", **bounds},
        ]
    }
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, actor, text)
        assert not result["ok"]
        assert f"Variable score, {message}" in result["message"]
    assert not world.server.items


async def test_shipped_paths_travel_in_item_fields_but_not_in_play_sound(make_world):
    source, target = make_world(), make_world()
    owner = source.join("Owner")
    recipient = target.join("Recipient")
    item = source.server.items[score_game(source, owner)]
    item.params.update(
        useSound="sounds/item_pickup.ogg", emitSound="/sounds/ambiances/city.ogg"
    )
    text = (await export(source, owner, item.id))["text"]
    copy = target.server.items[(await place(target, recipient, text))["itemId"]]
    assert copy.params["useSound"] == "sounds/item_pickup.ogg"
    assert copy.params["emitSound"] == "sounds/ambiances/city.ogg"

    # A rule plays library sounds only, so a path there would never play.
    item.params["rules"][0]["actions"] = [
        {"kind": "play_sound", "args": {"sound": "/sounds/notify.ogg"}}
    ]
    refusal = (
        "Check these template dependencies. Rule 1, action 1, Play sound, Sound "
        "needs a library sound, {result} or a declared variable."
    )
    assert (await export(source, owner, item.id))["message"] == refusal
    draft = json.loads(text)
    draft["params"]["rules"][0]["actions"][0] = {
        "kind": "play_sound",
        "args": {"sound": "sounds/notify.ogg"},
    }
    assert (await preview(target, recipient, json.dumps(draft)))["message"] == refusal


async def test_preview_bounds_spoken_library_names_without_changing_the_match(
    world: World,
):
    user = world.join("Builder")
    name = "Bell.\n" + "a" * 80
    world.server.sound_library.resources["bell"] = SoundResource(
        id="bell",
        name=name,
        kind="recording",
        source="link",
        url="https://example.org/bell.ogg",
    )
    params = {"useSound": {"name": name, "kind": "recording"}}
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    message = (await preview(world, user, text))["message"]
    assert message.endswith("will use the local recording Bell. " + "a" * 54 + "….")
    copy = world.server.items[(await place(world, user, text))["itemId"]]
    assert copy.params["useSound"] == "sound:bell"


async def test_long_rule_sound_path_refusal_identifies_the_action(world: World):
    user = world.join("Builder")
    params = on_use({"kind": "play_sound", "args": {"sound": "/sounds/" + "a" * 2050}})
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, user, text)
        assert not result["ok"]
        assert (
            "Rule 1, action 1, Play sound, Sound. Enter text within the property length limit."
            in result["message"]
        )


STALE_PREVIEW = (
    "This template's preview is out of date. Check it again before placing it."
)


async def test_confirming_after_the_sound_library_changes_needs_a_fresh_preview(
    world: World,
):
    bob = world.join("Bob", user_id="bob", permissions=IMPORTER_PERMISSIONS)
    library = world.server.sound_library
    bell = SoundResource(
        id="bell",
        name="Door bell",
        kind="recording",
        source="link",
        url="https://example.org/bell.ogg",
    )
    params = {"useSound": {"name": "Door bell", "kind": "recording"}}
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})

    missing = await preview(world, bob, text)
    assert "Importing without the recording Door bell." in missing["message"]
    # Another builder adds the sound while the confirmation is open.
    library.resources["bell"] = bell
    refused = await place(world, bob, text, missing["previewToken"])
    assert (refused["ok"], refused["message"]) == (False, STALE_PREVIEW)
    assert not world.server.items

    matched = await preview(world, bob, text)
    assert "Use sound will use the local recording Door bell." in matched["message"]
    # The same name now belongs to a different recording.
    del library.resources["bell"]
    library.resources["chime"] = bell.model_copy(update={"id": "chime"})
    refused = await place(world, bob, text, matched["previewToken"])
    assert (refused["ok"], refused["message"]) == (False, STALE_PREVIEW)
    assert not world.server.items

    current = await preview(world, bob, text)
    assert current["message"] == matched["message"]
    placed = await place(world, bob, text, current["previewToken"])
    assert placed["ok"], placed
    assert world.server.items[placed["itemId"]].params["useSound"] == "sound:chime"


async def test_import_places_only_what_its_own_preview_described(world: World):
    bob = world.join("Bob", user_id="bob", x=5, y=6, permissions=IMPORTER_PERMISSIONS)
    text = json.dumps(EXPECTED_SCORE_GAME)
    other = json.dumps({**EXPECTED_SCORE_GAME, "title": "Other game"})
    checked = await preview(world, bob, text)

    # A direct request needs the token from a preview of the same text.
    for packet in (
        {"text": text},
        {"text": text, "previewToken": "0" * 64},
        {"text": other, "previewToken": checked["previewToken"]},
    ):
        refused = await request(world, bob, action="import", **packet)
        assert (refused["ok"], refused["message"]) == (False, STALE_PREVIEW)
    # Bob is carried elsewhere before answering, so the preview names the wrong square.
    bob.x = 9
    refused = await place(world, bob, text, checked["previewToken"])
    assert (refused["ok"], refused["message"]) == (False, STALE_PREVIEW)
    assert not world.server.items

    bob.x = 5
    # Another session on the same square cannot confirm what Bob previewed.
    carol = world.join("Carol", user_id="carol", x=5, y=6)
    refused = await place(world, carol, text, checked["previewToken"])
    assert (refused["ok"], refused["message"]) == (False, STALE_PREVIEW)
    assert not world.server.items

    placed = await place(world, bob, text, checked["previewToken"])
    assert (
        placed["message"] == "You placed Score game (widget) at 5, 6, 0, Ground floor."
    )


async def test_unset_item_link_travels_for_the_new_owner_to_choose(world: World):
    alice = world.join("Alice", user_id="alice")
    item = world.server.items[score_game(world, alice)]
    rule = item.params["rules"][0]
    rule["actions"] = [
        {"kind": "create_item", "args": {"source": ""}},
        {"kind": "consume_item", "args": {"match": "item", "item": ""}},
    ]
    item.params["rules"] = validate_rules([rule])

    exported = await export(world, alice, item.id)
    assert exported["ok"], exported
    checked = await preview(world, alice, exported["text"])
    assert checked["ok"], checked
    assert checked["message"].endswith(
        "Rule 1, action 1, Create item, Source has no item chosen. "
        "Rule 1, action 2, Consume item, Item has no item chosen. "
        "Choose items in Rules after placing."
    )
    placed = await place(world, alice, exported["text"], checked["previewToken"])
    copy = world.server.items[placed["itemId"]]
    assert [action["args"] for action in copy.params["rules"][0]["actions"]][0][
        "source"
    ] == ""
    # The grid keeps reporting it until the new owner chooses an item.
    assert (
        "Score game, rule 1: Create item has no source item, so it creates nothing. "
        "Choose an item to copy."
    ) in world.server.item_runtime.rules.issues()

    # An item that is named still cannot travel, in either direction.
    rule["actions"][0]["args"]["source"] = item.id
    item.params["rules"] = validate_rules([rule])
    refused = await export(world, alice, item.id)
    assert refused["message"] == (
        "Check these template dependencies. "
        "Rule 1, action 1, Create item, Source names a particular item. "
        "To share it, use the item selected by Choose, a tag or any item, "
        "or remove that part of the rule."
    )
    hand_written = json.loads(exported["text"])
    hand_written["params"]["rules"][0]["actions"][0]["args"]["source"] = item.id
    refused = await preview(world, alice, json.dumps(hand_written))
    assert refused["message"] == (
        "Check these template dependencies. "
        "Rule 1, action 1, Create item, Source names a particular item. "
        "Leave that setting empty to choose an item after placing."
    )


async def test_preview_counts_unset_item_links_beyond_the_spoken_list(world: World):
    user = world.join("Builder")
    params = on_use({"kind": "say"})
    params["rules"][0]["actions"] = [
        {"kind": "create_item", "args": {"source": ""}} for _ in range(8)
    ]
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    message = (await preview(world, user, text))["message"]
    assert message.count("has no item chosen.") == 5
    assert message.endswith(
        "Rule 1, action 5, Create item, Source has no item chosen. "
        "3 more item settings have no item chosen. "
        "Choose items in Rules after placing."
    )


async def test_overlong_list_choice_names_the_length_limit(world: World):
    user = world.join("Builder")
    params = {
        "ruleVariables": [
            {"name": "flavor", "valueType": "list", "options": ["Mint", "Z" * 81]}
        ]
    }
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, user, text)
        assert result["message"] == (
            "Variable flavor, Choices. Each choice holds up to 80 characters."
        )
    with pytest.raises(ValueError, match="Each choice holds up to 80 characters."):
        validate_variables(params["ruleVariables"])


async def test_library_playlist_travels_by_name_and_kind_without_its_entries(
    make_world,
):
    source, target = make_world(), make_world()
    alice, bob = source.join("Alice"), target.join("Bob")
    song = SoundResource(
        id="song",
        name="Opening song",
        kind="recording",
        source="link",
        url="https://example.org/song.ogg",
    )
    source.server.sound_library.resources["song"] = song
    mix = source.server.sound_library.save_playlist(None, "Lobby mix", ["song"])
    item = source.server.items[score_game(source, alice)]
    item.params.update(
        emitSound=f"sound:{mix}", useSound=f"sound:{mix}", useSoundSelection="shuffle"
    )
    item.params["rules"][0]["actions"].append(
        {"kind": "play_sound", "args": {"sound": f"sound:{mix}", "mode": "sequential"}}
    )
    item.params["rules"] = validate_rules(item.params["rules"])

    text = (await export(source, alice, item.id))["text"]
    params = json.loads(text)["params"]
    lobby_mix = {"name": "Lobby mix", "kind": "playlist"}
    assert params["emitSound"] == params["useSound"] == lobby_mix
    assert params["useSoundSelection"] == "shuffle"
    played = params["rules"][0]["actions"][2]["args"]
    assert (played["sound"], played["mode"]) == (lobby_mix, "sequential")
    for local in (mix, "song", "Opening song", "example.org"):
        assert local not in text

    # The receiving grid reuses the ID for something else and has no such list.
    library = target.server.sound_library
    library.resources["song"] = song.model_copy(update={"name": "Other song"})
    library.resources[mix] = song.model_copy(update={"id": mix, "name": "Unrelated"})
    message = (await preview(target, bob, text))["message"]
    assert (
        "Emitted sound has no unique available match. "
        "Importing without the playlist Lobby mix."
    ) in message
    for place_ in ("Use sound", "Rule 1, action 3, Play sound, Sound"):
        assert f"{place_} has no unique available match." in message
    copy = target.server.items[(await place(target, bob, text))["itemId"]]
    assert not copy.params.get("emitSound") and not copy.params.get("useSound")
    assert copy.params["rules"][0]["actions"][2]["args"]["sound"] == ""
    assert len(library.resources) == 2

    # Its own list of that name is used, with its own entries.
    local = library.save_playlist(None, "Lobby mix", ["song"])
    message = (await preview(target, bob, text))["message"]
    # A use sound and Play sound take a playlist too, as their pickers offer.
    for place_ in ("Emitted sound", "Use sound", "Rule 1, action 3, Play sound, Sound"):
        assert f"{place_} will use the local playlist Lobby mix." in message
    copy = target.server.items[(await place(target, bob, text))["itemId"]]
    assert copy.params["emitSound"] == copy.params["useSound"] == f"sound:{local}"
    assert copy.params["useSoundSelection"] == "shuffle"
    played = copy.params["rules"][0]["actions"][2]["args"]
    assert (played["sound"], played["mode"]) == (f"sound:{local}", "sequential")
    assert library.resources[local].members == ["song"]
    # The new item starts each list from the beginning.
    assert copy.ruleState == {}
    # Using it plays this grid's recording for the use sound and for the rule.
    target.server.item_runtime.item_last_use_ms.clear()
    target.transport.clear()
    await target.server._handle_message(
        bob, json.dumps({"type": "item_use", "itemId": copy.id})
    )
    await target.server.item_runtime.rules.settle()
    assert [
        packet.sound
        for packet in target.transport.packets_of_type(bob, ItemUseSoundPacket)
    ] == ["https://example.org/song.ogg"] * 2

    # A restored library can hold a list whose every entry is gone. It plays
    # nothing, so it counts as missing.
    library.restore_state([row for row in library.dump_state() if row["id"] == local])
    message = (await preview(target, bob, text))["message"]
    assert (
        "Emitted sound has no unique available match. "
        "Importing without the playlist Lobby mix."
    ) in message
    for place_ in ("Use sound", "Rule 1, action 3, Play sound, Sound"):
        assert f"{place_} has no unique available match." in message
    copy = target.server.items[(await place(target, bob, text))["itemId"]]
    assert not copy.params.get("emitSound") and not copy.params.get("useSound")
    assert copy.params["rules"][0]["actions"][2]["args"]["sound"] == ""

    for carried in ("members", "entries", "id"):
        described = {"name": "Lobby mix", "kind": "playlist", carried: ["song"]}
        draft = json.dumps({**EXPECTED_SCORE_GAME, "params": {"emitSound": described}})
        refused = await preview(target, bob, draft)
        assert refused["message"] == (
            "Emitted sound needs a built-in path or a sound name and kind."
        )


def test_shipped_sound_paths_match_the_web_app_sound_folder():
    from pathlib import Path

    from app.item_templates import BUILTIN_SOUND_PATHS

    public = Path(__file__).parents[2] / "client" / "public"
    shipped = {
        path.relative_to(public).as_posix()
        for path in (public / "sounds").rglob("*")
        if path.is_file()
    }
    assert shipped == set(BUILTIN_SOUND_PATHS)


async def test_variable_name_cannot_end_with_a_line_break(world: World):
    user = world.join("Builder")
    params = {"ruleVariables": [{"name": "score\n", "valueType": "number"}]}
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params})
    for send in (preview, place):
        result = await send(world, user, text)
        assert result["message"] == (
            "Variable names start with a letter and use letters, digits or underscores."
        )
    assert not world.server.items

    # A world saved before this rule keeps loading with such a name.
    item = world.server.items[score_game(world, user)]
    item.params["ruleVariables"][0]["name"] = "score\n"
    service = world.server.item_service
    service.restore_state(service.dump_state())
    assert service.items[item.id].params["ruleVariables"][0]["name"] == "score\n"


async def test_play_sound_chosen_by_the_rule_travels_as_written(make_world):
    source, target = make_world(), make_world()
    alice, bob = source.join("Alice"), target.join("Bob")
    item = source.server.items[score_game(source, alice)]
    item.params["ruleVariables"] = validate_variables(
        [{"name": "tune", "valueType": "list", "options": ["Spin", "Dice roll"]}]
    )
    item.params["rules"] = validate_rules(
        [
            {
                "id": "pick",
                "when": {"kind": "used"},
                "actions": [
                    {"kind": "play_sound", "args": {"sound": "{var:tune}"}},
                    {
                        "kind": "choose",
                        "args": {"prompt": "Which?", "choices_from": "sound_library"},
                    },
                    {
                        "kind": "play_sound",
                        "args": {"sound": "{result}", "mode": "shuffle"},
                    },
                ],
            }
        ]
    )
    text = (await export(source, alice, item.id))["text"]
    actions = json.loads(text)["params"]["rules"][0]["actions"]
    assert [a["args"].get("sound") for a in actions] == ["{var:tune}", None, "{result}"]
    assert actions[1]["args"]["choices_from"] == "sound_library"

    checked = await preview(target, bob, text)
    assert checked["message"].endswith(
        "A rule chooses its sound when it runs. "
        "If it uses sound names, check that this library has them."
    )
    copy = target.server.items[(await place(target, bob, text))["itemId"]]
    played = [a["args"] for a in copy.params["rules"][0]["actions"]]
    assert (played[0]["sound"], played[2]["sound"]) == ("{var:tune}", "{result}")
    assert played[2]["mode"] == "shuffle"

    # The rule editor takes {result} or a declared variable there and nothing else.
    for value, problem in (
        ("{var:missing}", "refers to undeclared variable missing."),
        ("{nickname}", "Sound needs a library sound, {result} or a declared variable."),
        (
            "Spin {result}",
            "Sound needs a library sound, {result} or a declared variable.",
        ),
    ):
        draft = json.loads(text)
        draft["params"]["rules"][0]["actions"][0]["args"]["sound"] = value
        refused = await preview(target, bob, json.dumps(draft))
        assert not refused["ok"]
        assert f"Rule 1, action 1, Play sound, {problem}" in refused["message"]


async def test_ordinary_authored_text_can_contain_sound_like_words(world: World):
    user = world.join("Builder")
    for value in ("Sound:Bell", "ultrasound:x9", "sound:x9", '"so"und:x9'):
        params = on_use({"kind": "say", "args": {"text": value}})
        params["description"] = value
        params["ruleVariables"] = [
            {"name": "text", "valueType": "text", "initial": value}
        ]
        text = json.dumps({**EXPECTED_SCORE_GAME, "title": value, "params": params})
        placed = await place(world, user, text)
        assert placed["ok"], placed
        exported = await export(world, user, placed["itemId"])
        assert exported["ok"], exported
        assert json.loads(exported["text"])["params"]["description"] == value


async def test_compact_import_remains_exportable_after_rule_defaults(world: World):
    from app.protocol_models.items import MAX_TEMPLATE_BYTES

    user = world.join("Builder")
    # Repeated Ask actions expand substantially when normal defaults are populated.
    params = on_use({"kind": "say"})
    params["rules"][0]["actions"] = [
        {"kind": "ask", "args": {"prompt": "Question " + str(i)}} for i in range(500)
    ]
    text = json.dumps({**EXPECTED_SCORE_GAME, "params": params}, separators=(",", ":"))
    assert len(text.encode("utf-8")) < MAX_TEMPLATE_BYTES
    placed = await place(world, user, text)
    assert placed["ok"], placed
    exported = await export(world, user, placed["itemId"])
    assert exported["ok"], exported
    assert len(exported["text"].encode("utf-8")) <= MAX_TEMPLATE_BYTES
    imported = await place(world, user, exported["text"])
    assert imported["ok"], imported
    first = world.server.items[placed["itemId"]]
    second = world.server.items[imported["itemId"]]
    assert first.params["rules"] == second.params["rules"]


def test_continuous_assignment_rejects_empty_linked_playlist(world: World):
    import pytest
    from app.sound_sources import SoundSourceError

    library = world.server.sound_library
    library.resources["empty"] = SoundResource(
        id="empty",
        name="Empty",
        kind="playlist",
        source="link",
        url="https://example.org/empty.m3u",
    )
    with pytest.raises(SoundSourceError, match="playable entries"):
        library.validate_reference("sound:empty", continuous=True)


async def test_inactive_sound_choices_are_cleared_but_ordinary_tags_are_preserved(
    world: World,
):
    alice = world.join("Alice", user_id="alice")
    item = world.server.items[score_game(world, alice)]
    # The rule editor keeps a setting after a builder switches its mode away:
    # Choices once the list comes from the sound library, a Tag once Match is Any.
    item.params["rules"] = validate_rules(
        on_use(
            {
                "kind": "choose",
                "args": {
                    "prompt": "Which?",
                    "choices_from": "sound_library",
                    "choices": "Spin, sound:builtin-spin",
                },
                "conditions": [
                    {"kind": "holding", "args": {"match": "any", "value": "sound:x9"}}
                ],
            }
        )["rules"]
    )
    exported = await export(world, alice, item.id)
    assert exported["ok"], exported
    action = json.loads(exported["text"])["params"]["rules"][0]["actions"][0]
    assert action["args"]["choices_from"] == "sound_library"
    assert action["conditions"][0]["args"]["match"] == "any"
    assert action["conditions"][0]["args"]["value"] == "sound:x9"
    assert (await place(world, alice, exported["text"]))["ok"]
    # The builder's own item keeps what they typed.
    kept = item.params["rules"][0]["actions"][0]
    assert kept["conditions"][0]["args"]["value"] == "sound:x9"


async def test_play_sound_preview_covers_spacing_omissions_and_malformed_sounds(
    world: World,
):
    user = world.join("Builder")

    def template(sound: object) -> str:
        params = on_use({"kind": "play_sound", "args": {"sound": sound}})
        return json.dumps({**EXPECTED_SCORE_GAME, "params": params})

    # The rule editor trims a placeholder, so the template does too.
    placed = await place(world, user, template("  {result} "))
    stored = world.server.items[placed["itemId"]].params["rules"][0]["actions"][0]
    assert stored["args"]["sound"] == "{result}"

    missing = await preview(
        world, user, template({"name": "Gong", "kind": "recording"})
    )
    assert missing["message"].endswith(
        "Rule 1, action 1, Play sound, Sound has no unique available match. "
        "Importing without the recording Gong. "
        "Choose a sound in Rules for each Play sound left without one."
    )
    # A Play sound that arrives empty, or with no sound at all, gets the same reminder.
    for action in (
        {"kind": "play_sound", "args": {"sound": ""}},
        {"kind": "play_sound", "args": {"volume": 80}},
    ):
        text = json.dumps({**EXPECTED_SCORE_GAME, "params": on_use(action)})
        assert (await preview(world, user, text))["message"].endswith(
            "It has 1 rule and no variables. "
            "Choose a sound in Rules for each Play sound left without one."
        )
    refused = await preview(
        world, user, template({"name": "Gong", "kind": "recording", "id": "x9"})
    )
    assert refused["message"] == (
        "Rule 1, action 1, Play sound, Sound "
        "needs a library sound, {result} or a declared variable."
    )


async def test_playlists_follow_each_sound_field_in_the_cases_a_library_can_hold(
    world: World,
):
    """The mixed, empty, stream-only and ambiguous playlists a grid can have."""
    from app.sound_sources import PlaylistEntry

    user = world.join("Builder")
    library = world.server.sound_library
    list_url = "https://example.org/l.m3u"
    library.resources.update(
        song=SoundResource(
            id="song",
            name="Song",
            kind="recording",
            source="link",
            url="https://example.org/a.ogg",
        ),
        station=SoundResource(
            id="station",
            name="Station",
            kind="stream",
            source="link",
            url="https://example.org/live",
        ),
        empty=SoundResource(
            id="empty", name="Empty link", kind="playlist", source="link", url=list_url
        ),
        radio=SoundResource(
            id="radio",
            name="Radio list",
            kind="playlist",
            source="link",
            url=list_url,
            entries=[
                PlaylistEntry(
                    title="Live", url="https://example.org/live", kind="stream"
                )
            ],
        ),
        twin=SoundResource(
            id="twin",
            name="Twin",
            kind="playlist",
            source="link",
            url=list_url,
            entries=[
                PlaylistEntry(
                    title="A",
                    url="https://example.org/a.ogg",
                    kind="recording",
                    duration=3,
                )
            ],
        ),
    )
    library.save_playlist(None, "Mixed", ["song", "station"])
    library.save_playlist(None, "Twin", ["song"])

    def template(name: str) -> str:
        sound = {"name": name, "kind": "playlist"}
        params = {"emitSound": sound, "useSound": sound}
        return json.dumps({**EXPECTED_SCORE_GAME, "params": params})

    async def described(name: str) -> str:
        return (await preview(world, user, template(name)))["message"]

    async def placed_sounds(name: str) -> list[str]:
        placed = await place(world, user, template(name))
        assert placed["ok"], placed
        item = world.server.items[placed["itemId"]]
        return [item.params["emitSound"], item.params["useSound"]]

    def left_out(field: str, name: str) -> str:
        return (
            f"{field} has no unique available match. "
            f"Importing without the playlist {name}."
        )

    # A recording beside a station is enough for a use sound.
    mixed = await described("Mixed")
    assert "Emitted sound will use the local playlist Mixed." in mixed
    assert "Use sound will use the local playlist Mixed." in mixed
    # A linked playlist with nothing in it plays nowhere.
    empty = await described("Empty link")
    assert left_out("Emitted sound", "Empty link") in empty
    assert left_out("Use sound", "Empty link") in empty
    assert await placed_sounds("Empty link") == ["", ""]
    # A station can be emitted, but a use sound needs a finite recording.
    radio = await described("Radio list")
    assert "Emitted sound will use the local playlist Radio list." in radio
    assert left_out("Use sound", "Radio list") in radio
    assert await placed_sounds("Radio list") == ["sound:radio", ""]
    # Two playlists share the name Twin, one built here and one linked.
    twin = await described("Twin")
    assert left_out("Emitted sound", "Twin") in twin
    assert left_out("Use sound", "Twin") in twin
