"""Canonical public and private compose syntax shared by all ChatGrid clients."""

from __future__ import annotations

from dataclasses import dataclass
import re

from .names import CHAT_MESSAGE_MAX_LENGTH, normalize_nickname


@dataclass(frozen=True)
class ChatSubmission:
    """Validated body plus an optional full nickname or stable recipient ID."""

    message: str
    nickname: str | None = None
    target_id: str | None = None

    @property
    def private(self) -> bool:
        """Return whether delivery must stay between two connections."""
        return self.nickname is not None or self.target_id is not None


def parse_chat_submission(
    raw: str, *, private_only: bool = False, target_id: str | None = None
) -> ChatSubmission:
    """Parse compose text without ever treating a malformed private command as public."""
    if target_id is not None:
        _validate_body(raw, private=True)
        return ChatSubmission(raw, target_id=target_id)
    command = raw.lstrip()
    prefix = re.match(r"(?:'|/msg(?:\s|$))", command, re.IGNORECASE)
    if prefix is None:
        if private_only:
            return parse_chat_submission("'" + raw)
        _validate_body(raw, private=False)
        return ChatSubmission(raw)
    remainder = command[prefix.end() :].lstrip()
    quoted = remainder.startswith('"')
    match = re.fullmatch(
        r'"((?:[^"\\]|\\["\\])*)"\s+([\s\S]+)' if quoted else r"(\S+)\s+([\s\S]+)",
        remainder,
    )
    if match is None or not match[2].strip():
        raise ValueError(
            "Use /msg name message. Put names with spaces in double quotes."
        )
    nickname = re.sub(r'\\(["\\])', r"\1", match[1]) if quoted else match[1]
    nickname = normalize_nickname(nickname)
    _validate_body(match[2], private=True)
    return ChatSubmission(match[2], nickname=nickname)


def _validate_body(message: str, *, private: bool) -> None:
    if not message.strip():
        raise ValueError("Enter a private message." if private else "Enter a message.")
    if len(message) > CHAT_MESSAGE_MAX_LENGTH:
        raise ValueError(
            f"Private messages can have up to {CHAT_MESSAGE_MAX_LENGTH} characters."
            if private
            else f"Chat messages can have up to {CHAT_MESSAGE_MAX_LENGTH} characters."
        )
