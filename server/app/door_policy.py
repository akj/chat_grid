"""Canonical private entry policy for operating and configuring door keypads."""

import json
from pathlib import Path

PIN_POLICY = json.loads(Path(__file__).with_suffix(".json").read_text("utf-8"))
PIN_LENGTH = PIN_POLICY["length"]
KEYPAD_IDLE_TIMEOUT_MS = PIN_POLICY["idleTimeoutMs"]


def valid_pin(value: str) -> bool:
    """Accept exactly the policy's number of ASCII digits, including leading zeroes."""
    return len(value) == PIN_LENGTH and value.isascii() and value.isdecimal()
