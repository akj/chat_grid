"""Exercise the Rust transport against an isolated real ChatGrid signaling server."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time


def main() -> None:
    """Run from the project's declared Python environment with Cargo on PATH."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", action="store_true")
    release = parser.parse_args().release
    desktop = Path(__file__).resolve().parents[1]
    server = desktop.parent / "server"
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix="chgrid-native-session-") as directory:
        runtime = Path(directory)
        config = runtime / "config.toml"
        config.write_text(
            f'[server]\nport = {port}\nbase_path = "/native-test/"\n'
            "[network]\nallow_insecure_ws = true\n"
            '[storage]\ndata_dir = "runtime"\n',
            encoding="utf-8",
        )
        data = runtime / "runtime"
        data.mkdir()
        (data / "travelators.json").write_text(
            json.dumps(
                [
                    {
                        "id": "smoke-belt",
                        "name": "Transport fixture",
                        "startX": 0,
                        "startY": 1,
                        "endX": 8,
                        "endY": 1,
                        "floorZ": 0,
                        "secondsPerSquare": 0.1,
                    }
                ]
            ),
            encoding="utf-8",
        )
        environment = os.environ.copy()
        environment.update(
            CHGRID_AUTH_SECRET=secrets.token_urlsafe(32),
            CHGRID_HOST_ORIGIN=f"http://127.0.0.1:{port}",
            LIVEKIT_URL="ws://127.0.0.1:7880",
            LIVEKIT_API_KEY="native-integration-test",
            LIVEKIT_API_SECRET=secrets.token_urlsafe(32),
            CHGRID_TEST_SERVER=f"http://127.0.0.1:{port}/native-test/",
        )
        with (runtime / "server.log").open("w+", encoding="utf-8") as log:
            process = subprocess.Popen(
                [sys.executable, "main.py", "--config", str(config)],
                cwd=server,
                env=environment,
                stdout=log,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
            )
            try:
                deadline = time.monotonic() + 15
                while True:
                    if process.poll() is not None:
                        raise RuntimeError("Signaling server exited during startup")
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                            break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise RuntimeError(
                                "Signaling server did not start"
                            ) from None
                        time.sleep(0.05)
                subprocess.run(
                    [
                        "cargo",
                        "test",
                        "--locked",
                        *(["--release"] if release else []),
                        "--test",
                        "server_session",
                        "--",
                        "--ignored",
                    ],
                    cwd=desktop,
                    env=environment,
                    check=True,
                    timeout=600,
                )
            except BaseException:
                log.seek(0)
                print(log.read()[-12000:], file=sys.stderr)
                raise
            finally:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
                # Windows can retain SQLite file handles briefly after process exit.
                if os.name == "nt":
                    time.sleep(0.2)


if __name__ == "__main__":
    main()
