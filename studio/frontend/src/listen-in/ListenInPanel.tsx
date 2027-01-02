import { Input } from '@/components/ui/input';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, ChevronRight, Ear, LoaderCircle, Pause, Play, Radio, RefreshCw, Settings2, Sparkles, Square, Volume2, X } from 'lucide-react';
import { ListenInCard } from './ListenInCard';
import VoiceTimeline from './VoiceTimeline';
import { listenRequest, voiceTime, type ListenRequest, type ListenState } from './types';
import './listen-in-panel.css';
import { useModalSlot } from '../state/modal-queue';
import { useAudioSpectrum } from './audio-spectrum';

export default function ListenInPanel({ request = listenRequest, mobile = false, active = true, embedded = false }: { request?: ListenRequest; mobile?: boolean; active?: boolean; embedded?: boolean }) {
  const [state, setState] = useState<ListenState>(), [error, setError] = useState(''), [busy, setBusy] = useState('');
  const [teamId, setTeamId] = useState(''), [players, setPlayers] = useState<string[]>([]), [phrases, setPhrases] = useState<string[]>([]);
  const [range, setRange] = useState<[number, number]>([Date.now() - 30000, Date.now()]), [label, setLabel] = useState<string>();
  const [preview, setPreview] = useState<{ url: string; duration: number; peaks: number[] }>(), [playing, setPlaying] = useState(false), [position, setPosition] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false), [now, setNow] = useState(Date.now());
  const [historyDay, setHistoryDay] = useState(''), [historyBefore, setHistoryBefore] = useState<number>();
  const historyBeforeId = useRef<string | undefined>(undefined);
  const history = useRef<object | undefined>(undefined); history.current = historyDay || historyBefore !== undefined ? { action: 'history', day: historyDay || undefined, before: historyBefore, beforeId: historyBeforeId.current } : undefined;
  const audio = useRef<HTMLAudioElement>(null), revision = useRef(0), didSelect = useRef(false), previousRequest = useRef(request);
  const spectrum = useAudioSpectrum();
  const selection = useRef('');
  selection.current = JSON.stringify([teamId, players, range]);
  previousRequest.current = request;
  useEffect(() => {
    if (!active) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const version = revision.current;
      try {
        const result = await previousRequest.current<ListenState>(history.current);
        if (live && version === revision.current) setState(current => current && current.revision === result.revision &&
          !current.program && !result.program && current.historyDay === result.historyDay && current.historyBefore === result.historyBefore &&
          current.clips.length === result.clips.length && current.clips[0]?.id === result.clips[0]?.id &&
          JSON.stringify([current.teams, current.recognition, current.recordingDays]) === JSON.stringify([result.teams, result.recognition, result.recordingDays])
          ? current : result);
      }
      catch (error) { if (live) setError((error as Error).message); }
      if (live) timer = setTimeout(poll, 1200);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [active]);
  useEffect(() => {
    let active = true;
    didSelect.current = false; setPlayers([]); setPhrases([]); revision.current++;
    void request<ListenState>(history.current).then(value => { if (active) { didSelect.current = false; setState(value); } }).catch(issue => { if (active) setError(issue.message); });
    return () => { active = false; };
  }, [historyDay, historyBefore, request]);
  useEffect(() => {
    if (!state) return;
    if (!teamId || !state.teams.some(team => team.id === teamId)) setTeamId(state.teams[0]?.id || '');
  }, [state?.teams, teamId]);
  const clips = useMemo(() => (state?.clips || []).filter(clip => clip.teamId === teamId), [state?.clips, teamId]);
  const visible = useMemo(() => clips.filter(clip => !players.length || players.includes(clip.steamId || clip.uid)), [clips, players]);
  const people = useMemo(() => [...new Map(clips.map(clip => [clip.steamId || clip.uid, clip])).values()], [clips]);
  const sentences = useMemo(() => visible.flatMap(clip => clip.segments?.length ? clip.segments.map((segment, i) => ({ ...segment, id: clip.id + ':' + i, name: clip.name, isCoach: clip.isCoach, recognition: clip.recognition })) :
    [{ id: clip.id, start: clip.start, end: clip.end, text: clip.text, name: clip.name, isCoach: clip.isCoach, recognition: clip.recognition }]).sort((a, b) => b.start - a.start), [visible]);
  const selectedTeam = state?.teams.find(team => team.id === teamId), currentLabel = label ?? state?.preferences.label ?? 'DURING HALFTIME';
  const selectedDuration = Math.max(0, (range[1] - range[0]) / 1000);
  const available = visible.some(clip => clip.start < range[1] && clip.end > range[0]);
  useEffect(() => {
    if (didSelect.current || !visible.length) return;
    const latest = Math.max(...visible.map(clip => clip.end));
    setRange([Math.max(Math.min(...visible.map(clip => clip.start)), latest - 30000), latest]);
    didSelect.current = true;
  }, [visible]);
  useEffect(() => {
    audio.current?.pause(); setPlaying(false); setPreview(undefined); setPosition(0);
  }, [range, teamId, players]);
  useEffect(() => { if (!active) { audio.current?.pause(); setPlaying(false); } }, [active]);
  useEffect(() => { if (!state?.program) return; const timer = setInterval(() => setNow(Date.now()), 100); return () => clearInterval(timer); }, [state?.program?.id]);
  async function command(body: object, phase: string) {
    setBusy(phase); setError(''); revision.current++;
    try { const result = await request<ListenState>(body); setState(history.current ? await request<ListenState>(history.current) : result); return result; }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(''); revision.current++; }
  }
  function changeTeam(value: string) { setTeamId(value); setPlayers([]); setPhrases([]); didSelect.current = false; }
  function togglePhrase(id: string) {
    const next = phrases.includes(id) ? phrases.filter(value => value !== id) : [...phrases, id];
    const selected = sentences.filter(sentence => next.includes(sentence.id));
    if (selected.length) {
      const start = Math.min(...selected.map(sentence => sentence.start)), end = Math.max(...selected.map(sentence => sentence.end));
      if (end - start > 180000) { setError('所选语句跨度超过三分钟，请缩小选择范围。'); return; }
      setRange([start, end]);
    }
    setPhrases(next);
  }
  async function audition() {
    if (playing) { audio.current?.pause(); setPlaying(false); return; }
    setBusy('preview'); setError('');
    const selected = selection.current;
    try {
      await spectrum.resume(audio.current!);
      let result = preview;
      if (!result) {
        result = await request({ action: 'preview', teamId, players, start: range[0], end: range[1] });
        if (selection.current !== selected) return;
        setPreview(result);
      }
      const player = audio.current!;
      if (result) {
        const url = mobile ? result.url.replace('/api/listenin/', '/api/lan/listenin/') : result.url;
        if (player.getAttribute('src') !== url) { player.src = url; player.load(); }
        if (player.ended) player.currentTime = 0;
        await player.play(); setPlaying(true);
      }
    } catch (error) { setError((error as Error).message || '试听未能播放'); }
    finally { setBusy(''); }
  }
  const recognitionText = !state?.preferences.recognition ? '手动剪选'
    : state.recognition.phase === 'downloading' ? `下载模型 ${Math.round(state.recognition.progress * 100)}%`
    : state.recognition.phase === 'verifying' ? '正在校验识别组件'
    : state.recognition.phase === 'installing' ? '正在安装识别程序'
    : state.recognition.phase === 'recognizing' ? '后台逐人识别中'
    : state.recognition.phase === 'error' ? '识别暂不可用' : state.cloudRecognition ? '云端识别' : '轻量识别已开启';
  const program = state?.program;
  const programPosition = program ? Math.max(0, Math.min(program.duration, (now - program.startAt) / 1000)) : 0;
  const programActive = !!program && now >= program.startAt && now < program.endAt;
  return <div className={`listen-in-panel${mobile ? ' mobile' : ''}`}>
    {!embedded && <header className="li-page-intro"><div><span className="li-eyebrow">TEAM COMMUNICATIONS</span><h2>选手语音回放</h2><p>分别录制选手语音，选取片段并混音输出。</p></div>
      <button className="li-button" onClick={() => setSettingsOpen(true)}><Settings2 size={16} />{recognitionText}</button></header>}
    {(error || program?.outputError) && <div className="li-error" role="alert">{error || program?.outputError}<button aria-label="关闭提示" onClick={() => setError('')}><X size={15} /></button></div>}
    {state?.cloudRecognition && state.recognition.error && <div className="li-error" role="alert">{state.recognition.error}</div>}
    {!embedded && state?.preferences.recognition && !state.cloudRecognition && <RecognitionModelStatus recognition={state.recognition} busy={!!busy}
      onRetry={() => { void command({ action: 'preferences', recognition: true }, 'preferences'); }} />}
    <div className="li-top-grid">
      <section className="li-card li-source"><div className="li-section-heading"><span><AudioLines size={18} />语音来源</span><span className="li-count">{clips.length} 段独立录音</span></div>
        <div className="li-team-tabs">{state?.teams.map(team => <button key={team.id} aria-pressed={team.id === teamId} onClick={() => changeTeam(team.id)}>
          {team.logo && <img src={mobile && team.logo.startsWith('/') ? `/api/lan/voice-logo?team=${encodeURIComponent(team.id)}` : team.logo} alt="" />}<span>{team.name}</span><i style={{ background: team.color }} /></button>)}</div>
        <div className="li-source-label"><span>参与合成的音轨</span><button onClick={() => { setPlayers([]); setPhrases([]); }}>选择整队</button></div>
        <div className="li-people">{people.length ? people.map(person => {
          const id = person.steamId || person.uid, selected = !players.length || players.includes(id);
          return <button key={id} aria-pressed={selected} onClick={() => { didSelect.current = false; setPlayers(players.length ? players.includes(id) ? players.length === 1 ? [] : players.filter(value => value !== id) : [...players, id] : [id]); setPhrases([]); }}>
            <i>{selected && <Check size={12} />}</i>{person.name}{person.isCoach && <small>COACH</small>}</button>;
        }) : <p>在“语音捕获”绑定 OOPZ 成员。发言后生成独立音轨。</p>}</div>
        <div className="li-record-note"><i />每位选手独立录音 · 同步时间 · {state?.retentionMinutes === 0 ? '永久保存' : `记录保留 ${state?.retentionMinutes ?? 120} 分钟`}</div>
        {!embedded && <RetentionSettings minutes={state?.retentionMinutes ?? 120} busy={!!busy} onSave={retentionMinutes => { void command({ action: 'preferences', retentionMinutes }, 'retention'); }}/>}
      </section>
      <section className="li-card li-preview-card"><div className="li-section-heading"><span><Radio size={17} />播出效果</span><span className={program ? 'li-live' : 'li-count'}>{program ? 'ON AIR' : 'PREVIEW'}</span></div>
        <div className="li-hud-preview"><ListenInCard team={selectedTeam && { ...selectedTeam, logo: mobile && selectedTeam.logo ? `/api/lan/voice-logo?team=${encodeURIComponent(selectedTeam.id)}` : selectedTeam.logo }} label={currentLabel}
          analyser={spectrum.analyser} /></div>
        <label className="li-caption-field">窗口下方文字<Input aria-label="Listen-in 下方文字" maxLength={70} value={currentLabel} onChange={event => setLabel(event.target.value)} placeholder="DURING HALFTIME" /></label>
      </section>
    </div>
    <div className="li-history-selector"><label>录音日期<select aria-label="录音日期" value={historyDay} onChange={event => { setHistoryDay(event.target.value); setHistoryBefore(undefined); historyBeforeId.current = undefined; }}><option value="">最近录音</option>{state?.recordingDays?.slice().reverse().map(day => <option value={day} key={day}>{day} · UTC</option>)}</select></label><small>每页显示最近 3000 段，历史录音按日期查看</small>{historyBefore !== undefined && <button className="li-button" onClick={() => { setHistoryBefore(undefined); historyBeforeId.current = undefined; }}>返回最新片段</button>}{state?.nextBefore != null && <button className="li-button" onClick={() => { historyBeforeId.current = state.nextBeforeId || undefined; setHistoryBefore(state.nextBefore!); }}>更早的录音</button>}</div>
    <VoiceTimeline key={`${state?.historyDay || 'recent'}:${state?.historyBefore || ''}`} clips={visible} range={range} onRange={next => { didSelect.current = true; setRange(next); setPhrases([]); }} progress={preview ? position : undefined}
      broadcastTime={programActive && program?.team.id === teamId ? program.sourceStart + programPosition * 1000 : undefined} />
    <section className="li-transport li-card"><div className="li-range-inputs">
      <label>起始位置<span>{voiceTime(range[0])}<Input aria-label="微调录音起点" type="number" step="0.1" value={((range[0] - (clips[0]?.start || range[0])) / 1000).toFixed(1)}
        onChange={event => { const value = (clips[0]?.start || range[0]) + Number(event.target.value) * 1000; if (value < range[1] && range[1] - value <= 180000) setRange([value, range[1]]); }} /><small>秒</small></span></label>
      <ChevronRight size={16} /><label>结束位置<span>{voiceTime(range[1])}<Input aria-label="微调录音终点" type="number" step="0.1" value={((range[1] - (clips[0]?.start || range[0])) / 1000).toFixed(1)}
        onChange={event => { const value = (clips[0]?.start || range[0]) + Number(event.target.value) * 1000; if (value > range[0] && value - range[0] <= 180000) setRange([range[0], value]); }} /><small>秒</small></span></label>
      <b>{selectedDuration.toFixed(1)}<small>秒</small></b></div>
      <div className="li-transport-actions"><button className="li-button" disabled={!available || !!busy} onClick={() => void audition()}>
        {busy === 'preview' ? <LoaderCircle className="li-spin" size={16} /> : playing ? <Pause size={16} /> : <Ear size={16} />}{playing ? '暂停试听' : '本机试听'}</button>
        {program ? <button className="li-button li-danger" disabled={!!busy} onClick={() => void command({ action: 'stop' }, 'stop')}><Square size={15} />停止播出 · {Math.max(0, (program.endAt - now) / 1000).toFixed(0)}s</button>
          : <button className="li-button li-primary" disabled={!available || !!busy || selectedDuration > 180} onClick={() => { audio.current?.pause(); setPlaying(false); void command({ action: 'play', teamId, players, start: range[0], end: range[1], label: currentLabel }, 'play'); }}>
            {busy === 'play' ? <LoaderCircle className="li-spin" size={16} /> : <Play size={16} />}播放至浏览器源</button>}</div>
      <div className={`li-audition-progress${programActive ? ' li-program-progress' : ''}`}><Volume2 size={14} />{programActive && <b>正在播出</b>}<div><i style={{ width: `${programActive ? programPosition / program!.duration * 100 : preview ? position / preview.duration * 100 : 0}%` }} /></div><span>{(programActive ? programPosition : position).toFixed(1)} / {(programActive ? program!.duration : preview?.duration || selectedDuration).toFixed(1)}s</span>
        <span className="li-level-meter" aria-label={programActive ? '当前播出音量' : '当前试听音量'}>{Array.from({ length: 12 }, (_, i) => <i key={i} data-lit={programActive ? (program!.peaks[Math.floor(programPosition * 10)] || 0) > i / 12 : playing && (preview?.peaks[Math.floor(position * 10)] || 0) > i / 12} />)}</span>
        <small>试听仅在当前设备播放，点击播出后才送往浏览器源</small></div>
      <audio ref={audio} onTimeUpdate={event => setPosition(event.currentTarget.currentTime)} onEnded={() => { setPlaying(false); }} onPause={() => setPlaying(false)} />
    </section>
    <section className="li-card li-transcripts"><div className="li-section-heading"><span><Sparkles size={17} />语句剪选</span><span className="li-count">{phrases.length ? `已选 ${phrases.length} 句` : '选择语句，自动定位回放范围'}</span></div>
      <div className="li-transcript-help"><span>识别结果用于定位，可在时间轴调整。多人语音按原时间叠加。</span>
        <button onClick={() => { setPhrases([]); }} disabled={!phrases.length}>清空选择</button></div>
      {sentences.length ? <div className="li-phrase-list">{sentences.map(sentence => <button className="li-phrase" key={sentence.id} aria-pressed={phrases.includes(sentence.id)} onClick={() => togglePhrase(sentence.id)}>
        <span className="li-phrase-check">{phrases.includes(sentence.id) && <Check size={14} />}</span><time>{voiceTime(sentence.start)}</time><strong>{sentence.name}{sentence.isCoach && <small>教练</small>}</strong>
        <span className={sentence.text ? '' : 'li-unrecognized'}>{sentence.text || (sentence.recognition === 'queued' && state?.preferences.recognition ? '等待后台识别…' : sentence.recognition === 'error' ? '此段识别未完成 · 可以试听定位' : '未启用文字识别 · 点击选取这段录音')}</span><small>{((sentence.end - sentence.start) / 1000).toFixed(1)}s</small>
      </button>)}</div> : <div className="li-empty"><AudioLines size={28} /><strong>对话从这里开始</strong><p>成员发言后，录音与识别结果会自动出现。</p></div>}
    </section>
    {settingsOpen && state && <RecognitionDialog state={state} onClose={() => setSettingsOpen(false)} onDecide={value => { void command({ action: 'preferences', recognition: value }, 'preferences').then(result => { if (result) setSettingsOpen(false); }); }} busy={!!busy} />}
  </div>;
}

