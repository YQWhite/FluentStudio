import { SliderControl } from '../design/SliderControl';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { ReplayPlayback, ReplayStatus } from '../types';
import '../styles/replay-transport.css';

type Props = {
  state: ReplayStatus;
  invoke: (action: string, data?: any) => Promise<ReplayStatus | void>;
};

const minRate = 0.25;
const maxRate = 2;
const rateStep = 0.05;
const commonRates = [minRate, 0.5, 1, 1.5, maxRate];
const speedDebounceMs = 150;

function formatTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function ReplayTimeline({ durationMs, positionMs, rate, playing, kills }: ReplayPlayback) {
  const position = Math.min(durationMs, Math.max(0, positionMs));
  const [animatedPosition, setAnimatedPosition] = useState(position);
  useEffect(() => {
    setAnimatedPosition(position);
    if (!playing || position >= durationMs) return;
    const sampledAt = performance.now();
    // 在两次状态刷新之间按实际播放倍率外推进度，每次收到新位置都重新计时。
    let frame = requestAnimationFrame(function advance(now) {
      const next = Math.min(durationMs, position + Math.max(0, now - sampledAt) * rate);
      setAnimatedPosition(next);
      if (next < durationMs) frame = requestAnimationFrame(advance);
    });
    return () => cancelAnimationFrame(frame);
  }, [durationMs, position, rate, playing]);

  const current = playing ? Math.min(animatedPosition, durationMs) : position;
  const elapsed = formatTime(current);
  const total = formatTime(durationMs);
  return <div className="replay-transport__timeline">
    <div className="replay-transport__row">
      <strong>回放进度</strong>
      <span className="replay-transport__time">{elapsed} / {total}</span>
    </div>
    <div className="replay-transport__track">
      <progress aria-label="回放进度" aria-valuetext={`${elapsed} / ${total}`} max={durationMs || 1} value={current} />
      {durationMs > 0 && kills.map((kill, index) => <i key={index} aria-hidden="true"
        title={`${formatTime(kill.atMs)} · ${kill.player || '选手'} · ${kill.count} 杀`}
        style={{ left: `${Math.min(100, Math.max(0, kill.atMs / durationMs * 100))}%` }} />)}
    </div>
    {kills.length > 0 && <ul className="replay-transport__kills" aria-label="击杀时间">
      {kills.map((kill, index) => <li key={index}>
        <span className="replay-transport__time">{formatTime(kill.atMs)}</span>
        <span>{kill.player || '选手'} · {kill.count} 杀</span>
      </li>)}
    </ul>}
  </div>;
}

function ActiveReplayTransport({ transport, invoke, blocked }: {
  transport: ReplayPlayback;
  invoke: Props['invoke'];
  blocked: boolean;
}) {
  const speedId = useId();
  const pointerAdjusting = useRef(false);
  const [requestedRate, setRequestedRate] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const selectedRate = requestedRate ?? transport.rate;
  // 请求结束时只清掉本次发送的倍率，保留等待期间滑块上新选的值。
  const sendSpeed = useEffectEvent(async (rate: number) => {
    setSending(true);
    setError('');
    try {
      await invoke('speed', { rate });
    } catch (issue) {
      setError(issue instanceof Error && issue.message ? issue.message : '调整回放速度失败');
    } finally {
      setRequestedRate(current => current === rate ? null : current);
      setSending(false);
    }
  });

  useEffect(() => {
    if (requestedRate === null || sending || blocked) return;
    const timer = window.setTimeout(() => void sendSpeed(requestedRate), speedDebounceMs);
    return () => window.clearTimeout(timer);
  }, [requestedRate, sending, blocked]);

  const endPointerAdjustment = () => { pointerAdjusting.current = false; };

  return <section className="replay-transport" aria-label="回放播放控制">
    <ReplayTimeline {...transport} />
    <div className="replay-transport__speed">
      <div className="replay-transport__row">
        <label htmlFor={speedId}>播放速度</label>
        <span className="replay-transport__rate">{selectedRate.toFixed(2)}×</span>
      </div>
      <SliderControl id={speedId} type="range" min={minRate} max={maxRate} step={rateStep}
        value={selectedRate} aria-valuetext={`${selectedRate.toFixed(2)} 倍`} disabled={blocked}
        onPointerDown={() => { pointerAdjusting.current = true; }}
        onPointerUp={endPointerAdjustment}
        onPointerCancel={endPointerAdjustment}
        onBlur={endPointerAdjustment}
        onKeyDown={endPointerAdjustment}
        onChange={event => {
          const rate = event.currentTarget.valueAsNumber;
          const snapped = pointerAdjusting.current
            ? commonRates.find(anchor => Math.round(Math.abs(rate - anchor) / rateStep) <= 1)
            : undefined;
          setRequestedRate(snapped ?? rate);
        }} />
    </div>
    {error && <div className="replay-transport__error" role="alert">{error}</div>}
  </section>;
}

export function ReplayTransport({ state, invoke }: Props) {
  if (!state.transport) return null;
  return <ActiveReplayTransport transport={state.transport} invoke={invoke}
    blocked={!!state.busy && state.busy !== 'speed'} />;
}
