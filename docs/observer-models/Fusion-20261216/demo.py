"""Read one real CS2 demo tick with no server or installation changes."""
import argparse, json, math, subprocess
from pathlib import Path
from runtime.frame import prepare_frame
def build(path,tick):
    from demoparser2 import DemoParser
    parser=DemoParser(str(Path(path).resolve(strict=True)))
    starts=sorted(int(t) for t in parser.parse_event('round_freeze_end').tick if t<=tick)
    if not starts or any(starts[-1]<int(t)<=tick for t in parser.parse_event('round_end').tick):
        raise ValueError('Select a live tick between round_freeze_end and round_end')
    start=starts[-1]
    keys=['X','Y','Z','pitch','yaw','health','armor','active_weapon_name','flash_duration','team_num','is_alive','is_scoped','is_bomb_planted','is_freeze_period']
    data=parser.parse_ticks(keys,ticks=[tick-8,tick])
    events=[]
    for event in ['player_hurt','player_death']:
        for r in parser.parse_event(event,player=['team_num']).to_dict('records'):
            t=int(r['tick'])
            if max(start,tick-102)<=t<=tick:
                events.append((t,str(r['attacker_steamid']),str(r['user_steamid']),event[7:]))
    def at(t):
        records=data[data.tick==t].to_dict('records')
        return list({str(r['steamid']):r for r in records}.values())
    return prepare_frame(at(tick),at(tick-8),parser.parse_header()['map_name'],tick,start,events,len(starts))
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('demo',type=Path)
    parser.add_argument('tick',type=int)
    opt=parser.parse_args()
    frame=build(opt.demo,opt.tick)
    cmd=['node',str(Path(__file__).resolve().parent/'runtime/fusion.mjs'),'--stdin']
    result=json.loads(subprocess.check_output(cmd,input=(json.dumps(frame,allow_nan=False)+'\n').encode()))
    print(json.dumps({'tick':opt.tick,'predictions':result},indent=2,allow_nan=False))
if __name__=='__main__':main()
