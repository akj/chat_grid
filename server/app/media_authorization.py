"""Reconcile changed LiveKit grants and retired connection identities off the world gate."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import time
from typing import Any

from livekit import api

LOGGER = logging.getLogger("chgrid.media_authorization")
TOKEN_TTL_SECONDS = 15 * 60
RECHECK_SECONDS = 30


@dataclass
class _Change:
    publish: bool | None
    expires_at: float
    due: float = 0
    failures: int = 0


class MediaAuthorization:
    """Apply current grants and retry retired/restricted identities through token expiry.

    Normal authorized users require no polling. A retired identity is removed
    repeatedly while an earlier JWT could still join a self-hosted media server.
    """

    def __init__(self, url: str, key: str, secret: str, room: str) -> None:
        self._credentials = (url, key, secret)
        self._room = room
        self._changes: dict[str, _Change] = {}
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._api: Any = None

    def change(self, identity: str, publish: bool | None, expires_at: float) -> None:
        """Queue a grant change, or retirement when publish is None, without network I/O."""
        if not expires_at:
            return
        previous = self._changes.get(identity)
        if previous and previous.publish is None:
            publish = None
        self._changes[identity] = _Change(publish, expires_at)
        self._wake.set()

    def start(self) -> None:
        """Start the sole bounded reconciliation worker when media is configured."""
        if self._credentials[0] and self._task is None:
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        """Cancel retries and release the media administration HTTP session."""
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None
        if self._api:
            await self._api.aclose()
            self._api = None

    async def _apply(self, identity: str, change: _Change) -> None:
        if self._api is None:
            self._api = api.LiveKitAPI(*self._credentials)
        try:
            async with asyncio.timeout(3):
                if change.publish is None:
                    await self._api.room.remove_participant(
                        api.RoomParticipantIdentity(room=self._room, identity=identity)
                    )
                else:
                    await self._api.room.update_participant(
                        api.UpdateParticipantRequest(
                            room=self._room,
                            identity=identity,
                            permission=api.ParticipantPermission(
                                can_publish=change.publish,
                                can_subscribe=True,
                                can_publish_data=False,
                            ),
                        )
                    )
        except api.TwirpError as exc:
            if exc.code != "not_found":
                raise
            # A token may have been issued before its participant joins. Keep
            # restrictive work queued until the last issued token has expired.
            if change.publish is True and time.monotonic() <= change.expires_at:
                raise

    async def reconcile(self) -> None:
        """Apply at most eight due changes concurrently, preserving newer operations."""
        now = time.monotonic()
        due = [
            (key, value) for key, value in self._changes.items() if value.due <= now
        ][:8]
        await asyncio.gather(*(self._reconcile_one(key, value) for key, value in due))

    async def _reconcile_one(self, identity: str, change: _Change) -> None:
        try:
            await self._apply(identity, change)
        except Exception as exc:
            change.failures += 1
            change.due = time.monotonic() + min(30, 2 ** min(change.failures, 5))
            LOGGER.warning(
                "media authorization pending identity=%s operation=%s attempt=%s error=%s",
                identity,
                "remove" if change.publish is None else "grants",
                change.failures,
                type(exc).__name__,
            )
            return
        if self._changes.get(identity) is not change:
            return
        if change.failures:
            LOGGER.info("media authorization recovered identity=%s", identity)
        change.failures = 0
        if change.publish is True or time.monotonic() > change.expires_at:
            del self._changes[identity]
        else:
            change.due = time.monotonic() + RECHECK_SECONDS

    async def _run(self) -> None:
        while True:
            self._wake.clear()
            await self.reconcile()
            delay = min(
                (
                    max(0, entry.due - time.monotonic())
                    for entry in self._changes.values()
                ),
                default=RECHECK_SECONDS,
            )
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=delay)
            except TimeoutError:
                pass
