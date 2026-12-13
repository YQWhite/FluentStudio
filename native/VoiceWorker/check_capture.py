"""Offline acceptance of independent players, overlap, channel identity and WAV finalization."""
import tempfile
from pathlib import Path
import wave
import time
import numpy as np
import asyncio

from capture import SpeechCapture


async def check():
    events = []
    with tempfile.TemporaryDirectory() as folder:
        capture = SpeechCapture(folder, events.append)
        people = {(side, str(index)): {"uid": f"{side}-{index}", "rtc": str(index), "name": f"Player {side}-{index}",
                    "channel": f"room-{side}", "inChannel": True, "connected": True, "published": True,
                    "micMuted": False, "speaking": True} for side in "AB" for index in range(7)}
        pcm = (np.sin(np.arange(960) / 48000 * np.pi * 2 * 220) * 12000).astype("<i2").tobytes()
        for frame in range(55):
            capture.push({key: pcm for key in people}, people)
            time.sleep(.002)
        quiet = {key: {**person, "speaking": False} for key, person in people.items()}
        capture.push({key: bytes(1920) for key in people}, quiet)
        await capture.close()
        clips = [event["recording"] for event in events if event["event"] == "recording"]
        assert len(clips) == 14, events
        assert len({clip["id"] for clip in clips}) == 14
        assert {clip["channel"] for clip in clips} == {"room-A", "room-B"}
        assert max(clip["start"] for clip in clips) - min(clip["start"] for clip in clips) < 1
        for clip in clips:
            with wave.open(str(Path(folder) / (clip["id"] + ".wav")), "rb") as audio:
                assert audio.getnchannels() == 1 and audio.getframerate() == 48000
                assert audio.getnframes() == 56 * 960
            assert max(clip["peaks"]) > .3
        print('{"passed":true,"independentTracks":14,"bothBots":true,"overlapAligned":true}')


asyncio.run(check())
