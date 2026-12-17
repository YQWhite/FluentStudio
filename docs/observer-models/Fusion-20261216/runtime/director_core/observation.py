"""Pure whitelist of observed GSI fields; keeps absence distinct from default zero."""
import math
import re


def numeric(value):
    if type(value) in (float, int):
        try: return math.isfinite(value) and abs(value) <= 1e15
        except OverflowError: return False
    if type(value) is str and len(value) <= 48 and re.fullmatch(r'[-+0-9.eE]+', value):
        try: return math.isfinite(float(value)) and abs(float(value)) <= 1e15
        except ValueError: pass
    return False


def vector(value):
    if isinstance(value, str): values=value.replace(',', ' ').split()
    elif isinstance(value, (list, tuple)): values=value
    else: return False
    return len(values)==3 and all(numeric(v) for v in values)


def pick(value, numbers=(), words=(), vectors=(), booleans=()):
    if not isinstance(value, dict): return {}
    result={k:value[k] for k in numbers if k in value and numeric(value[k])}
    for k in words:
        v=value.get(k)
        if type(v) is str and 0 < len(v) <= 96 and re.fullmatch(r'[A-Za-z0-9_ ./-]+',v): result[k]=v
    for k in vectors:
        if k in value and vector(value[k]): result[k]=value[k]
    for k in booleans:
        if k in value and (type(value[k]) is bool or numeric(value[k])): result[k]=value[k]
    return result


def whitelist(payload):
    """Identity keys remain only in the transient snapshot; durable capture hashes them."""
    if not isinstance(payload, dict): return {}
    result={
        'provider':pick(payload.get('provider'),('timestamp',),('steamid',)),
        'map':pick(payload.get('map'),('round',),('name','phase')),
        'round':pick(payload.get('round'),(),('phase','win_team')),
        'phase_countdowns':pick(payload.get('phase_countdowns'),('phase_ends_in',),('phase',)),
        'bomb':pick(payload.get('bomb'),('countdown',),('state',),('position',)),
        'player':pick(payload.get('player'),('observer_slot',),('steamid','activity')),
        'allplayers':{},
    }
    mapinfo=payload.get('map') or {}
    if isinstance(mapinfo,dict):
        for team in ('team_ct','team_t'):
            if team in mapinfo:result['map'][team]=pick(mapinfo[team],('score',))
    players=payload.get('allplayers')
    if not isinstance(players,dict):players={}
    for sid,player in list(players.items())[:32]:
        if not isinstance(sid,str) or len(sid)>96 or not isinstance(player,dict):continue
        value=pick(player,('observer_slot',),('team','activity'),('position','forward'))
        state=player.get('state')
        if isinstance(state,dict):
            value['state']=pick(state,('health','armor','flashed','money','round_kills','round_totaldmg'),
                                booleans=('helmet','burning','defusing'))
        weapons=player.get('weapons')
        if isinstance(weapons,dict):
            value['weapons']={}
            for key,weapon in list(weapons.items())[:32]:
                if isinstance(key,str) and re.fullmatch('weapon_[0-9]{1,2}',key):
                    value['weapons'][key]=pick(weapon,('ammo_clip','ammo_reserve','ammo_clip_max'),('name','type','state'))
        result['allplayers'][sid]=value
    return result
