"""Yuzibei archive 2026-12-15, snapshot adapter from train_from_demos.py."""
from __future__ import annotations
import math
from typing import Any, Optional
from . import director_core as d
WEAPON_TYPES = {
    "AK-47": "Rifle", "M4A1-S": "Rifle", "M4A4": "Rifle", "AUG": "Rifle",
    "SG 553": "Rifle", "FAMAS": "Rifle", "Galil AR": "Rifle",
    "AWP": "SniperRifle", "SSG 08": "SniperRifle",
    "SCAR-20": "SniperRifle", "G3SG1": "SniperRifle",
    "Desert Eagle": "Pistol", "R8 Revolver": "Pistol",
    "Glock-18": "Pistol", "USP-S": "Pistol", "P2000": "Pistol",
    "P250": "Pistol", "Five-SeveN": "Pistol", "Tec-9": "Pistol",
    "CZ75-Auto": "Pistol", "Dual Berettas": "Pistol",
    "MP9": "SMG", "MAC-10": "SMG", "MP7": "SMG", "MP5-SD": "SMG",
    "UMP-45": "SMG", "P90": "SMG", "PP-Bizon": "SMG",
    "Nova": "Shotgun", "XM1014": "Shotgun", "MAG-7": "Shotgun",
    "Sawed-Off": "Shotgun", "M249": "Machine Gun", "Negev": "Machine Gun",
    "Taser": "Pistol", "C4 Explosive": "C4",
}

WEAPON_GSI_NAMES = {
    "AK-47": "weapon_ak47", "M4A1-S": "weapon_m4a1_silencer",
    "M4A4": "weapon_m4a1", "AWP": "weapon_awp", "SSG 08": "weapon_ssg08",
    "Desert Eagle": "weapon_deagle", "R8 Revolver": "weapon_revolver",
    "SCAR-20": "weapon_scar20", "G3SG1": "weapon_g3sg1",
}


def weapon_type(name: Any) -> str:
    text = str(name or "")
    low = text.lower()
    if not text:
        return "Rifle"
    if any(k in low for k in ("knife", "bayonet", "karambit", "talon", "kukri",
                              "stiletto", "ursus", "navaja", "falchion", "bowie",
                              "huntsman", "butterfly", "skeleton", "nomad",
                              "paracord", "survival", "classic", "shadow daggers")):
        return "Knife"
    if any(k in low for k in ("grenade", "flash", "smoke", "molotov", "incendiary",
                              "decoy", "he ")):
        return "Grenade"
    for key, typ in WEAPON_TYPES.items():
        if key.lower() in low:
            return typ
    return "Rifle"


def gsi_weapon_name(name: Any) -> str:
    text = str(name or "")
    if text in WEAPON_GSI_NAMES:
        return WEAPON_GSI_NAMES[text]
    return "weapon_" + text.lower().replace("-", "_").replace(" ", "_")


def forward_from_angles(yaw: Any, pitch: Any) -> tuple[float, float, float]:
    try:
        y = math.radians(float(yaw))
        p = math.radians(float(pitch))
    except (TypeError, ValueError):
        return (1.0, 0.0, 0.0)
    return (math.cos(p) * math.cos(y), math.cos(p) * math.sin(y), -math.sin(p))


def build_snapshot(rows: list[dict[str, Any]], map_name: str) -> Optional[d.Snapshot]:
    players: dict[str, d.Player] = {}
    slot = 0
    for row in rows:
        try:
            if not bool(row.get("is_alive")):
                continue
            sid = str(row.get("steamid"))
            if not sid or sid == "nan":
                continue
            team_num = int(row.get("team_num") or 0)
            team = "CT" if team_num == 2 else "T" if team_num == 3 else ""
            if not team:
                continue
            slot += 1
            wname = str(row.get("active_weapon_name") or "")
            typ = weapon_type(wname)
            active = {
                "name": gsi_weapon_name(wname), "type": typ,
                "state": "active", "ammo_clip": 30,
            }
            pos = (float(row["X"]), float(row["Y"]), float(row["Z"]))
            players[sid] = d.Player(
                steamid=sid, name=str(row.get("name") or ""), slot=slot, team=team,
                health=int(row.get("health") or 0),
                armor=int(row.get("armor") or 0), helmet=False,
                flashed=0.0, burning=False, defusing=False,
                pos=pos, forward=forward_from_angles(row.get("yaw"), row.get("pitch")),
                weapons=[active], active_weapon=active, money=0,
                round_kills=0, round_totaldmg=0,
            )
        except Exception:
            continue
    if not players:
        return None
    return d.Snapshot(
        seq=0, received_at=0.0, provider_steamid="", map_name=map_name,
        phase="live", round_num=0, players=players, observer_slot=None,
        bomb=None, score_ct=0, score_t=0, round_win_team="",
        phase_ends_in=None, is_spectating=True,
    )


