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
    item_scenario = parser.add_mutually_exclusive_group()
    item_scenario.add_argument("--piano", action="store_true")
    item_scenario.add_argument("--writing", action="store_true")
    parser.add_argument("--doors", action="store_true")
    parser.add_argument("--world-builders", action="store_true")
    parser.add_argument("--map", action="store_true")

    parser.add_argument("--dialog-packets", action="store_true")
    parser.add_argument("--builder", action="store_true")
    parser.add_argument("--peer-elevator", action="store_true")
    parser.add_argument("--regions", action="store_true")
    parser.add_argument("--travelators", action="store_true")
    parser.add_argument(
        "--restart",
        action="store_true",
        help="Verify a running window across a real server stop/restart.",
    )
    args = parser.parse_args()
    if args.restart and any(
        value is True for name, value in vars(args).items() if name != "restart"
    ):
        parser.error("Run --restart as an isolated scenario.")
    desktop = Path(__file__).resolve().parents[1]
    server = desktop.parent / "server"
    sys.path.insert(0, str(server))
    from app.auth_service import AuthService
    from app.client import ClientConnection
    from app.item_service import ItemService
    from websockets.asyncio.server import ServerConnection
    from websockets.exceptions import ConnectionClosed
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
        scout = auth.register("Scout", "Native-Test-Password")
        auth.set_last_position(scout.user.id, 2, 0, 40)
        if (
            args.builder
            or args.world_builders
            or args.regions
            or args.travelators
            or args.admin
        ):
            auth.set_user_role("NativeUi", "admin")
        if args.admin:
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
        if args.writing:
            sign = items.default_item(owner, "sign")
            sign.title = "Studio sign"
            sign.x = 2
            sign.params["text"] = "Recording in progress."
            items.add_item(sign)
            board = items.default_item(owner, "whiteboard")
            board.title = "Visitors board"
            board.x = 3
            items.add_item(board)
        owner.x = 2
        owner.user_id = scout.user.id
        owner.username = scout.user.username
        carried = items.default_item(owner, "widget")
        carried.title = "Satchel"
        items.add_item(carried)
        owner.user_id = account.user.id
        owner.username = account.user.username
        if args.piano:
            instrument = items.default_item(owner, "piano")
            instrument.title = "Piano fixture"
            instrument.x = 2
            items.add_item(instrument)
        owner.x = 1
        owner.z = 0
        elevator = items.default_item(owner, "elevator")
        elevator.title = "Test lift"
        elevator.params.update(floorZs=[0, 20, 40], doorOpenSeconds=10)
        items.add_item(elevator)
        if args.map:
            owner.z = 40
            for title, x, y in [
                ("Map remote", 3, 3),
                ("Map overlap A", 5, 3),
                ("Map overlap B", 5, 3),
                ("Map footprint", 7, 3),
            ]:
                owner.x, owner.y = x, y
                fixture = items.default_item(owner, "widget")
                fixture.title = title
                if title == "Map footprint":
                    fixture.endX, fixture.endY, fixture.endZ = 8, 4, 40
                items.add_item(fixture)
        items.save_state()
        if args.piano:
            listener = auth.register("PianoObserver", "Native-Test-Password")
            auth.set_last_position(listener.user.id, 3, 0, 40)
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

        if args.dialog_packets or args.peer_elevator or args.restart:
            observer_account = auth.register("Observer", "Native-Test-Password")
            if args.peer_elevator:
                auth.set_last_position(observer_account.user.id, 1, 0, 40)
            elif args.restart:
                auth.set_last_position(observer_account.user.id, 0, 0, 40)
        auth.close()
        config = runtime / "config.toml"
        config.write_text(
            f'[server]\nport = {port}\nbase_path = "/native-ui/"\n'
            'grid_name = "Studio grid"\nwelcome_message = "Welcome to the studio."\n'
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
        playback_marker = runtime / "piano-playback-observed"
        if args.piano:
            environment["CHGRID_UI_PIANO_PLAYBACK_MARKER"] = str(playback_marker)
        observer = None
        observer_stop = threading.Event()
        marker = runtime / "dialog-open"
        if args.dialog_packets:
            environment["CHGRID_UI_DIALOG_MARKER"] = str(marker)
        elevator_marker = runtime / "elevator-peer"
        if args.peer_elevator:
            environment["CHGRID_UI_ELEVATOR_MARKER"] = str(elevator_marker)
        stop = threading.Event()
        expected_disconnect = threading.Event()
        failures: queue.Queue[BaseException] = queue.Queue()

        def receive_until_stopped(peer) -> None:
            # Keep consuming world packets so each observer can answer keepalives.
            try:
                while not stop.is_set():
                    try:
                        peer.recv(timeout=0.25)
                    except TimeoutError:
                        continue
            except Exception as error:
                expected = expected_disconnect.is_set() and isinstance(
                    error, ConnectionClosed
                )
                if not stop.is_set() and not expected:
                    failures.put(error)

        def send_during_dialog() -> None:
            try:
                # Keep the discovery fixture's Scout as the nearest user until
                # this auxiliary peer is actually needed by its UI scenario.
                first_marker = marker if args.dialog_packets else elevator_marker
                deadline = time.monotonic() + 60
                while not first_marker.exists():
                    if stop.wait(0.05):
                        return
                    if time.monotonic() > deadline:
                        raise RuntimeError("Native helper scenario never started")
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
                        deadline = time.monotonic() + 180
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
                    receive_until_stopped(peer)
            except BaseException as error:
                failures.put(error)

        with (runtime / "server.log").open("w+", encoding="utf-8") as log:
            process = subprocess.Popen(
                [
                    sys.executable,
                    str(desktop / "scripts/ui_server.py"),
                    "--config",
                    str(config),
                ],
                cwd=server,
                env=environment,
                stdout=log,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            restart = None
            peer = None
            try:
                if args.restart:
                    from ui_restart import RestartFixture

                    def spawn_again():
                        return subprocess.Popen(
                            [
                                sys.executable,
                                str(desktop / "scripts/ui_server.py"),
                                "--config",
                                str(config),
                            ],
                            cwd=server,
                            env=environment,
                            stdout=log,
                            stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                        )

                    restart_dir = runtime / "restart"
                    environment["CHGRID_UI_RESTART_DIR"] = str(restart_dir)
                    restart = RestartFixture(
                        restart_dir,
                        port,
                        data / "items.json",
                        widget.id,
                        spawn_again,
                        process,
                        expected_disconnect,
                    )
                    restart.start()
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
                peer = connect(
                    f"ws://127.0.0.1:{port}/native-ui/ws",
                    origin=f"http://127.0.0.1:{port}",
                    open_timeout=5,
                )
                peer.send(
                    json.dumps(
                        {
                            "type": "auth_login",
                            "username": "Scout",
                            "password": "Native-Test-Password",
                        }
                    )
                )
                deadline = time.monotonic() + 12
                while (
                    json.loads(peer.recv(timeout=max(0, deadline - time.monotonic())))[
                        "type"
                    ]
                    != "welcome"
                ):
                    pass
                peer.send(json.dumps({"type": "welcome_ready"}))
                peer.send(json.dumps({"type": "item_pickup", "itemId": carried.id}))
                while True:
                    event = json.loads(
                        peer.recv(timeout=max(0, deadline - time.monotonic()))
                    )
                    if (
                        event["type"] == "item_upsert"
                        and event["item"]["id"] == carried.id
                        and event["item"]["carrierId"]
                    ):
                        break
                threading.Thread(
                    target=receive_until_stopped, args=(peer,), daemon=True
                ).start()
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
                                        type="auth_login",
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
                                    if (
                                        packet["on"]
                                        and packet["instrument"] == "electric_piano"
                                        and packet["senderId"].startswith("item:")
                                    ):
                                        playback_marker.write_text(
                                            "observed", encoding="utf-8"
                                        )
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
                        *(["-PianoScenario"] if args.piano else []),
                        *(["-WritingScenario"] if args.writing else []),
                        *(["-TestBuilder"] if args.builder else []),
                        *(["-TestRegions"] if args.regions else []),
                        *(["-TestTravelators"] if args.travelators else []),
                        *(["-TestDoors"] if args.doors else []),
                        *(["-TestWorldBuilders"] if args.world_builders else []),
                        *(["-TestMap"] if args.map else []),
                    ],
                    cwd=desktop,
                    env=environment,
                    check=True,
                    timeout=240,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                if not failures.empty():
                    raise failures.get()
                if restart is not None:
                    restart.check()
                print(result.stdout)
                if observer is not None:
                    deadline = time.monotonic() + 2
                    while time.monotonic() < deadline:
                        started = {
                            (note["senderId"], note["keyId"])
                            for note in notes
                            if note["on"]
                        }
                        stopped = {
                            (note["senderId"], note["keyId"])
                            for note in notes
                            if not note["on"]
                        }
                        if started <= stopped:
                            break
                        time.sleep(0.01)
                    registry = json.loads(
                        (data / "piano_songs.json").read_text(encoding="utf-8")
                    )
                    first_note_times = [
                        min(event[0] for event in song["events"] if event[3])
                        for song in registry.values()
                        if any(event[3] for event in song["events"])
                    ]
                    print(f"Recorded first note offsets: {first_note_times} ms.")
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
                    assert all(note["keyId"] == "KeyA" for note in live), live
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
                stop.set()
                if peer is not None:
                    peer.close()
                if restart is not None:
                    restart.close()
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)


if __name__ == "__main__":
    main()
