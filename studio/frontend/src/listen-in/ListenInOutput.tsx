import { useEffect, useRef, useState } from 'react';
import { useConnection, useListenIn, useSettings, useTeams } from '../state/store';
import { voiceTeamSlot } from '../../shared/voice.mjs';
import { ListenInCard } from './ListenInCard';
import type { ListenProgram } from './types';
import { useAudioSpectrum } from './audio-spectrum';

export function ListenInOutput({ preview = false }: { preview?: boolean }) {
  const program = useListenIn(), connected = useConnection(), settings = useSettings(), teams = useTeams();
  const [shown, setShown] = useState<ListenProgram | null>(null), [phase, setPhase] = useState('enter');
  const [now, setNow] = useState(Date.now()), [owner, setOwner] = useState(false), [error, setError] = useState(false);
  const [clientId] = useState(() => crypto.randomUUID()), player = useRef<HTMLAudioElement>(null);
  const connectCue = useRef<HTMLAudioElement>(null), disconnectCue = useRef<HTMLAudioElement>(null);
  const cueOwner = useRef(false), entered = useRef(''), exited = useRef('');
  const spectrum = useAudioSpectrum();
  const eligible = !preview && location.pathname === '/overlay' && !window.fluentOutput && connected;
  function playCue(kind: 'connect' | 'disconnect', id: string) {
    if (!eligible || !cueOwner.current || (kind === 'connect' ? entered.current === id : entered.current !== id || exited.current === id)) return;
    const element = kind === 'connect' ? connectCue.current : disconnectCue.current;
    if (!element) return;
    if (kind === 'connect') entered.current = id; else exited.current = id;
    element.currentTime = 0;
    void element.play().catch(() => {});
  }
  useEffect(() => { if (phase === 'exit' && shown) playCue('disconnect', shown.id); }, [phase, shown?.id]);
  useEffect(() => {
    if (program && program.endAt > Date.now()) { setShown(program); setPhase('enter'); }
    else if (shown) {
      setPhase('exit'); const timer = setTimeout(() => setShown(null), 390); return () => clearTimeout(timer);
    }
  }, [program?.id]);
  useEffect(() => {
    if (!shown) return;
    const timer = setInterval(() => {
      const time = Date.now(); setNow(time);
      if (time >= shown.endAt && phase !== 'exit') setPhase('exit');
      if (time >= shown.endAt + 400) setShown(null);
    }, 50);
    return () => clearInterval(timer);
  }, [shown?.id]);
  useEffect(() => {
    if (!eligible || !program) { setOwner(false); return; }
    let active = true, deadline: ReturnType<typeof setTimeout> | undefined;
    const claim = async () => {
      try {
        const response = await fetch('/api/listenin/lease', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, output: 'obsstudio' in window ? 'obs' : 'main' }), signal: AbortSignal.timeout(2500) });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!active) return;
        clearTimeout(deadline); setOwner(result.owner === true); cueOwner.current = result.owner === true;
        if (!result.owner) { player.current?.pause(); connectCue.current?.pause(); disconnectCue.current?.pause(); }
        else deadline = setTimeout(() => { cueOwner.current = false; setOwner(false); player.current?.pause(); connectCue.current?.pause(); disconnectCue.current?.pause(); }, Math.min(5000, Math.max(0, result.expiresAt - Date.now())));
      } catch { if (active) { cueOwner.current = false; setOwner(false); player.current?.pause(); connectCue.current?.pause(); disconnectCue.current?.pause(); } }
    };
    void claim(); const timer = setInterval(() => void claim(), 1500);
    return () => { active = false; clearInterval(timer); clearTimeout(deadline); player.current?.pause(); };
  }, [eligible, program?.id]);
  useEffect(() => {
    if (!eligible || !owner || !program) { player.current?.pause(); return; }
    let active = true;
    const element = player.current!;
    setError(false);
    element.src = program.url; element.preload = 'auto'; element.load();
    const play = async () => {
      if (!active) return;
      const elapsed = Math.max(0, (Date.now() - program.startAt) / 1000);
      if (Date.now() >= program.endAt) return;
      try { await spectrum.resume(element); element.currentTime = elapsed; await element.play(); }
      catch {
        if (!active) return; setError(true);
        void fetch('/api/listenin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'output-error', id: program.id }) }).catch(() => {});
      }
    };
    const cueTimer = setTimeout(() => { if (active && Date.now() < program.startAt + 250) playCue('connect', program.id); }, Math.max(0, program.startAt - Date.now() - 240));
    const timer = setTimeout(() => void play(), Math.max(0, program.startAt - Date.now()));
    return () => { active = false; clearTimeout(timer); clearTimeout(cueTimer); connectCue.current?.pause(); element.pause(); element.removeAttribute('src'); element.load(); };
  }, [eligible, owner, program?.id]);
  if (!shown) return null;
  const slot = voiceTeamSlot(settings, shown.team.id) as 'A' | 'B' | null;
  const color = slot ? teams[slot].side === 'CT' ? settings.broadcast.ctColor : settings.broadcast.tColor : shown.team.color;
  return <div className="listen-in-output" data-phase={phase} data-program={shown.id}>
    <ListenInCard team={{ ...shown.team, color }} label={shown.label} analyser={spectrum.analyser} />
    {eligible && <audio ref={player} onEnded={() => setPhase('exit')} />}
    {eligible && <><audio ref={connectCue} data-cue="connect" src="/assets/audio/listen-in-connect.wav" preload="auto" /><audio ref={disconnectCue} data-cue="disconnect" src="/assets/audio/listen-in-disconnect.wav" preload="auto" /></>}
    {error && eligible && <button className="listen-in-unlock" onClick={() => {
      const element = player.current; if (!element || !program) return;
      element.currentTime = Math.max(0, (Date.now() - program.startAt) / 1000);
      void spectrum.resume(element).then(() => element.play()).then(() => setError(false)).catch(() => {});
    }}>允许语音回放音频</button>}
  </div>;
}
