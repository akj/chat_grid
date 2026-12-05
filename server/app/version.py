"""Load the release version shared by the grid and web client."""

import re
from pathlib import Path


def load_release_version() -> str:
    """Return the version from the browser asset, or an empty string if unavailable."""

    version_file = (
        Path(__file__).resolve().parents[2] / "client" / "public" / "version.js"
    )
    try:
        source = version_file.read_text(encoding="utf-8")
    except OSError:
        return ""
    version = re.search(r'\bCHGRID_VERSION\s*=\s*"([^"]+)"', source)
    return version.group(1).strip() if version else ""
