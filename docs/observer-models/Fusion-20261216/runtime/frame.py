"""Map one full CS2 demo snapshot to the input expected by fusion.mjs.
All IDs are used only for matching in memory. CT slots come first.
"""
from .snapshot_v2 import build_snapshot
from . import director_core as core
import math

def prepare_frame(rows,prev,map_name,tick,round_start,events,round_no=0):
    """rows / prev: current frame and t-8 tick frame with stable steamid.
    events: iterable of (tick, attacker_sid, victim_sid, kind), kind hurt or death.
    Only the last 102 ticks of this round are read. All time values are 64 Hz.
    """
    rows=sorted(rows,key=lambda p:(-int(p['team_num']),str(p['steamid'])))
    order=[str(p['steamid']) for p in rows]
    if len(set(order))!=10 or [p['team_num'] for p in rows]!=[3]*5+[2]*5:
        raise ValueError('Expected 5 CT and 5 T slots with distinct stable identifiers')
    previous={str(p['steamid']):p for p in prev}
    alive={sid for sid,p in zip(order,rows) if p['is_alive'] and p['health']>0}
    if not alive.intersection(order[:5]) or not alive.intersection(order[5:]):
        raise ValueError('Use live rounds with both sides present')
    if any(p.get('is_freeze_period') for p in rows):raise ValueError('Not a live frame')
    # Map recorded numeric team enums to the legacy snapshot adapter.
    fixed=[dict(p,team_num=5-int(p['team_num'])) for p in rows]
    snap=build_snapshot(fixed,map_name)
    if not snap or set(snap.players)!=alive:raise ValueError('Incomplete legacy snapshot')
    snap.round_num=round_no
    for sid,pl in snap.players.items():pl.slot=order.index(sid)+1
    hist={sid:[0.]*5 for sid in order}
    for et,src,dst,kind in events:
        if et>tick or et<max(round_start,tick-102):continue
        a=str(src);v=str(dst);recency=(103-(tick-et))/103
        if a in hist:
            hist[a][0]=max(hist[a][0],recency)
            if kind=='death':hist[a][2]=max(hist[a][2],recency)
            if v in alive:hist[a][3]=max(hist[a][3],recency)
        if v in hist:
            hist[v][1]=max(hist[v][1],recency)
            if a in alive:hist[v][4]=max(hist[v][4],recency)
    legacy=[None]*10
    for c in core.score_candidates(snap,core.DEFAULT_CONFIG,lambda sid:hist[str(sid)][1]>0,0.):
        legacy[c.slot-1]=[float(c.score),*map(float,core._candidate_features(c))]
    players=[]
    for j,(sid,p) in enumerate(zip(order,rows)):
        if sid not in previous and sid in alive:raise ValueError('No previous state for a living player')
        b=previous.get(sid,p)
        def val(x):
            if math.isfinite(x):return float(x)
            if sid not in alive:return 0.
            raise ValueError('Invalid live feature')
        u=dict(steamid=str(j+1),team_num=int(p['team_num']),is_alive=sid in alive,is_scoped=bool(p['is_scoped']),
               active_weapon_name=p['active_weapon_name'] if isinstance(p['active_weapon_name'],str) else '')
        for k in ('X','Y','Z','pitch','yaw','health','armor','flash_duration'):u[k]=val(p[k])
        for k in 'XYZ':u['v'+k.lower()]=8*(u[k]-val(b[k]))
        u['angVelYaw']=8*((u['yaw']-val(b['yaw'])+180.)%360.-180.)
        u['angVelPitch']=8*(u['pitch']-val(b['pitch']))
        players.append(u)
    return dict(players=players,bomb=bool(any(p['is_bomb_planted'] for p in rows)),legacy=legacy,history=[hist[s] for s in order])
