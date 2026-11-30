from __future__ import annotations

from app.names import nickname_key, normalize_username


def test_nickname_taken_is_case_insensitive(world) -> None:
    server = world.server
    world.join("Jage", client_id="1")
    world.join("Alice", client_id="2")

    assert server._is_nickname_taken("jage", exclude_client_id="2")
    assert server._is_nickname_taken("JAGE", exclude_client_id="2")
    assert not server._is_nickname_taken("jage", exclude_client_id="1")


def test_nicknames_use_unicode_casefold_but_account_keys_keep_their_stored_form() -> (
    None
):
    assert nickname_key(" Straße ") == nickname_key("STRASSE")
    assert normalize_username(" JAGE-9 ") == "jage-9"
    assert normalize_username("Straße") == "straße"
