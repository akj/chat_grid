"""Own the grid's named sound resources, upload sessions, and backing files."""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Callable
from dataclasses import dataclass
from hashlib import sha256
import json
import logging
import os
from pathlib import Path, PurePath
import re
import random
import secrets
import time
from typing import TYPE_CHECKING, Literal
from uuid import uuid4

from pydantic import BaseModel, Field
from .protocol_models.library import SoundLibraryRequest as SoundLibraryRequest
from .protocol_models.library import (
    MAX_CHUNK_BYTES as MAX_CHUNK_BYTES,
    MAX_SOUND_NAME_LENGTH,
    SoundLibraryResult as SoundLibraryResult,
    SoundLibraryUpdate as SoundLibraryUpdate,
)

from .sound_sources import (
    MAX_PLAYLIST_BYTES,
    MAX_PLAYLIST_ENTRIES,
    MAX_URL_LENGTH,
    PlaylistEntry,
    SoundKind,
    SoundSourceError,
    SoundSourceUnavailable,
    inspect_upload,
    playlist_entries,
    probe_sound,
    public_sound_url,
)
from .state_files import read_state_text, set_aside_unreadable, write_json_atomic


LINK_PERMISSION = "world.sound.link"
UPLOAD_PERMISSION = "world.sound.upload"
if TYPE_CHECKING:
    pass

DEFAULT_UPLOAD_BYTES = 25_000_000
MAX_CATALOG_BYTES = 512_000
UPLOAD_TIMEOUT = 300
LOGGER = logging.getLogger("chgrid.server.sounds")
BUILTIN_RECORDINGS = {
    "clock": "Clock tick",
    "curtain": "Curtain",
    "door_close": "Door close",
    "door_open": "Door open",
    "elevator_close": "Elevator close",
    "elevator_down": "Elevator down",
    "elevator_inside": "Elevator interior",
    "elevator_open": "Elevator open",
    "elevator_up": "Elevator up",
    "fence": "Fence",
    "glass": "Glass",
    "roll": "Dice roll",
    "spin": "Spin",
    "teleport": "Teleport arrival",
    "teleport_start": "Teleport departure",
    "travelator_entrance": "Travelator entrance",
    "travelator_slide": "Travelator slide",
    "travelator_start": "Travelator start",
    "wall": "Wall",
    "whirr": "Whirr",
    "whiteboard": "Whiteboard",
}


class SoundResource(BaseModel):
    """A stable ID and its current playable source."""

    id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,95}$")
    name: str = Field(min_length=1, max_length=MAX_SOUND_NAME_LENGTH)
    source: Literal["builtin", "link", "upload", "playlist"]
    members: list[str] | None = Field(
        default=None, min_length=1, max_length=MAX_PLAYLIST_ENTRIES
    )
    kind: SoundKind
    url: str | None = Field(default=None, max_length=MAX_URL_LENGTH)
    entries: list[PlaylistEntry] | None = None
    warning: str | None = None
    duration: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    blob: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    mime: str | None = None
    # Percent; None is full volume, so saves of untouched sounds stay unchanged.
    volume: int | None = Field(default=None, ge=0, le=100)


@dataclass
class _Upload:
    owner: str
    filename: str
    name: str
    path: Path
    previous: SoundResource | None
    updated: float
    size: int = 0