export function RetentionSettings({ minutes, busy, onSave }: { minutes: number; busy: boolean; onSave: (minutes: number) => void }) {
  const [value, setValue] = useState(minutes), [custom, setCustom] = useState(![0, 120, 1440, 10080, 43200].includes(minutes));
  useEffect(() => { setValue(minutes); setCustom(![0, 120, 1440, 10080, 43200].includes(minutes)); }, [minutes]);
  return <div className="li-retention-settings"><label>录音保留<select aria-label="录音保留方式" value={custom ? 'custom' : String(value)} onChange={event => {
    if (event.target.value === 'custom') { setCustom(true); setValue(value || 120); } else { setCustom(false); setValue(Number(event.target.value)); }
  }}><option value="120">2 小时</option><option value="1440">1 天</option><option value="10080">7 天</option><option value="43200">30 天</option><option value="0">永久保存</option><option value="custom">自定义时长</option></select></label>
    {custom && <label>分钟<Input aria-label="自定义录音保留分钟" type="number" min="1" max="5256000" step="1" value={value} onChange={event => setValue(Number(event.target.value))} /></label>}
    <button className="li-button" disabled={busy || value === minutes || !Number.isInteger(value) || value < (custom ? 1 : 0) || value > 5256000} onClick={() => onSave(value)}><Check size={14} />保存</button>
    {value === 0 && <small>录音永久保存在本机。</small>}</div>;
}

