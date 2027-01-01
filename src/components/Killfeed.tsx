import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { demoFrame, killfeedPlays } from '../../server/demo.mjs';
import { normalizeKill } from '../../server/events.mjs';
import { identity, sideColor } from '../hud/identity';
import { useEvents, useSettings } from '../state/store';
import type { KillEvent, KillfeedEvent, Settings } from '../types';
import '../styles/killfeed.css';

const flags = [
  ['attackerBlind', 'flashed_kill', '致盲击杀'],
  ['noScope', 'noscope_kill', '不开镜'],
  ['throughSmoke', 'smoke_kill', '穿烟'],
  ['wallbang', 'wallbang', '穿墙'],
  ['headshot', 'headshot', '爆头'],
] as const;

function KillWeapon({ weapon }: { weapon: string }) {
  const name = weapon.toLowerCase().replace(/^weapon_/, '');
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  if (state === 'missing' || !/^[a-z0-9_]+$/.test(name)) return <b className="killfeed-unknown">{name.toUpperCase()}</b>;
  return <img className="killfeed-weapon" src={`/assets/logos/weapons/${name}.svg`}
    alt={name.toUpperCase()} data-loading={state === 'loading' || undefined}
    onLoad={() => setState('ready')} onError={() => setState('missing')} />;
}

const FeedRow = memo(function FeedRow({ event, settings, queued }: { event: KillfeedEvent; settings: Settings; queued: boolean }) {
  // Latch at mount. Removing the outgoing row must not restart the new one's wipe.
  const [waitForSpace] = useState(queued);
  const name = (player: KillEvent['attacker']) => identity(settings, player).name;
  if (event.type === 'disconnect') {
    const color = sideColor(settings, event.player.team);
    return <div className="killfeed-row killfeed-disconnect" data-wait-for-space={waitForSpace || undefined}
      style={{ '--killer': color, '--victim': color } as CSSProperties}>
      <img src="/assets/logos/disconnect.svg" alt="断开连接" width={21} height={22} />
      <span className="killfeed-name" dir="auto">{name(event.player)}</span>
    </div>;
  }
  const { attacker, victim, assist } = event;
  const colors = {
    '--killer': sideColor(settings, attacker.team),
    '--victim': sideColor(settings, victim.team),
  } as CSSProperties;
  return <div className="killfeed-row" data-wait-for-space={waitForSpace || undefined} style={colors}>
    {event.airborne && <img src="/assets/logos/inairkill.svg" alt="空中击杀" width={21} height={21} />}
    <span className="killfeed-name" dir="auto">{name(attacker)}</span>
    {assist && <>
      <span className="killfeed-plus">+</span>
      {event.flashAssist && <img className="killfeed-flag" src="/assets/logos/flash_assist.png" alt="闪光助攻"/>}
      <span className="killfeed-name killfeed-assist" style={{color: sideColor(settings, assist.team)}} dir="auto">{name(assist)}</span>
    </>}
    <div className="killfeed-action">
      <KillWeapon weapon={event.weapon}/>
      {flags.map(([key, file, label]) => event[key] &&
        <img key={key} className="killfeed-flag" src={`/assets/logos/${file}.png`} alt={label}/>)}
    </div>
    <span className="killfeed-name killfeed-victim" dir="auto">{name(victim)}</span>
  </div>;
});

function Feed({ events }: { events: KillfeedEvent[] }) {
  const settings = useSettings();
  // The server sends a FIFO window. Keep expired rows in place until their slots collapse.
  const [previous, setPrevious] = useState(events);
  useEffect(() => {
    if (settings.broadcast.motion === 'off') { setPrevious(events); return; }
    setPrevious(old => [...old.filter(row => !events.some(e => e.id === row.id)), ...events].slice(-10));
    const timer = setTimeout(() => setPrevious(events), 440);
    return () => clearTimeout(timer);
  }, [events, settings.broadcast.motion]);
  const leaving = settings.broadcast.motion === 'off' ? [] : previous.filter(row => !events.some(e => e.id === row.id));
  if (!events.length && !leaving.length) return null;
  return <div className="killfeed" data-ui-node="killfeed">
    {[...leaving, ...events].map((event, index) =>
      <div key={event.id} className={`killfeed-slot ${index < leaving.length ? 'is-leaving' : 'is-present'}`}>
        <FeedRow event={event} settings={settings} queued={index >= 5}/>
      </div>)}
  </div>;
}

function LiveFeed() {
  const events = useEvents();
  return <Feed events={events}/>;
}

export const Killfeed = memo(function Killfeed({ editor }: { editor: boolean }) {
  const sample = useMemo(() => {
    if (!editor) return null;
    const frame = demoFrame(0);
    return killfeedPlays.slice(0, 3).map(play => normalizeKill(play, frame, { mode: 'demo', now: 0 })) as KillEvent[];
  }, [editor]);
  return sample ? <Feed events={sample}/> : <LiveFeed/>;
});