class SoundLibrary:
    """Manage validated resources and their optional content-addressed uploads."""

    def __init__(
        self,
        *,
        state_file: Path | None,
        blob_dir: Path | None,
        builtin_ambiances: dict[str, tuple[str, str]] | None = None,
        url_prefix: str = "/auth/session/sounds/",
        max_upload_bytes: int = DEFAULT_UPLOAD_BYTES,
        chunk_bytes: int = MAX_CHUNK_BYTES,
    ) -> None:
        """Load the current catalog and retain an external blob store for restores."""
        self.state_file = state_file
        self.blob_dir = blob_dir
        self.url_prefix = url_prefix
        self.max_upload_bytes = max_upload_bytes
        self.chunk_bytes = max(0, min(MAX_CHUNK_BYTES, chunk_bytes))
        self.interaction_secret = secrets.token_bytes(32)
        self.builtins = {
            f"builtin-{key}": SoundResource(
                id=f"builtin-{key}",
                name=title,
                source="builtin",
                kind="recording",
                url=f"/sounds/{key}.ogg",
            )
            for key, title in BUILTIN_RECORDINGS.items()
        }
        for key, (title, url) in (builtin_ambiances or {}).items():
            identifier = f"builtin-ambiance-{key}"
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,95}", identifier):
                continue
            self.builtins[identifier] = SoundResource(
                id=identifier,
                name=title,
                source="builtin",
                kind="recording",
                url=url,
            )
        self.resources: dict[str, SoundResource] = {}
        self._resolved: dict[str, list[PlaylistEntry]] = {}
        self._uploads: dict[str, _Upload] = {}
        self._probes = 0
        self._storage_unreadable = False
        if state_file is not None:
            try:
                if (contents := read_state_text(state_file)) is not None:
                    self.restore_state(json.loads(contents))
            except (OSError, ValueError) as exc:
                if not set_aside_unreadable(state_file, exc):
                    self.state_file = None
                    self.blob_dir = None
                    self._storage_unreadable = True

    def dump_state(self) -> list[dict]:
        """Return authored source data for saves and checkpoints."""
        return [
            entry.model_dump(exclude_none=True) for entry in self.resources.values()
        ]

    def restore_state(self, raw: object) -> None:
        """Restore catalog metadata without requiring historical audio bytes."""
        if not isinstance(raw, list):
            raise SoundSourceError("Sound library state must be a list.")
        loaded: dict[str, SoundResource] = {}
        for value in raw:
            resource = SoundResource.model_validate(value)
            if (
                resource.id in loaded
                or resource.id in self.builtins
                or resource.source == "builtin"
            ):
                raise SoundSourceError("Sound resource IDs must be unique.")
            if resource.source == "playlist":
                if (
                    resource.kind != "playlist"
                    or not resource.members
                    or resource.entries
                    or resource.url
                    or resource.blob
                ):
                    raise SoundSourceError("A library playlist needs sound references.")
            elif resource.members is not None:
                raise SoundSourceError(
                    "Only library playlists can contain sound references."
                )
            if resource.source == "link":
                if not resource.url:
                    raise SoundSourceError("A linked sound needs a public URL.")
                public_sound_url(resource.url)
            if (
                resource.source == "upload"
                and resource.kind == "recording"
                and not resource.blob
            ):
                raise SoundSourceError("An uploaded recording needs a file.")
            for entry in resource.entries or []:
                public_sound_url(entry.url)
            loaded[resource.id] = resource
        self._validate_size(loaded)
        self.resources = loaded
        self._resolved.clear()

    def playlist_entries(self, resource: SoundResource) -> list[PlaylistEntry]:
        """Resolve saved references once per catalog revision, outside playback ticks."""
        if not resource.members:
            return resource.entries or []
        if resource.id not in self._resolved:
            entries = []
            for identifier in resource.members:
                member = self.find(identifier)
                if (
                    not member
                    or member.kind == "playlist"
                    or (member.warning and member.kind == "recording")
                    or not (url := self.playable_url(member))
                ):
                    continue
                duration = member.duration
                if member.source == "builtin" and url.startswith("/sounds/"):
                    from .version import VERSION_FILE

                    try:
                        _, duration = inspect_upload(
                            VERSION_FILE.parent / url.lstrip("/")
                        )
                    except (OSError, SoundSourceError):
                        pass
                entries.append(
                    PlaylistEntry(
                        title=member.name,
                        url=url,
                        kind=member.kind,
                        duration=duration,
                        gain=self.gain(f"sound:{identifier}"),
                    )
                )
            self._resolved[resource.id] = entries
        return self._resolved[resource.id]

    def save_playlist(
        self, previous: SoundResource | None, name: str, members: list[str]
    ) -> str:
        """Publish one complete editing draft after rechecking its current members."""
        if not members or len(members) > MAX_PLAYLIST_ENTRIES:
            raise SoundSourceError(
                f"Choose between 1 and {MAX_PLAYLIST_ENTRIES} sounds."
            )
        for identifier in members:
            self.validate_member(f"sound:{identifier}")
        resource = SoundResource(
            id=previous.id if previous else uuid4().hex,
            source="playlist",
            kind="playlist",
            name=self._name(name),
            members=members,
            volume=previous.volume if previous else None,
        )
        self._save(resource)
        return resource.id

    def replace_members(self, old: str, new: str) -> int:
        """Replace every occurrence atomically, keeping the list order and duplicates."""
        edits = {}
        count = 0
        for resource in self.resources.values():
            if resource.members and old in resource.members:
                self.validate_member(f"sound:{new}")
                count += resource.members.count(old)
                edits[resource.id] = resource.model_copy(
                    update={
                        "members": [
                            new if member == old else member
                            for member in resource.members
                        ]
                    }
                )
        if edits:
            self._commit({**self.resources, **edits})
        return count

    def find(self, identifier: str) -> SoundResource | None:
        """Return the current resource entry for an ID."""
        return self.resources.get(identifier) or self.builtins.get(identifier)

    def display_name(self, reference: object) -> str | None:
        """A `sound:` reference's library name, or Missing sound; None for anything else."""
        if not isinstance(reference, str) or not reference.startswith("sound:"):
            return None
        resource = self.find(reference[6:])
        return resource.name if resource else "Missing sound"

    def resolve(self, reference: str) -> str:
        """Resolve recordings and streams and leave existing sound URLs intact."""
        if not reference.startswith("sound:"):
            return reference
        resource = self.find(reference[6:])
        return self.playable_url(resource) if resource else ""

    def one_shot_entries(self, reference: str) -> list[PlaylistEntry]:
        """Return currently usable recording entries for one-shot playback."""
        resource = (
            self.find(reference.removeprefix("sound:"))
            if reference.startswith("sound:")
            else None
        )
        if resource is None:
            if reference and not reference.startswith("sound:"):
                return [PlaylistEntry(title=reference, url=reference, kind="recording")]
            return []
        if resource.kind == "recording":
            url = self.playable_url(resource)
            return (
                [
                    PlaylistEntry(
                        title=resource.name,
                        url=url,
                        kind="recording",
                        duration=resource.duration,
                    )
                ]
                if url and resource.warning is None
                else []
            )
        if resource.kind != "playlist":
            return []
        # Composed entries resolve from checked library resources. An imported
        # entry needs a declared duration or an independently verified source.
        verified_urls: set[str] | None = None
        eligible = []
        for entry in self.playlist_entries(resource):
            if entry.kind != "recording" or not entry.url:
                continue
            if not resource.members and not entry.duration:
                # Old imports may have guessed the kind from a filename suffix.
                if verified_urls is None:
                    verified_urls = {
                        url
                        for sound in self.resources.values()
                        if sound.kind == "recording" and not sound.warning
                        if (url := self.playable_url(sound))
                    }
                if entry.url not in verified_urls:
                    continue
            eligible.append(entry)
        return eligible

    def resolve_one_shot(
        self,
        reference: str,
        entry: PlaylistEntry | None = None,
        volume: int = 100,
    ) -> tuple[str, float | None]:
        """Resolve an eligible one-shot choice to a URL and combined playback gain."""
        eligible = self.one_shot_entries(reference)
        if entry is None:
            if not eligible:
                raise SoundSourceError("Choose a recording from the sound library.")
            chosen = eligible[0] if len(eligible) == 1 else random.choice(eligible)  # nosec B311
        else:
            match = next(
                (candidate for candidate in eligible if candidate == entry),
                None,
            )
            if match is None:
                raise SoundSourceError(
                    "That playlist recording is no longer available."
                )
            chosen = match
        resource = self.find(reference[6:]) if reference.startswith("sound:") else None
        library_gain = (
            (resource.volume / 100) if resource and resource.volume is not None else 1
        )
        entry_gain = chosen.gain if chosen.gain is not None else 1
        gain = library_gain * entry_gain * volume / 100
        return chosen.url, None if gain == 1 else gain

    def gain(self, reference: str, volume: int = 100) -> float | None:
        """Return the playback gain for a library sound at a percent volume.

        None means full volume, so packets leave the field out.
        """
        resource = self.find(reference[6:]) if reference.startswith("sound:") else None
        own = resource.volume if resource and resource.volume is not None else 100
        percent = own * volume
        return None if percent == 10000 else percent / 10000

    def playable_url(self, resource: SoundResource) -> str:
        """Return a playback URL if the required source is present."""
        if resource.blob:
            return (
                f"{self.url_prefix}{resource.blob}"
                if self.blob_exists(resource)
                else ""
            )
        return "" if resource.kind == "playlist" else resource.url or ""

    def validate_reference(
        self, reference: str, *, continuous: bool, allow_playlist: bool = False
    ) -> None:
        """Recheck picker choices at the time a builder applies the assignment."""
        if not reference.startswith("sound:"):
            return
        sound = self.find(reference[6:])
        if sound is None or sound.blob and not self.blob_exists(sound):
            raise SoundSourceError("That sound is no longer available.")
        if continuous and sound.kind == "playlist" and not self.playlist_entries(sound):
            raise SoundSourceError(
                "Choose a playlist with playable entries for this sound."
            )
        if not continuous:
            if sound.kind == "recording" and not self.one_shot_entries(reference):
                raise SoundSourceError("That recording is no longer available.")
            if sound.kind == "stream":
                raise SoundSourceError("Choose a recording for this sound.")
            if sound.kind == "playlist":
                if not allow_playlist:
                    raise SoundSourceError("Choose a recording for this sound.")
                if not self.one_shot_entries(reference):
                    raise SoundSourceError(
                        "This playlist has no available recordings. Add a recording or choose another sound."
                    )

    def validate_ambiance(self, reference: str, what: str = "ambiance") -> None:
        """Check a continuous world sound, including playlists with usable entries."""
        self.validate_reference(reference, continuous=True)
        resource = self.find(reference.removeprefix("sound:"))
        if (
            resource
            and resource.kind == "playlist"
            and not self.playlist_entries(resource)
        ):
            raise SoundSourceError(
                f"Choose a playlist with playable entries for this {what}."
            )

    def validate_member(self, reference: str) -> None:
        """Prevent nesting when adding or replacing a playlist member."""
        self.validate_reference(reference, continuous=True)
        sound = self.find(reference.removeprefix("sound:"))
        if sound is not None and sound.kind == "playlist":
            raise SoundSourceError(
                "Choose a recording or live stream as a playlist entry."
            )

    def blob_exists(self, resource: SoundResource) -> bool:
        """Check whether this grid still has the exact uploaded recording."""
        return bool(
            self.blob_dir
            and resource.blob
            and (self.blob_dir / resource.blob).is_file()
        )

    def blob_asset(self, identifier: str) -> tuple[Path, str] | None:
        """Find a currently published upload by its immutable content hash."""
        if self.blob_dir is None or not re.fullmatch(r"[0-9a-f]{64}", identifier):
            return None
        resource = next(
            (sound for sound in self.resources.values() if sound.blob == identifier),
            None,
        )
        if resource is None or not resource.mime or not self.blob_exists(resource):
            return None
        return self.blob_dir / identifier, resource.mime

    def catalog(
        self,
        purpose: str = "manage",
        capabilities: tuple[bool, bool] | None = None,
    ) -> list[dict]:
        """Project ordered picker rows with current playback and management affordances."""
        resources = [*self.builtins.values(), *self.resources.values()]
        rows = []
        for entry in sorted(
            resources,
            key=lambda sound: (
                sound.source != "builtin",
                sound.name.casefold(),
                sound.id,
            ),
        ):
            if purpose == "one-shot":
                eligible_count = len(self.one_shot_entries(f"sound:{entry.id}"))
                if not eligible_count:
                    continue
            else:
                eligible_count = None
            if purpose == "member" and entry.kind == "playlist":
                continue
            if purpose != "manage" and entry.blob and not self.blob_exists(entry):
                continue
            row = entry.model_dump(
                exclude={"blob", "url", "mime", "members"}, exclude_none=True
            )
            if entry.members:
                resolved = self.playlist_entries(entry)
                row["entries"] = [e.model_dump(exclude_none=True) for e in resolved]
                if len(resolved) < len(entry.members):
                    row["warning"] = "One or more playlist entries are unavailable."
            if purpose == "one-shot" and entry.kind == "playlist":
                row["eligibleCount"] = eligible_count
            if url := self.playable_url(entry):
                row["url"] = url
            if entry.blob and not self.blob_exists(entry):
                row["warning"] = "The uploaded recording is missing."
            if capabilities is not None:
                editable = self._can_modify(entry, capabilities)
                row.update(canEdit=editable, canRemove=editable)
                if editable and entry.source == "link":
                    row["sourceUrl"] = entry.url
            rows.append(row)
        return rows

    async def handle(
        self,
        request: SoundLibraryRequest,
        *,
        owner: str,
        capabilities: Callable[[], tuple[bool, bool]],
        usages: Callable[[str], list[str]],
        rate_allowed: Callable[[], bool],
    ) -> tuple[SoundLibraryResult, bool]:
        """Apply a management intent and report whether to publish an update."""
        result = SoundLibraryResult(requestId=request.requestId)
        action = request.action
        self._expire_uploads()
        try:
            if action == "list":
                can_link, can_upload = capabilities()
                result.sounds = self.catalog(request.purpose, (can_link, can_upload))
                if request.purpose == "manage":
                    for row in result.sounds:
                        row["useCount"] = len(usages(row["id"]))
                result.canAddLink = can_link
                result.canUpload = (
                    can_upload and self.blob_dir is not None and self.chunk_bytes > 0
                )
                result.maxUploadBytes = self.max_upload_bytes
                result.fields = [
                    {
                        "id": "name",
                        "label": "Name",
                        "tooltip": "Name this sound in the shared library.",
                        "valueType": "text",
                        "minLength": 1,
                        "maxLength": MAX_SOUND_NAME_LENGTH,
                    },
                    {
                        "id": "volume",
                        "label": "Volume",
                        "tooltip": "How loud this sound plays everywhere it is used, as a percent.",
                        "valueType": "number",
                        "range": {"min": 0, "max": 100, "step": 1},
                    },
                    {
                        "id": "url",
                        "label": "Public audio URL",
                        "tooltip": "Use a public audio recording, stream or playlist URL.",
                        "valueType": "text",
                        "minLength": 1,
                        "maxLength": MAX_URL_LENGTH,
                    },
                ]
                return result, False
            if action == "cancel_upload":
                self._abort_upload(request.uploadId, owner)
                return result, False
            if action not in {"upload_chunk", "finish_upload"} and not rate_allowed():
                raise SoundSourceError(
                    "Wait before making another sound library change."
                )
            if action in {"begin_upload", "upload_chunk", "finish_upload"}:
                self._require(capabilities()[1])
                return self._handle_upload(owner, request, result)
            resource = self.find(request.soundId or "")
            if action == "add_link":
                self._require(capabilities()[0])
                replacement = await self._linked_resource(request, None)
                self._require(capabilities()[0])
                self._save(replacement)
                result.soundId = replacement.id
                result.message = replacement.warning or "Sound added."
                return result, True
            if resource is None:
                raise SoundSourceError("That sound is no longer available.")
            self._require(self._can_modify(resource, capabilities()))
            if action == "replace_link":
                self._require(resource.source == "link")
                replacement = await self._linked_resource(request, resource)
                self._require(capabilities()[0])
                if self.find(resource.id) != resource:
                    raise SoundSourceError("Sound changed. Review and retry.")
                if replacement.kind != resource.kind and usages(resource.id):
                    raise SoundSourceError(
                        "Choose the same source type while this sound is in use."
                    )
                self._save(replacement)
                result.message = replacement.warning or "Sound replaced."
            elif action == "test":
                replacement = await self._test(resource, keep_invalid=True)
                self._require(self._can_modify(resource, capabilities()))
                if self.find(resource.id) != resource:
                    raise SoundSourceError("Sound changed. Review and retry.")
                result.message = replacement.warning or "Sound source is available."
                result.ok = replacement.warning is None
                if replacement == resource:
                    return result, False
                self._save(replacement)
            elif action == "rename":
                self._save(
                    resource.model_copy(update={"name": self._name(request.name)})
                )
                result.message = "Sound renamed."
            elif action == "set_volume":
                volume = request.volume
                if volume is None or not 0 <= volume <= 100:
                    raise SoundSourceError("Volume must be 0 to 100 percent.")
                self._save(
                    resource.model_copy(
                        update={"volume": None if volume == 100 else volume}
                    )
                )
                result.message = f"Volume set to {volume} percent."
            elif action == "remove":
                used_by = usages(resource.id)
                if used_by:
                    raise SoundSourceError(
                        f"This sound is used by {len(used_by)} sound fields. Assign a replacement before removing it."
                    )
                self._remove(resource)
                result.message = "Sound removed."
            result.soundId = resource.id
            return result, True
        except (SoundSourceError, OSError) as exc:
            if action in {"upload_chunk", "finish_upload"}:
                self._abort_upload(request.uploadId, owner)
            result.ok = False
            result.message = (
                str(exc)
                if isinstance(exc, SoundSourceError)
                else "The grid could not save the sound. Try again."
            )
            return result, False

    @staticmethod
    def _name(value: str | None) -> str:
        value = (value or "").strip()
        if not value:
            raise SoundSourceError("Enter a name for the sound.")
        return value

    @staticmethod
    def _require(allowed: bool) -> None:
        if not allowed:
            raise SoundSourceError("You do not have permission to change this sound.")

    @staticmethod
    def _can_modify(resource: SoundResource, capabilities: tuple[bool, bool]) -> bool:
        can_link, can_upload = capabilities
        if resource.source == "playlist":
            return any(capabilities)
        return (resource.source == "link" and can_link) or (
            resource.source == "upload" and can_upload
        )

    def can_modify(self, identifier: str, permissions: tuple[bool, bool]) -> bool:
        """Apply the source-specific permission rule to a resource ID."""
        resource = self.find(identifier)
        return resource is not None and self._can_modify(resource, permissions)

    async def _linked_resource(
        self, request: SoundLibraryRequest, previous: SoundResource | None
    ) -> SoundResource:
        name = self._name(
            request.name
            if request.name is not None
            else previous.name
            if previous
            else None
        )
        url = public_sound_url(request.url or "")
        kind = request.kind or (previous.kind if previous else "recording")
        candidate = SoundResource(
            id=previous.id if previous else uuid4().hex,
            name=name,
            source="link",
            kind=kind,
            url=url,
        )
        return await self._test(candidate, allow_unavailable=kind == "stream")

    async def _test(
        self,
        resource: SoundResource,
        *,
        allow_unavailable: bool = True,
        keep_invalid: bool = False,
    ) -> SoundResource:
        if resource.blob:
            return resource.model_copy(
                update={
                    "warning": None
                    if self.blob_exists(resource)
                    else "The uploaded recording is missing."
                }
            )
        if not resource.url:
            return resource
        if self._probes >= 3:
            raise SoundSourceError(
                "The grid is already testing several links. Try again shortly."
            )
        self._probes += 1
        task = asyncio.create_task(
            asyncio.to_thread(probe_sound, resource.url, resource.kind)
        )

        def release(completed: asyncio.Task) -> None:
            self._probes -= 1
            if not completed.cancelled():
                completed.exception()

        task.add_done_callback(release)
        try:
            _, entries = await asyncio.wait_for(asyncio.shield(task), timeout=10)
        except TimeoutError as exc:
            message = "The audio host took too long to respond."
            if not allow_unavailable:
                raise SoundSourceUnavailable(message) from exc
            return resource.model_copy(update={"warning": message})
        except SoundSourceUnavailable as exc:
            if not allow_unavailable:
                raise
            return resource.model_copy(update={"warning": str(exc)})
        except SoundSourceError as exc:
            if not keep_invalid:
                raise
            return resource.model_copy(update={"warning": str(exc)})
        return resource.model_copy(update={"warning": None, "entries": entries or None})

    def _handle_upload(
        self, owner: str, request: SoundLibraryRequest, result: SoundLibraryResult
    ) -> tuple[SoundLibraryResult, bool]:
        if self.blob_dir is None or self.chunk_bytes <= 0:
            raise SoundSourceError("Sound uploads are disabled on this grid.")
        if request.action == "begin_upload":
            if len(self._uploads) >= 8 or any(
                upload.owner == owner for upload in self._uploads.values()
            ):
                raise SoundSourceError("Finish or cancel a pending sound upload first.")
            previous = self.find(request.soundId) if request.soundId else None
            if request.soundId and (previous is None or previous.source != "upload"):
                raise SoundSourceError("Choose an uploaded sound to replace.")
            name = self._name(
                request.name
                if request.name is not None
                else previous.name
                if previous
                else None
            )
            filename = PurePath(request.filename or "").name
            self.blob_dir.mkdir(parents=True, exist_ok=True)
            upload_id = uuid4().hex
            path = self.blob_dir / f".upload-{upload_id}"
            path.touch(exist_ok=False)
            self._uploads[upload_id] = _Upload(
                owner, filename, name, path, previous, time.monotonic()
            )
            result.uploadId = upload_id
            result.chunkBytes = self.chunk_bytes
            return result, False
        upload = self._uploads.get(request.uploadId or "")
        if upload is None or upload.owner != owner:
            raise SoundSourceError("The upload expired. Start the upload again.")
        upload.updated = time.monotonic()
        if request.action == "upload_chunk":
            try:
                chunk = base64.b64decode(request.data or "", validate=True)
            except (binascii.Error, ValueError) as exc:
                raise SoundSourceError(
                    "An upload chunk was invalid. Start the upload again."
                ) from exc
            if not chunk or len(chunk) > self.chunk_bytes:
                raise SoundSourceError("An upload chunk exceeded the allowed size.")
            if upload.size + len(chunk) > self.max_upload_bytes:
                raise SoundSourceError(
                    f"The maximum upload size is {self.max_upload_bytes / 1_000_000:g} MB."
                )
            with upload.path.open("ab") as stream:
                stream.write(chunk)
            upload.size += len(chunk)
            return result, False
        if (
            upload.previous is not None
            and self.find(upload.previous.id) != upload.previous
        ):
            raise SoundSourceError("Sound changed. Review and retry.")
        identifier = upload.previous.id if upload.previous else uuid4().hex
        if upload.filename.lower().endswith((".m3u", ".m3u8", ".pls")):
            with upload.path.open("rb") as stream:
                entries = playlist_entries(stream.read(MAX_PLAYLIST_BYTES + 1))
            resource = SoundResource(
                id=identifier,
                name=upload.name,
                source="upload",
                kind="playlist",
                entries=entries,
            )
        else:
            mime, duration = inspect_upload(upload.path)
            with upload.path.open("r+b") as stream:
                digest = sha256()
                for chunk in iter(lambda: stream.read(65_536), b""):
                    digest.update(chunk)
                os.fsync(stream.fileno())
            blob = digest.hexdigest()
            resource = SoundResource(
                id=identifier,
                name=upload.name,
                source="upload",
                kind="recording",
                blob=blob,
                mime=mime,
                duration=duration,
            )
        if upload.previous and resource.kind != upload.previous.kind:
            raise SoundSourceError("Replace the sound with the same source type.")
        destination = self.blob_dir / resource.blob if resource.blob else None
        created = destination is not None and not destination.exists()
        if created and destination is not None:
            upload.path.replace(destination)
        try:
            self._save(resource)
        except (SoundSourceError, OSError):
            if created and destination is not None:
                destination.unlink(missing_ok=True)
            raise
        if upload.previous and upload.previous.blob != resource.blob:
            self._purge_blob(upload.previous)
        self._abort_upload(request.uploadId, owner)
        result.soundId = resource.id
        result.message = "Sound uploaded."
        return result, True

    def abort_uploads(self, owner: str) -> None:
        """Discard staged bytes when their websocket closes."""
        for key, upload in tuple(self._uploads.items()):
            if upload.owner == owner:
                self._abort_upload(key, owner)

    def _expire_uploads(self) -> None:
        for key, upload in tuple(self._uploads.items()):
            if time.monotonic() - upload.updated > UPLOAD_TIMEOUT:
                self._abort_upload(key, upload.owner)

    def _abort_upload(self, identifier: str | None, owner: str) -> None:
        if identifier is None:
            return
        upload = self._uploads.get(identifier)
        if upload is not None and upload.owner == owner:
            upload.path.unlink(missing_ok=True)
            del self._uploads[identifier]

    @staticmethod
    def _validate_size(resources: dict[str, SoundResource]) -> None:
        if (
            len(resources) > 500
            or sum(len(sound.model_dump_json()) for sound in resources.values())
            > MAX_CATALOG_BYTES
        ):
            raise SoundSourceError("The sound library is full.")

    def _commit(self, resources: dict[str, SoundResource]) -> None:
        if self._storage_unreadable:
            raise SoundSourceError("Sound library storage is unavailable.")
        self._validate_size(resources)
        if self.state_file is not None:
            write_json_atomic(
                self.state_file,
                [entry.model_dump(exclude_none=True) for entry in resources.values()],
            )
        self.resources = resources
        self._resolved.clear()

    def _save(self, resource: SoundResource) -> None:
        self._commit({**self.resources, resource.id: resource})

    def _remove(self, resource: SoundResource) -> None:
        self._commit(
            {key: entry for key, entry in self.resources.items() if key != resource.id}
        )
        self._purge_blob(resource)

    def _purge_blob(self, resource: SoundResource) -> None:
        if (
            self.blob_dir
            and resource.blob
            and not any(
                sound.blob == resource.blob for sound in self.resources.values()
            )
        ):
            try:
                (self.blob_dir / resource.blob).unlink(missing_ok=True)
            except OSError:
                LOGGER.warning(
                    "Could not clean up replaced recording %s",
                    resource.blob,
                    exc_info=True,
                )