export function RecognitionModelStatus({ recognition, onRetry, busy = false }: {
  recognition: ListenState['recognition']; onRetry?: () => void; busy?: boolean;
}) {
  const ready = ['ready', 'recognizing'].includes(recognition.phase), failed = recognition.phase === 'error';
  const total = recognition.totalBytes || 0, received = Math.min(total, recognition.downloadedBytes || 0);
  const percent = ready ? 100 : Math.round(Math.max(0, Math.min(1, recognition.progress)) * 100);
  const title = ready ? '语音识别模型已就绪' : failed ? '语音识别暂不可用'
    : recognition.phase === 'verifying' ? `正在校验${recognition.component || '识别组件'}`
    : recognition.phase === 'installing' ? '正在安装识别程序'
    : recognition.phase === 'downloading' ? `正在下载${recognition.component || '识别组件'}` : '正在检查识别组件';
  const detail = total ? `${(received / 1000000).toFixed(1)} / ${(total / 1000000).toFixed(1)} MB` : '正在准备下载';
  return <section className={`li-model-download${ready ? ' ready' : ''}${failed ? ' failed' : ''}`} aria-label="语音识别模型状态">
    <div className="li-model-status-row"><span className="li-model-status-title">{ready ? <Check size={17} /> : failed ? <X size={17} /> : <LoaderCircle className="li-spin" size={17} />}<strong role="status">{title}</strong></span>
      <span className="li-model-status-value">{ready ? '已完成' : failed ? '未完成' : `${percent}%`}</span></div>
    <div className={`li-model-progress${!total && !ready && !failed ? ' indeterminate' : ''}`} role="progressbar" aria-label="语音识别组件下载进度"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={total || ready || failed ? percent : undefined} aria-valuetext={ready ? '下载并校验完成' : failed ? '未完成' : `${title}，${detail}`}>
      <i style={{ width: `${percent}%` }} /></div>
    <div className="li-model-status-row"><p className="li-model-help">{ready ? '已下载并通过校验，现在可在本机离线识别。' : failed ? recognition.error || '请检查网络后重试，已完成的组件会保留。' : '首次下载完成并通过校验后，会自动开始识别录音。'}</p>
      {failed && onRetry ? <button className="li-button" disabled={busy} onClick={onRetry}><RefreshCw size={14} />重新下载 / 重试</button> : !ready && <span className="li-model-bytes">{detail}</span>}</div>
  </section>;
}

