import { useEffect, useRef, type CSSProperties } from 'react';
import type { ListenTeam } from './types';
import { spectrumBands } from './audio-spectrum';
import './listen-in-card.css';

export function ListenInCard({ team, label, analyser = null, phase = 'visible' }: {
  team?: ListenTeam; label: string; analyser?: AnalyserNode | null; phase?: string;
}) {
  return <div className="listen-in-card" data-phase={phase} style={{
    '--listen-color': team?.color || '#f6d880', '--listen-team-background': team?.brandColor || team?.color || '#1a2630',
  } as CSSProperties}>
    <div className="listen-in-band">
      <div className="listen-in-sound">
        <AudioSpectrum analyser={analyser} />
        <strong>LISTEN-IN</strong>
      </div>
      <div className="listen-in-team">{team?.logo ? <img src={team.logo} alt={team.name} /> : <span>{team?.name.slice(0, 3) || 'TEAM'}</span>}</div>
      <i className="listen-in-side" />
    </div>
    {!!label && <div className="listen-in-caption"><span>{label}</span></div>}
  </div>;
}

function AudioSpectrum({ analyser }: { analyser: AnalyserNode | null }) {
  const bars = useRef<SVGGElement>(null);
  useEffect(() => {
    const paths = [...(bars.current?.children || [])];
    const reset = () => paths.forEach(path => { path.setAttribute('y1', '31.5'); path.setAttribute('y2', '32.5'); });
    if (!analyser) { reset(); return; }
    let frame = 0, previous = 0;
    const frequencies = new Uint8Array(analyser.frequencyBinCount);
    const draw = (now: number) => {
      if (analyser.context.state === 'closed') { reset(); return; }
      frame = requestAnimationFrame(draw);
      if (now - previous < 30) return;
      previous = now;
      analyser.getByteFrequencyData(frequencies);
      const levels = spectrumBands(frequencies, analyser.context.sampleRate, analyser.fftSize, paths.length);
      levels.forEach((level, index) => {
        const height = 1 + Math.pow(level, 1.35) * 61;
        paths[index].setAttribute('y1', (32 - height / 2).toFixed(2));
        paths[index].setAttribute('y2', (32 + height / 2).toFixed(2));
      });
    };
    frame = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(frame); reset(); };
  }, [analyser]);
  return <svg className="listen-in-wave" viewBox="0 0 100 64" preserveAspectRatio="none" aria-hidden="true" data-spectrum="frequency">
    <g ref={bars}>{Array.from({ length: 47 }, (_, index) => <line key={index} x1={4 + index * 2} x2={4 + index * 2} y1="31.5" y2="32.5" />)}</g>
  </svg>;
}
