"""Read the demo resource shared with browser and native piano presentation."""

import json
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def demo_song() -> dict | None:
    """Return the bundled default song, without changing durable user recordings."""
    path = Path(__file__).resolve().parents[5] / "client/public/piano_demo.json"
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        song = payload["songs"][payload["defaultSongId"]]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return song if isinstance(song, dict) else None