export function RecognitionDialog({ state, onDecide, onClose, busy }: { state: ListenState; onDecide: (value: boolean) => void; onClose?: () => void; busy: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  return <dialog ref={dialog} className="li-modal" aria-modal="true" aria-label="启用轻量语音识别" onCancel={event => { event.preventDefault(); if (!busy) onClose ? onClose() : onDecide(false); }}>
    {onClose && <button className="li-modal-close" aria-label="关闭语音识别设置" onClick={onClose}><X size={18} /></button>}
    <div className="li-modal-icon"><Sparkles size={26} /></div><span className="li-eyebrow">语音识别</span><h2>语音转写与剪选</h2>
    {state.cloudRecognition ? <p>启用后，新录音会发送给所选服务商，可能产生费用。请先征得队员同意。密钥只加密保存在这台电脑上。</p> : <>
      <p>启用语音识别？本机会分别转写选手和教练录音，并标注近似时间。</p>
      <div className="li-model-facts"><span><Check size={15} />首次下载约 36 MB，之后离线识别</span><span><Check size={15} />在本机后台识别，不使用显卡</span><span><Check size={15} />关闭后仍可录音、试听和手动剪选</span></div>
      {state.preferences.recognition && <RecognitionModelStatus recognition={state.recognition} busy={busy} onRetry={() => onDecide(true)} />}
    </>}
    <div className="li-modal-actions"><button className="li-button" disabled={busy} onClick={() => onDecide(false)}>使用手动剪选</button>
      {!state.cloudRecognition && <button className="li-button li-primary" disabled={busy} onClick={() => onDecide(true)}>{busy ? <LoaderCircle className="li-spin" size={16} /> : <Sparkles size={16} />}{state.preferences.recognition ? '保持开启 / 重试下载' : '启用轻量识别'}</button>}</div>
  </dialog>;
}

export function ListenInOnboarding() {
  const [state, setState] = useState<ListenState>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const visible = useModalSlot('listenin-onboarding', !!state && state.preferences.recognition === null, 37);
  useEffect(() => { let active = true; void listenRequest<ListenState>().then(result => { if (active) setState(result); }).catch(() => {}); return () => { active = false; }; }, []);
  if (!state || !visible) return null;
  return <><RecognitionDialog state={state} busy={busy} onDecide={value => {
    setBusy(true); void listenRequest<ListenState>({ action: 'preferences', recognition: value }).then(setState).catch(error => setError(error.message)).finally(() => setBusy(false));
  }} />{error && <p className="li-onboarding-error" role="alert">{error}</p>}</>;
}
