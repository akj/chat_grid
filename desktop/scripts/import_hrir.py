"""Extract public-domain Firefox Web Audio HRIR samples from the pinned upstream file."""

import hashlib
from pathlib import Path
import re
import struct
import sys

SOURCE = "https://raw.githubusercontent.com/mozilla/gecko-dev/5836a062726f715fda621338a17b51aff30d0a8c/dom/media/webaudio/blink/IRC_Composite_C_R0195-incl.cpp"
SHA256 = "71fa1e35e8d2e206da143d4d5bc2ff41efb2c6d83e719e0c9f167c503c955539"


def main():
    data = Path(sys.argv[1]).read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError(f"Expected the original file from {SOURCE}")
    rings = {}
    for az, el, values in re.findall(rb"T(\d+)_P(\d+)\.wav \*/\s*\{([^}]+)\}", data):
        angle = int(el)
        ring = rings.setdefault(angle if angle <= 90 else angle - 360, [])
        samples = [int(x) for x in values.split(b",") if x.strip()]
        if len(samples) != 256:
            raise ValueError("Incomplete impulse response")
        ring.append((int(az), samples))
    if sorted(rings) != list(range(-45, 91, 15)):
        raise ValueError("Missing elevation")
    output = bytearray()
    for angle, ring in sorted(rings.items()):
        ring.sort()
        for index, (az, samples) in enumerate(ring):
            if abs(az - index * 360 / len(ring)) > 0.51:
                raise ValueError(f"Unexpected azimuth in elevation {angle}")
            output.extend(struct.pack("<256h", *samples))
    target = Path(__file__).resolve().parents[1] / "assets" / "browser-hrir.pcm"
    target.write_bytes(output)
    print([len(r) for _, r in sorted(rings.items())])


if __name__ == "__main__":
    main()
