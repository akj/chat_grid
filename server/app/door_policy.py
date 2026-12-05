"""Canonical private entry policy for operating and configuring door keypads."""

import json
from pathlib import Path

PIN_POLICY = json.loads(Path(__file__).with_suffix(".json").read_text("utf-8"))
PIN_MIN_LENGTH = PIN_POLICY["minLength"]
PIN_MAX_LENGTH = PIN_POLICY["maxLength"]
KEYPAD_IDLE_TIMEOUT_MS = PIN_POLICY["idleTimeoutMs"]


def valid_pin(value: str) -> bool:
    """Accept policy-length ASCII digits, including leading zeroes."""
    return (
        PIN_MIN_LENGTH <= len(value) <= PIN_MAX_LENGTH
        and value.isascii()
        and value.isdecimal()
    )
