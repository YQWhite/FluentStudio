"""Keep the server's channel roster independent of optional RTC profiles."""
import asyncio

from oopz_sdk.voice_bridge.audio import Team
from oopz_sdk.voice_bridge.session import Session


class RosterTeam(Team):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.channel_members = {}
        self.profiles = {}

    def roster_update(self, uids, profiles):
        previous = self.channel_members
        self.profiles = {uid: p for uid, p in self.profiles.items() if uid in uids}
        self.profiles.update({p.uid: p for p in profiles if p.uid in uids})
        by_uid = self.profiles
        self.channel_members = {uid: {
            "uid": uid, "name": getattr(by_uid.get(uid), "name", "") or previous.get(uid, {}).get("name", ""),
            "inChannel": True,
        } for uid in dict.fromkeys(uids)}
        self.members(list(by_uid.values()))

    def _identify(self, track):
        super()._identify(track)
        # A stream claim is accepted only when the independently fetched room
        # roster confirms that UID. Stale/empty profile PIDs cannot hide a member.
        if track._claimed in self.channel_members:
            track.uid = track._claimed
            track.name = self.channel_members[track.uid]["name"]
            track.in_channel = True
            track.identity_conflict = False
        elif track.uid not in self.channel_members:
            track.uid, track.name = None, ""
            track.in_channel = False

    def disconnect(self):
        self.channel_members.clear()
        self.profiles.clear()
        super().disconnect()

    def status(self):
        return {**super().status(), "members": list(self.channel_members.values())}


class RosterSession(Session):
    async def _members(self, bot):
        result = await bot.channels.get_voice_channel_members(area=self.area)
        roster = result.channel_members.get(self.channel, ())
        if any(p.uid == self.config.person_uid for p in roster):
            self._joined_roster, self._missing = True, 0
        elif self._joined_roster:
            self._missing += 1
            if self._missing >= 2:
                self.team.terminal = "left or moved out of channel"
                self.team.retry = True
                return
        uids = list(dict.fromkeys(p.uid for p in roster if p.uid and p.uid != self.config.person_uid))
        # Publish everyone immediately, even when personInfos omits one result.
        self.team.roster_update(uids, [])
        try:
            profiles = await bot.person.get_person_infos_batch(uids, force=True)
        except Exception:
            profiles = []
        missing = [uid for uid in uids if not any(p.uid == uid and p.pid for p in profiles)]
        semaphore = asyncio.Semaphore(3)

        async def detail(uid):
            async with semaphore:
                try:
                    return await asyncio.wait_for(bot.person.get_person_info(uid, force=True), 2)
                except Exception:
                    return None

        profiles += [p for p in await asyncio.gather(*(detail(uid) for uid in missing)) if p]
        self.team.roster_update(uids, profiles)
