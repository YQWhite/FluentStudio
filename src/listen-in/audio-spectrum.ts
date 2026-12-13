import { useCallback, useEffect, useRef, useState } from 'react';

type AudioGraph = { element: HTMLAudioElement; context: AudioContext; source: MediaElementAudioSourceNode; analyser: AnalyserNode };

export function useAudioSpectrum() {
  const graph = useRef<AudioGraph | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const resume = useCallback(async (element: HTMLAudioElement) => {
    if (graph.current?.element !== element) {
      if (graph.current) {
        graph.current.source.disconnect(); graph.current.analyser.disconnect();
        void graph.current.context.close().catch(() => {});
      }
      const context = new AudioContext({ latencyHint: 'playback' });
      const source = context.createMediaElementSource(element), next = context.createAnalyser();
      next.fftSize = 2048; next.smoothingTimeConstant = .65; next.minDecibels = -90; next.maxDecibels = -12;
      source.connect(next); next.connect(context.destination);
      graph.current = { element, context, source, analyser: next };
      setAnalyser(next);
    }
    const context = graph.current!.context;
    if (context.state === 'running') return;
    let timer: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([context.resume(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('请允许当前浏览器播放音频后重试。')), 1600);
      })]);
    } finally { clearTimeout(timer!); }
  }, []);
  useEffect(() => () => {
    const current = graph.current;
    if (current) { current.source.disconnect(); current.analyser.disconnect(); void current.context.close().catch(() => {}); }
    graph.current = null;
  }, []);
  return { analyser, resume };
}

// Frequency bands, ordered low to high. No history samples are used as bars.
export function spectrumBands(bytes: Uint8Array, sampleRate: number, fftSize: number, count = 47) {
  const step = sampleRate / fftSize;
  return Array.from({ length: count }, (_, index) => {
    const from = Math.max(1, Math.floor(90 * Math.pow(100, index / count) / step));
    const until = Math.max(from + 1, Math.ceil(90 * Math.pow(100, (index + 1) / count) / step));
    let sum = 0, n = 0;
    for (let bin = from; bin < Math.min(bytes.length, until); bin++) { sum += bytes[bin] ** 2; n++; }
    return n ? Math.sqrt(sum / n) / 255 : 0;
  });
}
