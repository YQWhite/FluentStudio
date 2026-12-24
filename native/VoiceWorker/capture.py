"""Bounded per-person speech capture. Never connects to an audio output device."""
from collections import deque
from pathlib import Path
import json
import queue
import threading
import time
import uuid
import wave

import numpy as np


class SpeechCapture:
    def __init__(self, directory, send):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.send = send
        self.queue = queue.Queue(maxsize=250)
        self.tracks = {}
        self.error = False
        self.thread = threading.Thread(target=self.run, name="person-recording", daemon=True)
        self.thread.start()

    def push(self, audio, people):
        if self.error:
            return
        try:
            self.queue.put_nowait((time.time() * 1000, audio, people))
        except queue.Full:
            self.error = True
            self.send({"event": "capture-error", "error": "录音写入过慢，已停止捕获，请检查磁盘后重新连接。"})

    def finish(self, key):
        state = self.tracks.get(key)
        if not state or not state.get("output"):
            return
        state["output"].close()
        state["output"] = None
        result = state.pop("recording")
        result["end"] = result["start"] + state["frames"] * 20
        result["peaks"] = state["peaks"]
        if state["frames"] >= 8:
            # Write metadata before notifying the host, so interrupted shutdown
            # or a failed index write can be recovered without guessing WAVs.
            pending = self.directory / "pending-recordings"
            pending.mkdir(exist_ok=True)
            target = pending / (result["id"] + ".json")
            temporary = target.with_suffix(".tmp")
            temporary.write_text(json.dumps({"version": 1, "recording": result}), encoding="utf-8")
            temporary.replace(target)
            self.send({"event": "recording", "recording": result})
        else:
            (self.directory / (result["id"] + ".wav")).unlink(missing_ok=True)

    def run(self):
        try:
            while True:
                item = self.queue.get()
                if item is None:
                    break
                now, audio, people = item
                for key in list(self.tracks):
                    if key not in people or self.tracks[key].get("uid") != people[key].get("uid"):
                        self.finish(key)
                        self.tracks.pop(key, None)
                for key, person in people.items():
                    if not person.get("uid") or person.get("identityConflict") or not person.get("inChannel"):
                        continue
                    pcm = audio.get(key, bytes(1920))
                    state = self.tracks.setdefault(key, {"uid": person["uid"], "pre": deque(maxlen=10)})
                    speaking = person.get("speaking") and person.get("connected") and person.get("published") and person.get("micMuted") is not True
                    if speaking and not state.get("output"):
                        clip_id = str(uuid.uuid4())
                        output = wave.open(str(self.directory / (clip_id + ".wav")), "wb")
                        output.setnchannels(1); output.setsampwidth(2); output.setframerate(48000)
                        state.update(output=output, frames=0, peaks=[], peak=0, recording={
                            "id": clip_id, "start": now - len(state["pre"]) * 20,
                            "bot": key[0], "uid": person["uid"], "name": person.get("name", ""),
                            "channel": person.get("channel", "")})
                        for prior in state["pre"]:
                            self.write(state, prior)
                        state["pre"].clear()
                    if state.get("output"):
                        self.write(state, pcm)
                        if not speaking or state["frames"] >= 750:
                            self.finish(key)
                    else:
                        state["pre"].append(pcm)
        except Exception:
            self.error = True
            self.send({"event": "capture-error", "error": "录音写入失败，请检查磁盘空间与目录权限。"})
        finally:
            for key in list(self.tracks):
                self.finish(key)

    @staticmethod
    def write(state, pcm):
        state["output"].writeframesraw(pcm)
        state["frames"] += 1
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32)
        state["peak"] = max(state["peak"], float(np.max(np.abs(samples))) / 32768 if len(samples) else 0)
        if state["frames"] % 5 == 0:
            state["peaks"].append(round(state["peak"], 3)); state["peak"] = 0

    async def close(self):
        import asyncio
        await asyncio.to_thread(self.queue.put, None)
        await asyncio.to_thread(self.thread.join, 5)
