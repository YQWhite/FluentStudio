"""Local JSON pipe host for Fluent's pinned Oopz SDK. Audio stays in memory."""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from pathlib import Path
import sys
import warnings
import threading

WIRE = sys.stdout
sys.stdout = sys.stderr
warnings.filterwarnings("ignore")
logging.disable(logging.CRITICAL)

from oopz_sdk import OopzConfig, OopzRESTClient
from oopz_sdk.voice_bridge import VoiceBridge
from oopz_sdk.voice_bridge.session import areas, channels
from capture import SpeechCapture
from roster import RosterTeam, RosterSession

WIRE_LOCK = threading.Lock()


def send(value):
    with WIRE_LOCK:
        WIRE.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")
        WIRE.flush()


class CaptureBridge(VoiceBridge):
    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.teams = {side: RosterTeam(side, self.buffer_ms) for side in "AB"}
        folder = os.environ.get("FLUENT_VOICE_RECORDINGS")
        self.capture = SpeechCapture(folder, send) if folder else None

    async def attach(self, side, config, area, channel):
        if self.recorder or self._closed:
            raise RuntimeError("attach requires a live bridge with recording stopped")
        if side not in self.teams or not area or not channel or not config.person_uid:
            raise ValueError("invalid account or channel")
        for key, session in self.sessions.items():
            if key != side and (session.config.person_uid == config.person_uid
                                or (session.area, session.channel) == (area, channel)):
                raise ValueError("A and B require separate accounts and channels")
        await self.detach(side)
        self.teams[side] = RosterTeam(side, self.buffer_ms)
        self.sessions[side] = RosterSession(self.teams[side], config, area, channel)
        self.sessions[side].start()

    def tick(self):
        # The pinned SDK clock remains the single source for every participant.
        # Capture its per-person PCM before any output routing; no monitor is opened.
        audio = {(side, source): pcm for side, team in self.teams.items() for source, pcm in team.tick().items()}
        if self.capture:
            people = {(side, rtc): {**track.status(), "channel": self._room(side).get("channel", "")}
                      for side, team in self.teams.items() for rtc, track in team.tracks.items()}
            self.capture.push(audio, people)
        self.frames += 1

    async def close(self):
        await super().close()
        if self.capture:
            await self.capture.close()


def configure(config):
    base = Path(os.environ.get("FLUENT_VOICE_ASSETS", Path(sys.executable).parent))
    agora = base / "AgoraRTC_N.js"
    browser = base / "chromium" / "chrome.exe"
    if agora.is_file():
        config.voice_agora_sdk_url = agora.resolve().as_uri()
    if browser.is_file():
        config.voice_browser_executable_path = str(browser)
    config.agora_init_timeout = 40
    config.voice_browser_headless = True
    return config


def credentials(config):
    key = config.private_key
    if isinstance(key, bytes):
        key = key.decode("utf-8")
    elif key is not None and not isinstance(key, str):
        from cryptography.hazmat.primitives import serialization
        key = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode("utf-8")
    return {"device_id": config.device_id, "person_uid": config.person_uid,
            "jwt_token": config.jwt_token, "private_key": key}


def error_message(exc):
    code = getattr(exc, "status_code", None)
    kind = type(exc).__name__
    if "Auth" in kind or code in (401, 403, 428):
        return "OOPZ 登录或频道权限已失效，请重新登录并检查频道权限。"
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return "OOPZ 响应超时，请检查网络后重试。"
    if isinstance(exc, ValueError):
        return "账号、域或语音频道无效；两个 BOT 需要不同账号和频道。"
    return "OOPZ 连接失败，请检查账号、频道权限和网络后重试。"


