"""Check grid-side permission changes on the real participants in test_voice.py."""

import asyncio
import os
import time

from livekit import api

from app.media_authorization import MediaAuthorization


async def main():
    url = os.environ["CHATGRID_TEST_VOICE_URL"]
    secret = os.environ["CHATGRID_TEST_VOICE_API_SECRET"]
    room = "native-test"
    grid = MediaAuthorization(url, "chatgridtest", secret, room)
    speaker = api.RoomParticipantIdentity(room=room, identity="speaker")
    expiry = time.monotonic() + 180
    try:
        async with api.LiveKitAPI(url, "chatgridtest", secret) as sfu:
            assert (await sfu.room.get_participant(speaker)).permission.can_publish
            for publish in [False, True]:
                grid.change(speaker.identity, publish, expiry)
                await grid.reconcile()
                participant = await sfu.room.get_participant(speaker)
                assert participant.permission.can_publish == publish
                assert participant.permission.can_subscribe
            grid.change(speaker.identity, None, expiry)
            await grid.reconcile()
            members = await sfu.room.list_participants(
                api.ListParticipantsRequest(room=room)
            )
            assert {person.identity for person in members.participants} == {"listener"}
    finally:
        await grid.stop()


if __name__ == "__main__":
    asyncio.run(asyncio.wait_for(main(), timeout=20))
