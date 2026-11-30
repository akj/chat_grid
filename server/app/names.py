"""Shared identity rules for account usernames and display nicknames."""


def normalize_username(username: str) -> str:
    """Return the account lookup key used for stored usernames."""

    return username.strip().lower()


def nickname_key(nickname: str) -> str:
    """Return the Unicode case-insensitive lookup key for a display nickname."""

    return nickname.strip().casefold()
