import { createElement, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useCanvasRuntime } from '../../src/hud/canvas-runtime';

// Isolated browser regression: a fixed configuration outlives replaced scene nodes.
const configuration = { version: 1, nodes: { 'scoreboard.event': { text: 'CUSTOM' } }, groups: [], elements: [] };
const references: WeakRef<Element>[] = [];
let advance: () => void;
function Harness() {
  const host = useRef<HTMLDivElement>(null), [generation, setGeneration] = useState(0);
  advance = () => {
    const previous = host.current?.querySelector('.score-event > span');
    if (previous) references.push(new WeakRef(previous));
    setGeneration(value => value + 1);
  };
  useCanvasRuntime(host, configuration);
  return createElement('div', { ref: host }, createElement('div', { className: 'overlay-stage' },
    createElement('div', { className: 'scoreboard', key: generation }, createElement('div', { className: 'score-event' }, createElement('span', null, `LIVE ${generation}`)))));
}
export function mount() {
  const node = document.createElement('div'); node.style.cssText = 'position:fixed;inset:0;background:black;z-index:9999'; document.body.append(node);
  const root = createRoot(node); root.render(createElement(Harness));
  return {
    async next() { advance(); await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); },
    retained: () => references.filter(reference => reference.deref()).length,
    unmount() { root.unmount(); node.remove(); },
  };
}
