"""Exercise native navigation against an isolated real signaling server."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import secrets
import socket
import shutil
import subprocess
import sys
import tempfile
import time
import threading
from typing import cast


def main() -> None:
    """Seed one owned widget and test the normal login and editing entry points."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--executable", required=True, type=Path)
    parser.add_argument("--piano", action="store_true")
    args = parser.parse_args()
    desktop = Path(__file__).resolve().parents[1]
    server = desktop.parent / "server"
    sys.path.insert(0, str(server))
    from app.auth_service import AuthService
    from app.client import ClientConnection
    from app.item_service import ItemService
    from websockets.asyncio.server import ServerConnection
    from websockets.sync.client import connect

    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    with tempfile.TemporaryDirectory(
        prefix="chgrid-native-ui-", ignore_cleanup_errors=True
    ) as directory:
        runtime = Path(directory)
        data = runtime / "runtime"
        data.mkdir()
        secret = secrets.token_urlsafe(32)
        auth = AuthService(data / "chatgrid.db", secret, 8, 32, 2, 32)
        account = auth.register("NativeUi", "Native-Test-Password")
        owner = ClientConnection(
            websocket=cast(ServerConnection, None),
            id="fixture",
            user_id=account.user.id,
            username=account.user.username,
            nickname="NativeUi",
            x=0,
            y=0,
            z=0,
        )
        items = ItemService(data / "items.json")
        widget = items.default_item(owner, "widget")
        widget.title = "Beacon"
        widget.params["emitSound"] = "/sounds/chat.ogg"
        items.add_item(widget)
        if args.piano:
            instrument = items.default_item(owner, "piano")
            instrument.title = "Piano fixture"
            instrument.x = 1
            items.add_item(instrument)
        items.save_state()
        auth.close()
        config = runtime / "config.toml"
        config.write_text(
            f'[server]\nport = {port}\nbase_path = "/native-ui/"\n'
            '[network]\nallow_insecure_ws = true\n[storage]\ndata_dir = "runtime"\n',
            encoding="utf-8",
        )
        environment = os.environ.copy()
        environment.update(
            CHGRID_AUTH_SECRET=secret,
            CHGRID_HOST_ORIGIN=f"http://127.0.0.1:{port}",
            LIVEKIT_URL="ws://127.0.0.1:7880",
            LIVEKIT_API_KEY="native-ui-test",
            LIVEKIT_API_SECRET=secrets.token_urlsafe(32),
        )
        observer = None
        observer_stop = threading.Event()
        with (runtime / "server.log").open("w+", encoding="utf-8") as log:
            process = subprocess.Popen(
                [sys.executable, "main.py", "--config", str(config)],
                cwd=server,
                env=environment,
                stdout=log,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            try:
                deadline = time.monotonic() + 15
                while True:
                    if process.poll() is not None:
                        raise RuntimeError("Signaling server exited during startup")
                    try:
                        with connect(
                            f"ws://127.0.0.1:{port}/native-ui/ws",
                            origin=f"http://127.0.0.1:{port}",
                            open_timeout=0.2,
                        ):
                            break
                    except (OSError, TimeoutError):
                        if time.monotonic() >= deadline:
                            raise RuntimeError(
                                "Signaling server did not start"
                            ) from None
                        time.sleep(0.05)
                powershell = shutil.which("pwsh")
                if powershell is None:
                    raise RuntimeError(
                        "PowerShell 7 is required for the native UI smoke test."
                    )
                notes = []
                observer_stop = threading.Event()
                observer_ready = threading.Event()
                observer_errors = []

                def observe_piano():
                    try:
                        with connect(
                            f"ws://127.0.0.1:{port}/native-ui/ws",
                            origin=f"http://127.0.0.1:{port}",
                        ) as socket:
                            import json

                            socket.send(
                                json.dumps(
                                    dict(
                                        type="auth_register",
                                        username="PianoObserver",
                                        password="Native-Test-Password",
                                    )
                                )
                            )
                            while not observer_stop.is_set():
                                try:
                                    packet = json.loads(socket.recv(timeout=0.2))
                                except TimeoutError:
                                    continue
                                if packet["type"] == "welcome":
                                    socket.send(json.dumps(dict(type="welcome_ready")))
                                    observer_ready.set()
                                if packet["type"] == "item_piano_note":
                                    notes.append(packet)
                    except Exception as error:
                        observer_errors.append(str(error))
                        observer_ready.set()

                observer = (
                    threading.Thread(target=observe_piano, daemon=True)
                    if args.piano
                    else None
                )
                if observer is not None:
                    observer.start()
                    if not observer_ready.wait(10) or observer_errors:
                        raise RuntimeError(
                            f"Piano observer did not connect: {observer_errors}"
                        )
                result = subprocess.run(
                    [
                        powershell,
                        "-NoLogo",
                        "-NoProfile",
                        "-ExecutionPolicy",
                        "Bypass",
                        "-File",
                        str(desktop / "tests" / "ui-smoke.ps1"),
                        "-Executable",
                        str(args.executable.resolve()),
                        "-ServerUrl",
                        f"http://127.0.0.1:{port}/native-ui/",
                        *(["-PianoScenario"] if args.piano else []),
                    ],
                    cwd=desktop,
                    env=environment,
                    check=True,
                    timeout=180,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                print(result.stdout)
                if observer is not None:
                    observer_stop.set()
                    observer.join(timeout=2)
                    assert not observer_errors, observer_errors
                    live = [
                        note
                        for note in notes
                        if not note["senderId"].startswith("item:")
                    ]
                    playback = [
                        note for note in notes if note["senderId"].startswith("item:")
                    ]
                    assert any(
                        note["on"]
                        and note["midi"] == 60
                        and note["instrument"] == "electric_piano"
                        for note in live
                    ), live
                    assert any(not note["on"] for note in live), live
                    assert len({note["senderId"] for note in playback}) >= 2, playback
                    assert any(not note["on"] for note in playback), playback
                    assert {note["instrument"] for note in playback if note["on"]} >= {
                        "electric_piano",
                        "piano",
                    }, playback
                    print(
                        "PASS: native piano keyboard sends canonical notes, recording playback and demo to another real client."
                    )
            except BaseException as error:
                if isinstance(error, subprocess.CalledProcessError):
                    print(error.stdout or "", file=sys.stderr)
                    print(error.stderr or "", file=sys.stderr)
                log.seek(0)
                print(log.read()[-12000:], file=sys.stderr)
                raise
            finally:
                observer_stop.set()
                if observer is not None:
                    observer.join(timeout=2)
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


if __name__ == "__main__":
    main()
