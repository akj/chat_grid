"""Regenerate tiny synthetic decoder fixtures with an installed FFmpeg."""

from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
FORMATS = {
    "pcm.wav": ["-c:a", "pcm_s16le"],
    "lossless.flac": ["-c:a", "flac"],
    "aac.aac": ["-c:a", "aac", "-b:a", "96k", "-f", "adts"],
    "aac.m4a": ["-c:a", "aac", "-b:a", "96k"],
    "alac.m4a": ["-c:a", "alac"],
    "mpeg.mp3": ["-c:a", "libmp3lame", "-b:a", "96k"],
    "vorbis.ogg": ["-c:a", "libvorbis", "-q:a", "3"],
    "opus.ogg": ["-c:a", "libopus", "-b:a", "64k"],
    "opus120.ogg": ["-c:a", "libopus", "-b:a", "64k", "-frame_duration", "120"],
    "vorbis.webm": ["-c:a", "libvorbis", "-q:a", "3"],
    "opus.webm": ["-c:a", "libopus", "-b:a", "64k"],
}
ffmpeg = shutil.which("ffmpeg")
if not ffmpeg:
    raise SystemExit("FFmpeg is needed only to regenerate fixtures.")
for name, options in FORMATS.items():
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=0.25",
            "-ac",
            "2",
            *options,
            str(ROOT / name),
        ],
        check=True,
    )
for codec in ("aac", "alac"):
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(ROOT / f"{codec}.m4a"),
            "-c:a",
            "copy",
            "-movflags",
            "+faststart",
            str(ROOT / f"{codec}-faststart.m4a"),
        ],
        check=True,
    )

for suffix in ("ogg", "webm"):
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.1*sin(2*PI*(300*t+200*t*t)):s=48000:d=2",
            "-ac",
            "2",
            "-c:a",
            "libopus",
            "-b:a",
            "64k",
            str(ROOT / f"seek-opus.{suffix}"),
        ],
        check=True,
    )

# A large real comment catches decoder probing that exceeds HTTP read-ahead.
with tempfile.TemporaryDirectory() as scratch:
    metadata = Path(scratch) / "metadata.txt"
    metadata.write_text(
        ";FFMETADATA1\ncomment=" + "x" * 200_000 + "\n", encoding="utf-8"
    )
    for suffix in ("ogg", "webm"):
        subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(ROOT / f"vorbis.{suffix}"),
                "-i",
                str(metadata),
                "-map_metadata",
                "1",
                "-c:a",
                "copy",
                str(ROOT / f"metadata-vorbis.{suffix}"),
            ],
            check=True,
        )
