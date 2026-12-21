import { memo, useId } from 'react';
import { Presence } from '../hud/motion';
import '../styles/streak-flow.css';

const ribbons = [
  'M-60 120C-14 40 32 100 76 35C120-25 162 58 220-18L220 140L-60 140Z',
  'M-60 120C-4 92 17 17 76 53C123 84 156-20 220 8L220 140L-60 140Z',
  'M-60 120C-7 18 42 76 76 45C122 1 160 83 220-18L220 140L-60 140Z',
];

// Broad gradient ribbons fill the score cell; SVG morphs and drift make the surface flow.
export const StreakFlow = memo(function StreakFlow({visible,motion}:{visible:boolean;motion:string}) {
  const id=useId(),animated=motion!=='off';
  return <Presence visible={visible} className="streak-flow" duration={360}>
    <svg viewBox="0 0 160 100" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-wash`} x1="0" y1="1" x2="1" y2="0"><stop stopColor="currentColor" stopOpacity=".09"/><stop offset=".55" stopColor="currentColor" stopOpacity=".22"/><stop offset="1" stopColor="currentColor" stopOpacity=".06"/></linearGradient>
        <linearGradient id={`${id}-ribbon`} x1="0" y1="1" x2="1" y2="0"><stop stopColor="currentColor" stopOpacity=".02"/><stop offset=".5" stopColor="currentColor" stopOpacity=".5"/><stop offset="1" stopColor="currentColor" stopOpacity=".06"/></linearGradient>
        <radialGradient id={`${id}-glow`}><stop stopColor="currentColor" stopOpacity=".35"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></radialGradient>
      </defs>
      <rect width="160" height="100" fill={`url(#${id}-wash)`}/>
      <g className="streak-flow-back"><path className="streak-flow-ribbon" d={ribbons[0]} fill={`url(#${id}-ribbon)`}>
        {animated && <animate attributeName="d" values={[...ribbons,ribbons[0]].join(';')} dur={motion==='reduced'?'24s':'8s'} repeatCount="indefinite"/>}
      </path></g>
      <g className="streak-flow-front" fill={`url(#${id}-ribbon)`}><path d="M-70 18C-12 86 41-20 104 42C143 82 174 26 230 76L230-30L-70-30Z"/><path className="streak-flow-edge" d="M-70 19C-12 87 41-19 104 43C143 83 174 27 230 77"/></g>
      <ellipse cx="35" cy="75" rx="75" ry="65" fill={`url(#${id}-glow)`}>{animated && <animate attributeName="cx" values="-10;170;-10" dur={motion==='reduced'?'30s':'11s'} repeatCount="indefinite"/>}</ellipse>
    </svg>
  </Presence>;
});