class Host:
    def __init__(self, voice):
        self.voice = voice
        self.configs = {}
        self.locks = {side: asyncio.Lock() for side in "AB"}

    async def command(self, action, side, data):
        if action == "ping":
            return {"protocol": 1, "sdk": "0.17.1+fluent.1", "speaking": "pcm-vad"}
        if side not in self.locks:
            raise ValueError("invalid bot")
        async with self.locks[side]:
            if action == "login":
                await self.voice.detach(side)
                self.configs.pop(side, None)
                if data.get("credentials"):
                    auth = data["credentials"]
                    config = configure(OopzConfig(**{key: auth[key] for key in
                        ("device_id", "person_uid", "jwt_token", "private_key")}))
                else:
                    config = configure(OopzConfig())
                    await asyncio.wait_for(config.login_async(method="password",
                        phone=data["phone"], password=data["password"]), 55)
                if any(c.person_uid == config.person_uid for other, c in self.configs.items() if other != side):
                    raise ValueError("duplicate bot account")
                async with OopzRESTClient(config) as rest:
                    person = await asyncio.wait_for(rest.person.get_person_info(config.person_uid), 20)
                self.configs[side] = config
                return {"account": {"uid": config.person_uid, "name": person.name or "OOPZ BOT"},
                        "credentials": credentials(config)}
            config = self.configs.get(side)
            if not config and action not in ("logout", "leave"):
                raise ValueError("login required")
            if action == "areas":
                return [{"id": key, "name": name} for key, name in await areas(config)]
            if action == "channels":
                return [{"id": key, "name": name} for key, name in await channels(config, data["area"])]
            if action == "join":
                # Validate the selected room through the SDK, not free-form identifiers.
                available = await channels(config, data["area"])
                if not any(key == data["channel"] for key, _ in available):
                    raise ValueError("voice channel unavailable")
                await self.voice.attach(side, config, data["area"], data["channel"])
                return {"joining": True}
            if action in ("leave", "logout"):
                await self.voice.detach(side)
                if action == "logout":
                    self.configs.pop(side, None)
                return {}
            raise ValueError("unknown command")

    async def respond(self, message):
        command_id = message.get("id")
        try:
            result = await asyncio.wait_for(self.command(message.get("action"), message.get("bot"),
                message.get("data") or {}), 85)
            send({"id": command_id, "ok": True, "data": result})
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            send({"id": command_id, "ok": False, "error": error_message(exc)})

    async def snapshots(self):
        while True:
            state = self.voice.status()
            send({"event": "voice", "teams": state["teams"]})
            await asyncio.sleep(0.1)


async def run():
    async with CaptureBridge(buffer_ms=80) as voice:
        host = Host(voice)
        pushing = asyncio.create_task(host.snapshots())
        pending = set()
        try:
            while True:
                line = await asyncio.to_thread(sys.stdin.buffer.readline, 131073)
                if not line:
                    break
                if len(line) > 131072:
                    break
                try:
                    message = json.loads(line)
                    if not isinstance(message, dict):
                        continue
                    task = asyncio.create_task(host.respond(message))
                    pending.add(task)
                    task.add_done_callback(pending.discard)
                except (ValueError, TypeError):
                    continue
        finally:
            pushing.cancel()
            for task in list(pending):
                task.cancel()
            await asyncio.gather(pushing, *pending, return_exceptions=True)


async def diagnose(output):
    """Explicit offline acceptance check; never used by the production pipe API."""
    import shutil
    from oopz_sdk.voice_bridge import diagnostics
    local = Path(output).resolve()
    local.mkdir(parents=True, exist_ok=True)
    base = Path(os.environ.get("FLUENT_VOICE_ASSETS", Path(sys.executable).parent))
    shutil.copyfile(base / "AgoraRTC_N.js", local / "AgoraRTC_N.js")
    diagnostics.OopzConfig = lambda **kwargs: configure(OopzConfig(**kwargs))
    await diagnostics.check(local, 5, 80, loopback="--rtc" in sys.argv)
    send({"checked": True, "channels": 2, "tracks": 12, "rtc": "--rtc" in sys.argv})


if __name__ == "__main__":
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
        WIRE.reconfigure(encoding="utf-8")
    with contextlib.suppress(KeyboardInterrupt, BrokenPipeError):
        asyncio.run(diagnose(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[1] == '--check' else run())
