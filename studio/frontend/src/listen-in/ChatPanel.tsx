import { InputGroup, InputGroupInput, InputGroupAddon } from '@/components/ui/input-group';
import { Input } from '@/components/ui/input';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check, Eye, LoaderCircle, MessageSquare, Search, Square, X } from 'lucide-react';
import { chatRequest, type ChatState } from './chat-types';
import { ChatCard } from './ChatCard';
import { voiceTime, type ListenRequest } from './types';
import { patchClientPreferences, subscribeClientPreferences } from '../state/client-preferences';

export default function ChatPanel({ request = chatRequest, mobile = false, embedded = false }: { request?: ListenRequest; mobile?: boolean; embedded?: boolean }) {
  const [state, setState] = useState<ChatState>(), [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState(''), [side, setSide] = useState('all'), [error, setError] = useState('');
  const [duration, setDuration] = useState<number>(), [busy, setBusy] = useState(false);
  useEffect(() => subscribeClientPreferences(value => setDuration(value.chatDuration)), []);
  const requestRef = useRef(request), revision = useRef(0); requestRef.current = request;
  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const version = revision.current;
      try { const next = await requestRef.current<ChatState>(); if (active && version === revision.current) setState(next); }
      catch (error) { if (active) setError((error as Error).message); }
      if (active) timer = setTimeout(poll, 1000);
    };
    void poll(); return () => { active = false; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (state) setSelected(current => current.filter(id => state.messages.some(message => message.id === id)));
  }, [state?.messages]);
  const messages = state?.messages || [], selectedMessages = messages.filter(message => selected.includes(message.id));
  const visible = useMemo(() => [...messages].reverse().filter(message => (side === 'all' || message.side === side) &&
    `${message.name} ${message.text} ${message.steamId}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [state?.messages, side, search]);
  const colors = state?.colors || { CT: '#8dcee7', T: '#f3d98d' };
  const source = state?.sources;
  const hint = source?.mode === 'demo' ? '当前使用模拟数据。切换到实时数据后，再接收局内聊天。'
    : !source?.gsi ? '等待 CS2 观战数据。收到选手名单后才能匹配发言人。'
    : source.log !== 'reading' ? '若看不到聊天，请退出 CS2，再从导播工作台启动观战。手动启动请添加 -condebug。'
    : '只显示能匹配到场上选手的新消息。选中后才能播出。';
  async function command(body: object) {
    setBusy(true); setError(''); revision.current++;
    try { setState(await request<ChatState>(body)); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); revision.current++; }
  }
  function toggle(id: string) {
    if (!selected.includes(id) && selected.length >= 6) { setError('最多选择 6 条聊天。'); return; }
    setError(''); setSelected(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  }
  return <div className={`listen-in-panel chat-panel${mobile ? ' mobile' : ''}`}>
    {!embedded && <header className="li-page-intro"><div><span className="li-eyebrow">IN-GAME MESSAGES</span><h2>局内聊天播出</h2><p>按 SteamID 显示选手名称，选择消息后发送到浏览器源。</p></div></header>}
    {error && <div className="li-error" role="alert">{error}<button aria-label="关闭提示" onClick={() => setError('')}><X size={15} /></button></div>}
    <div className="chat-panel-grid">
      <section className="li-card chat-message-source"><div className="li-section-heading"><span><MessageSquare size={17} />局内聊天</span><span className="li-count">{messages.length} 条 · 已选 {selectedMessages.length} / 6</span></div>
        {source && <div className="chat-input-status">
          <span data-active={source.gsi}>GSI</span><span data-active={source.hlae}>HLAE</span>
          <span data-active={source.log === 'reading'}>{source.log === 'reading' ? '正在读取游戏日志' : source.log === 'unavailable' ? '游戏日志不可读' : '等待游戏日志'}</span>
        </div>}
        <div className="chat-filters"><InputGroup><InputGroupAddon><Search size={15} /></InputGroupAddon><InputGroupInput aria-label="搜索局内聊天" placeholder="搜索选手、SteamID 或聊天内容" value={search} onChange={event => setSearch(event.target.value)} /></InputGroup>
          <select aria-label="筛选聊天阵营" value={side} onChange={event => setSide(event.target.value)}><option value="all">全部阵营</option><option value="CT">CT · 防守方</option><option value="T">T · 进攻方</option></select></div>
        <div className="chat-selection-note"><span>按发送顺序显示，名称颜色对应阵营。</span><button disabled={!selected.length} onClick={() => setSelected([])}>取消选择</button></div>
        <div className="chat-message-list">{visible.length ? visible.map(message => <button className="chat-message-choice" key={message.id} aria-pressed={selected.includes(message.id)} onClick={() => toggle(message.id)}>
          <i className="li-phrase-check">{selected.includes(message.id) && <Check size={13} />}</i>
          <div><div className="chat-message-meta"><strong style={{ '--chat-player-color': colors[message.side], color: 'var(--chat-player-color)' } as CSSProperties}>{message.name}</strong><span>{message.teamOnly ? '队内' : '全体'}</span><time>{voiceTime(message.at)}</time></div><p>{message.text}</p><small>{message.steamId}</small></div>
        </button>) : <div className="li-empty"><MessageSquare size={28} /><strong>{messages.length ? '没有符合筛选条件的聊天' : '等待局内聊天'}</strong><p>{messages.length ? '试试其他选手、关键词或阵营。' : hint}</p></div>}</div>
        <div className="li-record-note">保留 2 小时内最近 500 条消息。选择后才会播出。</div>
      </section>
      <section className="li-card chat-preview-card"><div className="li-section-heading"><span><Eye size={17} />播出效果</span><span className={state?.program ? 'li-live' : 'li-count'}>{state?.program ? 'ON AIR' : 'PREVIEW'}</span></div>
        <div className="chat-hud-preview">{selectedMessages.length ? <ChatCard messages={selectedMessages} colors={colors} /> : <div className="chat-preview-empty"><MessageSquare size={25} /><span>从左侧选择要展示的聊天</span></div>}</div>
        <div className="chat-display-controls"><label>展示时长<select aria-label="聊天展示时长" value={duration ?? state?.duration ?? 8} onChange={event => {
          const next = Number(event.target.value);
          setDuration(next); patchClientPreferences({ chatDuration: next });
        }}>
          <option value={5}>5 秒</option><option value={8}>8 秒</option><option value={12}>12 秒</option><option value={20}>20 秒</option><option value={0}>手动收起</option></select></label>
          <button className="li-button li-primary" disabled={!selectedMessages.length || busy} onClick={() => void command({ action: 'show', ids: selectedMessages.map(message => message.id), duration: duration ?? state?.duration ?? 8 })}>
            {busy ? <LoaderCircle className="li-spin" size={16} /> : <Eye size={16} />}展示至浏览器源</button>
          {state?.program && <button className="li-button li-danger" disabled={busy} onClick={() => void command({ action: 'hide' })}><Square size={15} />收起聊天窗口</button>}
        </div>
      </section>
    </div>
  </div>;
}
