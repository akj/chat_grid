"""Exercise native navigation against an isolated real signaling server."""

from __future__ import annotations

import argparse
import json
import queue
import threading
import os
from pathlib import Path
import secrets
import socket
import shutil
import subprocess
import sys
import tempfile
import time
from typing import cast


def main() -> None:
    """Seed one owned widget and test the normal login and editing entry points."""
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--admin",
        action="store_true",
        help="Exercise administration in the temporary account database.",
    )
    parser.add_argument("--executable", required=True, type=Path)
    parser.add_argument("--doors", action="store_true")

    parser.add_argument("--dialog-packets", action="store_true")
    parser.add_argument("--peer-elevator", action="store_true")
    parser.add_argument("--builder", action="store_true")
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
        if args.builder:
            auth.set_user_role("NativeUi", "admin")
        if args.admin:
            auth.set_user_role("NativeUi", "admin")
            auth.register("TestTarget", "Native-Test-Password")
        auth.set_last_position(account.user.id, 0, 0, 40)
        owner = ClientConnection(
            websocket=cast(ServerConnection, None),
            id="fixture",
            user_id=account.user.id,
            username=account.user.username,
            nickname="NativeUi",
            x=0,
            y=0,
            z=40,
        )
        items = ItemService(data / "items.json")
        widget = items.default_item(owner, "widget")
        widget.title = "Beacon"
        widget.params["emitSound"] = "/sounds/chat.ogg"
        if args.doors:
            widget.params["useSound"] = "/sounds/chat.ogg"
        items.add_item(widget)
        owner.x = 1
        owner.z = 0
        elevator = items.default_item(owner, "elevator")
        elevator.title = "Test lift"
        elevator.params.update(floorZs=[0, 20, 40], doorOpenSeconds=10)
        items.add_item(elevator)
        items.save_state()
        if args.doors:
            from argon2 import PasswordHasher
            from app.models import WallDoor
            from app.structure_service import StructureService

            owner.x = 0
            owner.z = 40
            structures = StructureService(
                state_file=data / "structures.json",
                grid_size=41,
                presets={"solid": {"title": "Wall", "movementBlocked": True}},
            )
            wall = structures.add_wall(owner, preset_id="solid", direction="north")
            wall.doors.append(
                WallDoor(
                    id="fixture-door",
                    offset=0,
                    unlockMode="keypad",
                    hasPin=True,
                    isLocked=True,
                    unlockTimeoutSeconds=0,
                )
            )
            structures.door_pins["fixture-door"] = PasswordHasher(
                time_cost=2,
                memory_cost=8192,
                parallelism=1,
            ).hash("0042")
            structures.save_state()

        if args.dialog_packets or args.peer_elevator:
            observer = auth.register("Observer", "Native-Test-Password")
            if args.peer_elevator:
                auth.set_last_position(observer.user.id, 1, 0, 40)
        auth.close()
        config = runtime / "config.toml"
        config.write_text(
            f'[server]\nport = {port}\nbase_path = "/native-ui/"\n'
            '[network]\nallow_insecure_ws = true\n[storage]\ndata_dir = "runtime"\n',
            encoding="utf-8",
        )
        environment = os.environ.copy()
        environment["CHATGRID_TEST_ADMIN"] = "1" if args.admin else "0"
        environment.update(
            CHGRID_AUTH_SECRET=secret,
            CHGRID_HOST_ORIGIN=f"http://127.0.0.1:{port}",
            LIVEKIT_URL="ws://127.0.0.1:7880",
            LIVEKIT_API_KEY="native-ui-test",
            LIVEKIT_API_SECRET=secrets.token_urlsafe(32),
        )
        marker = runtime / "dialog-open"
        if args.dialog_packets:
            environment["CHGRID_UI_DIALOG_MARKER"] = str(marker)
        elevator_marker = runtime / "elevator-peer"
        if args.peer_elevator:
            environment["CHGRID_UI_ELEVATOR_MARKER"] = str(elevator_marker)
        stop = threading.Event()
        failures: queue.Queue[BaseException] = queue.Queue()

        def send_during_dialog() -> None:
            try:
                with connect(
                    f"ws://127.0.0.1:{port}/native-ui/ws",
                    origin=f"http://127.0.0.1:{port}",
                    open_timeout=5,
                ) as peer:
                    peer.send(
                        json.dumps(
                            {
                                "type": "auth_login",
                                "username": "Observer",
                                "password": "Native-Test-Password",
                            }
                        )
                    )
                    deadline = time.monotonic() + 60
                    while json.loads(peer.recv(timeout=10))["type"] != "welcome":
                        if time.monotonic() > deadline:
                            raise RuntimeError("Observer login timed out")
                    peer.send(json.dumps({"type": "welcome_ready"}))

                    def drain_peer() -> None:
                        # A synchronous peer must keep consuming broadcasts while
                        # it waits for UI markers, or its bounded receive queue
                        # also prevents protocol ping/pong progress.
                        try:
                            peer.recv(timeout=0.05)
                        except TimeoutError:
                            pass

                    if args.dialog_packets:
                        while not marker.exists():
                            if stop.is_set():
                                return
                            drain_peer()
                            if time.monotonic() > deadline:
                                raise RuntimeError("Native edit form never opened")
                        peer.send(
                            json.dumps(
                                {
                                    "type": "chat_submit",
                                    "requestId": "dialog-packet",
                                    "message": "World packets continue while editing",
                                }
                            )
                        )
                    if args.peer_elevator:
                        deadline = time.monotonic() + 90
                        while not elevator_marker.exists():
                            if stop.is_set():
                                return
                            drain_peer()
                            if time.monotonic() > deadline:
                                raise RuntimeError("Native elevator test never boarded")
                        peer.send(
                            json.dumps({"type": "item_use", "itemId": elevator.id})
                        )
                        while elevator_marker.read_text() != "leave":
                            if stop.is_set():
                                return
                            drain_peer()
                            if time.monotonic() > deadline:
                                raise RuntimeError(
                                    "Native elevator peer test never requested exit"
                                )
                        peer.send(
                            json.dumps({"type": "item_use", "itemId": elevator.id})
                        )
                    while not stop.is_set():
                        drain_peer()
            except BaseException as error:
                failures.put(error)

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
                peer_thread = threading.Thread(target=send_during_dialog, daemon=True)
                if args.dialog_packets or args.peer_elevator:
                    peer_thread.start()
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
                        *(["-TestBuilder"] if args.builder else []),
                        *(["-TestDoors"] if args.doors else []),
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
                if not failures.empty():
                    raise failures.get()
                print(result.stdout)
            except BaseException as error:
                if isinstance(error, subprocess.CalledProcessError):
                    print(error.stdout or "", file=sys.stderr)
                    print(error.stderr or "", file=sys.stderr)
                log.seek(0)
                print(log.read()[-12000:], file=sys.stderr)
                raise
            finally:
                stop.set()
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


if __name__ == "__main__":
    main()
