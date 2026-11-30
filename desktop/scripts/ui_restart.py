"""Coordinate an isolated server restart with the running native UI smoke test."""

from __future__ import annotations

import json
from pathlib import Path
import queue
import subprocess
import threading
import time
from collections.abc import Callable
from typing import Any

from websockets.sync.client import connect


class RestartFixture:
    """Restart only the fixture process and observe real post-resume traffic."""

    def __init__(
        self,
        directory: Path,
        port: int,
        state_file: Path,
        item_id: str,
        spawn: Callable[[], subprocess.Popen[Any]],
        process: subprocess.Popen[Any],
        expected_disconnect: threading.Event,
    ) -> None:
        self.directory = directory
        directory.mkdir()
        self.port = port
        self.state_file = state_file
        self.item_id = item_id
        self.spawn = spawn
        self.process = process
        self.expected_disconnect = expected_disconnect
        self.stop = threading.Event()
        self.lock = threading.Lock()
        self.errors: queue.Queue[Exception] = queue.Queue()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> None:
        """Begin the handshake before the UI asks for a restart."""
        self.thread.start()

    def _wait(self, name: str, seconds: int = 30, require_server: bool = False) -> None:
        deadline = time.monotonic() + seconds
        while not (self.directory / name).exists():
            if require_server and self.process.poll() is not None:
                raise AssertionError("The restarted server exited")
            if self.stop.wait(0.05):
                raise InterruptedError("Restart fixture cancelled")
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Native restart marker {name} was not reached")

    def _run(self) -> None:
        try:
            self._wait("request", 120)
            deadline = time.monotonic() + 5
            while True:
                document = json.loads(self.state_file.read_text(encoding="utf-8"))
                items = (
                    document.get("items", [])
                    if isinstance(document, dict)
                    else document
                )
                if any(
                    item["id"] == self.item_id and item["title"] == "Renamed Beacon"
                    for item in items
                ):
                    break
                if time.monotonic() >= deadline:
                    raise AssertionError(
                        "The edited world was not persisted before restart"
                    )
                if self.stop.wait(0.05):
                    return
            self.expected_disconnect.set()
            self.process.terminate()
            self.process.wait(timeout=5)
            (self.directory / "stopped").touch()
            # The GUI must see a failed retry while this server is still offline.
            self._wait("retry")
            with self.lock:
                if self.stop.is_set():
                    return
                self.process = self.spawn()
            self._wait("resumed", 45, require_server=True)
            if self.process.poll() is not None:
                raise AssertionError("The restarted server exited")
            url = f"ws://127.0.0.1:{self.port}/native-ui/ws"
            with connect(
                url, origin=f"http://127.0.0.1:{self.port}", open_timeout=5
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
                deadline = time.monotonic() + 12
                while True:
                    packet = json.loads(
                        peer.recv(timeout=max(0.1, deadline - time.monotonic()))
                    )
                    if packet["type"] == "welcome":
                        break
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Observer did not join the restarted grid")
                assert any(
                    item["id"] == self.item_id and item["title"] == "Renamed Beacon"
                    for item in packet["items"]
                ), "Restart lost the persisted world edit"
                actor = next(
                    user
                    for user in packet["users"]
                    if (user.get("nickname") or "").lower() == "nativeui"
                )
                origin = (actor["x"], actor["y"], actor["z"])
                peer.send(json.dumps({"type": "welcome_ready"}))
                peer.send(
                    json.dumps(
                        {
                            "type": "chat_submit",
                            "requestId": "restart-chat",
                            "message": "Restart fixture chat",
                        }
                    )
                )
                moved = False
                deadline = time.monotonic() + 30
                while not self.stop.is_set() and time.monotonic() < deadline:
                    try:
                        update = json.loads(peer.recv(timeout=0.25))
                    except TimeoutError:
                        continue
                    if (
                        update["type"] != "update_position"
                        or update["id"] != actor["id"]
                    ):
                        continue
                    position = (update["x"], update["y"], update["z"])
                    if not moved and position != origin:
                        assert (
                            position[2] == origin[2]
                            and max(
                                abs(position[0] - origin[0]),
                                abs(position[1] - origin[1]),
                            )
                            == 1
                        ), "Post-reconnect step was not one authoritative cell"
                        moved = True
                        (self.directory / "moved").touch()
                    elif moved and position == origin:
                        (self.directory / "returned").touch()
                        return
                raise TimeoutError(
                    "Post-reconnect authoritative movement did not complete"
                )
        except Exception as error:
            if not self.stop.is_set():
                self.errors.put(error)
                (self.directory / "error").write_text(str(error), encoding="utf-8")

    def check(self) -> None:
        """Require both GUI movement receipts and no coordinator failure."""
        if not self.errors.empty():
            raise self.errors.get()
        if not (self.directory / "returned").exists():
            raise AssertionError("The reconnect scenario did not complete")

    def close(self) -> None:
        """Stop only the fixture-owned process, including a replacement process."""
        self.stop.set()
        with self.lock:
            process = self.process
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        self.thread.join(timeout=5)
