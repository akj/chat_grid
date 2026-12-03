"""Canonical display-name validation and case-insensitive identity lookup keys."""

import unicodedata

NICKNAME_MAX_LENGTH = 32
ROLE_NAME_MAX_LENGTH = 32
CHAT_MESSAGE_MAX_LENGTH = 500
CHAT_COMPOSE_MAX_LENGTH = 4096
TEXT_POLICY = {
    "nicknameMaxLength": NICKNAME_MAX_LENGTH,
    "nicknameInputMaxLength": CHAT_COMPOSE_MAX_LENGTH,
    "messageMaxLength": CHAT_MESSAGE_MAX_LENGTH,
    "composeMaxLength": CHAT_COMPOSE_MAX_LENGTH,
    "lengthUnit": "unicodeCodePoints",
}


def normalize_username(username: str) -> str:
    """Return the account lookup key used for stored ASCII usernames."""
    return username.strip().lower()


def normalize_nickname(nickname: str) -> str:
    """Preserve printable spelling, normalize canonical Unicode and reject controls."""
    if any(unicodedata.category(char) in {"Cc", "Cs"} for char in nickname):
        raise ValueError("Nicknames cannot contain control characters.")
    result = unicodedata.normalize("NFC", nickname).strip()
    if not 1 <= len(result) <= NICKNAME_MAX_LENGTH:
        raise ValueError(
            f"Nicknames must contain 1 to {NICKNAME_MAX_LENGTH} characters."
        )
    return result


def nickname_key(nickname: str) -> str:
    """Match canonical-equivalent and case-folded display names without changing spelling."""
    return unicodedata.normalize("NFC", nickname).strip().casefold()
