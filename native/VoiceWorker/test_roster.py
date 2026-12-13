import unittest
from types import SimpleNamespace as Obj

from roster import RosterTeam, RosterSession


class RosterTests(unittest.IsolatedAsyncioTestCase):
    async def test_missing_profile_never_removes_the_fifth_member(self):
        for missing in range(5):
            people = [Obj(uid=f"person-{i}", pid=str(100 + i), name=f"Player {i}") for i in range(5)]
            team = RosterTeam("A")
            session = RosterSession(team, Obj(person_uid="bot"), "area", "room")

            class Channels:
                async def get_voice_channel_members(self, **kwargs):
                    return Obj(channel_members={"room": [Obj(uid="bot"), *people]})

            class Person:
                async def get_person_infos_batch(self, uids, **kwargs):
                    return [p for i, p in enumerate(people) if i != missing]

                async def get_person_info(self, uid, **kwargs):
                    raise ValueError("temporarily missing profile")

            await session._members(Obj(channels=Channels(), person=Person()))
            self.assertEqual(len(team.status()["members"]), 5)
            # A freshly published RTC stream confirms a roster UID even when
            # personInfos omitted its profile or returned a stale PID.
            for i, person in enumerate(people):
                rtc = str(200 + i)
                team.receive([{"type": "published", "rtc": rtc},
                              {"type": "identity", "rtc": rtc, "uid": person.uid, "muted": False}])
            tracks = [t for t in team.status()["tracks"] if t["inChannel"] and t["connected"]]
            self.assertEqual({t["uid"] for t in tracks}, {p.uid for p in people})
            team.receive([{"type": "identity", "rtc": "999", "uid": "outsider", "muted": False}])
            self.assertFalse(team.tracks["999"].in_channel)
            team.roster_update([p.uid for p in people[1:]], people[1:])
            self.assertEqual(len(team.status()["members"]), 4)
            self.assertFalse(team.tracks["200"].in_channel)

    async def test_profile_refresh_does_not_interrupt_audio_mapping(self):
        team = RosterTeam("B")
        team.roster_update(["person"], [Obj(uid="person", pid="100", name="Player")])
        team.receive([{"type": "published", "rtc": "100"}])
        team.roster_update(["person"], [])
        self.assertEqual(team.tracks["100"].uid, "person")
        team.disconnect()
        self.assertEqual(team.status()["members"], [])


if __name__ == "__main__":
    unittest.main()
