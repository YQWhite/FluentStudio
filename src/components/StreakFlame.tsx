import { memo } from 'react';
import { Presence } from '../hud/motion';
import '../styles/streak-flame.css';

const outline = [
  'M0 100C4 83 20 82 14 58C30 69 29 78 38 66C45 48 37 30 60 8C50 38 75 46 72 63C88 46 81 34 91 24C91 48 113 65 107 82C118 83 119 92 120 100Z',
  'M0 100C8 86 17 79 19 51C29 60 32 82 42 64C43 43 51 36 53 15C69 37 65 46 76 61C91 43 86 35 100 20C92 51 112 66 104 82C114 85 119 94 120 100Z',
  'M0 100C7 86 25 77 12 62C32 68 27 73 35 61C51 42 40 28 65 5C55 38 79 42 70 66C87 55 86 40 85 30C103 47 109 65 110 82C119 88 119 94 120 100Z',
];

// New square flame silhouette for the logo mask. SVG morphing and compositor-only wisps share no sidebar animation.
export const StreakFlame = memo(function StreakFlame({visible,motion}:{visible:boolean;motion:string}) {
  return <Presence visible={visible} className="streak-flame-mask" duration={360}>
    <svg viewBox="0 0 120 100" preserveAspectRatio="none" aria-hidden="true">
      <path className="streak-flame-body" d={outline[0]}>{motion==='full' && <animate attributeName="d" values={[...outline,outline[0]].join(';')} dur="2.7s" repeatCount="indefinite"/>}</path>
      <path className="streak-flame-inner" d="M16 100C23 87 34 88 32 69C45 84 48 75 53 55C63 70 58 81 73 82C83 78 84 65 88 54C96 75 93 86 106 100Z"/>
      <g className="streak-flame-wisps"><path d="M22 91C10 80 30 66 25 48C43 63 33 72 38 83C43 92 32 98 22 91Z"/><path d="M72 88C62 76 81 66 76 46C97 59 83 73 89 82C91 94 80 98 72 88Z"/></g>
      <g className="streak-embers"><ellipse cx="24" cy="69" rx="2" ry="4"/><ellipse cx="65" cy="57" rx="1.6" ry="3"/><ellipse cx="96" cy="76" rx="1.8" ry="4"/></g>
    </svg>
  </Presence>;
});
