import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, Gift, Moon, Sparkles, Sun, Volume2, VolumeX } from 'lucide-react';
import type { DesktopState } from '../types';
import type { AccountState } from '../state/account';
import { updateClientAppearance, useClientAppearance } from '../client-appearance';
import { activeModal, useModalSlot } from '../state/modal-queue';
import '../styles/client-welcome.css';

const musicUrl = 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/christmas-gift-2026';
type Stage = 'appearance' | 'gift' | 'opening' | 'card' | 'complete';

export default function ClientWelcome({ desktop, account }: { desktop: DesktopState; account: AccountState | null }) {
  const appearance = useClientAppearance();
  const [localStage, setLocalStage] = useState<Stage | null>(null);
  const [serverGift, setServerGift] = useState<{ giftId: string; type: 'personal' | 'broadcast' } | null>(null);
  const [mode, setMode] = useState(appearance.mode);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [audioStatus, setAudioStatus] = useState<'idle' | 'loading' | 'playing' | 'ended' | 'error'>('idle');
  const [muted, setMuted] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const opened = useRef(false), alive = useRef(true), handledGifts = useRef(new Set<string>());
  const baseStage = desktop.clientWelcome?.stage || 'complete';
  const stage = localStage && localStage !== 'complete' ? localStage
    : !localStage && baseStage === 'appearance' ? 'appearance'
      : serverGift && !handledGifts.current.has(serverGift.giftId) ? 'gift'
        : localStage || 'complete';
  const active = !!window.desktop && !!desktop.clientWelcome && stage !== 'complete';
  const visible = useModalSlot('client-welcome', active, -10);
  const shell = useRef<HTMLElement>(null);

  useEffect(() => {
    const userId = account?.user?.id;
    if (!userId || !window.desktop) { setServerGift(null); return; }
    let cancelled = false;
    const check = async () => {
      try {
        const result = await window.desktop!.invoke('client-gift-check') as { gift?: { giftId: string; type: 'personal' | 'broadcast' } | null };
        if (!cancelled) setServerGift(current => {
          const next = result?.gift || null;
          return current?.giftId === next?.giftId && current?.type === next?.type ? current : next;
        });
      } catch {}
    };
    void check();
    const timer = window.setInterval(() => { if (!serverGift) void check(); }, 60000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [account?.user?.id, serverGift]);

  useEffect(() => {
    if (desktop.clientWelcome?.stage === 'gift' && !localStage) {
      setMode(desktop.clientWelcome.mode);
      updateClientAppearance({ mode: desktop.clientWelcome.mode });
    }
  }, [desktop.clientWelcome?.stage, desktop.clientWelcome?.mode, localStage]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; audio.current?.pause(); audio.current?.removeAttribute('src'); audio.current?.load(); };
  }, []);
  useEffect(() => {
    if (stage !== 'opening' || busy) return;
    const timer = window.setTimeout(() => setLocalStage('card'), 850);
    return () => window.clearTimeout(timer);
  }, [stage, busy]);
  useEffect(() => {
    if (!visible) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = shell.current;
    if (!panel) return;
    panel.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const items = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]')];
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (at < 0 || (!event.shiftKey && at === items.length - 1) || (event.shiftKey && at === 0)) {
          event.preventDefault(); (items[event.shiftKey ? items.length - 1 : 0] || panel).focus();
        }
      }
      // The gift is only dismissed by its explicit choice; Escape never opens it or starts audio.
      if (event.key === 'Escape') event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); if (!activeModal() && previous?.isConnected) previous.focus(); };
  }, [visible, stage]);

  async function chooseMode() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await window.desktop!.invoke('client-welcome-decide', { action: 'choose-mode', mode });
      updateClientAppearance({ theme: 'default', mode });
      setLocalStage(serverGift ? 'gift' : 'complete');
    } catch { setError('无法保存选择，请重试'); }
    finally { setBusy(false); }
  }
  function playGift() {
    if (busy || opened.current) return;
    opened.current = true; setBusy(true); setError(''); setAudioStatus('loading');
    if (serverGift) {
      handledGifts.current.add(serverGift.giftId);
      void window.desktop!.invoke('client-gift-ack', { giftId: serverGift.giftId, choice: 'opened' }).then(() => {
        setServerGift(current => current?.giftId === serverGift.giftId ? null : current);
      }).catch(() => {});
    }
    const player = new Audio(musicUrl);
    audio.current = player;
    player.volume = 0.32; player.loop = false;
    player.onplaying = () => { if (alive.current) setAudioStatus('playing'); };
    player.onended = () => { if (alive.current) setAudioStatus('ended'); };
    player.onerror = () => { if (alive.current) setAudioStatus('error'); };
    // Start inside the click gesture, before awaiting IPC, so Chromium permits playback.
    void player.play().catch(() => { if (alive.current) setAudioStatus('error'); });
    setLocalStage('opening');
    updateClientAppearance({ theme: 'christmas', mode, holidayDecor: true });
    void window.desktop!.invoke('client-welcome-decide', { action: 'open-gift', mode }).then(() => {
      if (alive.current) setBusy(false);
    }).catch(() => {
      player.pause(); player.removeAttribute('src'); player.load();
      opened.current = false;
      if (alive.current) { setLocalStage('gift'); setBusy(false); setAudioStatus('idle'); setError('无法保存选择，请重试'); }
    });
  }
  async function skipGift() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (serverGift) {
        await window.desktop!.invoke('client-gift-ack', { giftId: serverGift.giftId, choice: 'skipped' });
        handledGifts.current.add(serverGift.giftId);
        setServerGift(current => current?.giftId === serverGift.giftId ? null : current);
      }
      await window.desktop!.invoke('client-welcome-decide', { action: 'skip-gift', mode });
      setLocalStage('complete');
    } catch { setError('无法保存选择，请重试'); }
    finally { setBusy(false); }
  }
  function finish() {
    setLocalStage('complete');
  }
  if (!visible) return null;
  const isCard = stage === 'card';
  return createPortal(<div className={`client-welcome-backdrop welcome-${stage}`} data-welcome-mode={mode}>
    <section ref={shell} tabIndex={-1} className={`client-welcome-panel ${isCard ? 'welcome-card-panel' : ''}`} role="dialog" aria-modal="true" aria-labelledby="client-welcome-heading" aria-busy={busy}>
      {stage === 'appearance' ? <>
        <div className="welcome-brand"><Sparkles size={17}/><span>FLUENT STUDIO</span></div>
        <div className="welcome-step"><i/><i/></div>
        <h1 id="client-welcome-heading">工作台，焕然一新。</h1>
        <p className="welcome-intro">客户端主题已焕新。先选一种你喜欢的明暗风格。</p>
        <div className="welcome-mode-grid" role="group" aria-label="选择界面明暗">
          {(['dark', 'light'] as const).map(value => <button type="button" key={value} className={`welcome-mode-option ${value}${mode === value ? ' selected' : ''}`} aria-pressed={mode === value} disabled={busy} onClick={() => setMode(value)}>
            <span className="welcome-mini-studio" aria-hidden="true"><i className="welcome-mini-bar"/><i className="welcome-mini-nav"/><i className="welcome-mini-content"><b/><b/><b/><em/></i></span>
            <span className="welcome-mode-label">{value === 'dark' ? <Moon size={18}/> : <Sun size={18}/>}<span>{value === 'dark' ? '深色模式' : '浅色模式'}<small>{value === 'dark' ? '沉静、专注的工作空间' : '明亮、清爽的工作空间'}</small></span><i className="welcome-mode-check">{mode === value && <Check size={13}/>}</i></span>
          </button>)}
        </div>
        <div className="welcome-bottom"><span>以后也可以在软件设置中调整。</span><button type="button" className="welcome-primary" disabled={busy} onClick={() => void chooseMode()}>继续<ArrowRight size={16}/></button></div>
      </> : isCard ? <>
        <div className="welcome-card-art"><div className="welcome-card-message"><span>FOR YOU, FROM FLUENT STUDIO</span><h1 id="client-welcome-heading">圣诞快乐</h1><p>愿每一次相聚，都有值得珍藏的瞬间。</p></div><span className="welcome-card-signature">FLUENT STUDIO · 2026</span></div>
        <div className="welcome-card-footer"><div><strong><Sparkles size={15}/>一份节日心意，已送达。</strong><span>已为你换上圣诞主题，保留刚才选择的明暗风格。</span></div><button type="button" className="welcome-primary" onClick={finish}>收下祝福<ArrowRight size={16}/></button></div>
        <div className="welcome-music"><button type="button" aria-label={muted ? '开启贺卡音乐' : '静音贺卡音乐'} aria-pressed={muted} onClick={() => { const next = !muted; setMuted(next); if (audio.current) audio.current.muted = next; }}>{muted ? <VolumeX size={14}/> : <Volume2 size={14}/>}</button><span>{audioStatus === 'error' ? '音乐暂时无法播放，祝福已经送达。' : audioStatus === 'loading' ? '正在载入节日音乐…' : audioStatus === 'ended' ? '节日音乐已播放完毕' : 'PADORU / PADORU · 仅播放一次'}</span></div>
      </> : <>
        <div className="welcome-brand"><Gift size={17}/><span>FLUENT STUDIO</span></div>
        <div className={`welcome-present-scene${stage === 'opening' ? ' is-opening' : ''}`} aria-hidden="true"><div className="welcome-gift-halo"/>{Array.from({ length: 14 }, (_, index) => <i className="welcome-gift-spark" key={index} style={{ '--spark-angle': `${index * 25.71}deg`, '--spark-delay': `${index * 0.1}s` } as CSSProperties}/>)}<div className="welcome-gift-box"><div className="welcome-gift-lid"><i/><b/></div><div className="welcome-gift-base"><i/><span aria-hidden="true"/></div></div><div className="welcome-gift-shadow"/></div>
        <h1 id="client-welcome-heading">有一份礼物，想送给你。</h1>
        <p className="welcome-intro">给忙碌的工作台，留一点惊喜。</p>
        <div className="welcome-sound-note"><Volume2 size={16}/><span>拆开时会播放一段音乐，请留意音量。</span></div>
        <button type="button" className="welcome-primary welcome-open-gift" disabled={busy || stage === 'opening'} onClick={playGift}><Gift size={18}/>{stage === 'opening' ? '正在拆开…' : '拆开礼物'}</button>
        <button type="button" className="welcome-skip" disabled={busy} onClick={() => void skipGift()}>暂时跳过</button>
      </>}
      {error && <p className="welcome-error" role="alert">{error}</p>}
    </section>
  </div>, document.body);
}
