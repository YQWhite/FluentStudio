import { useId, useState } from 'react';
import { AudioLines, MessageSquare } from 'lucide-react';
import ListenInPanel from './ListenInPanel';
import ChatPanel from './ChatPanel';
import type { ListenRequest } from './types';

export default function CommunicationsPanel({ request, chatRequest, mobile = false }: { request?: ListenRequest; chatRequest?: ListenRequest; mobile?: boolean }) {
  const [tab, setTab] = useState<'voice' | 'text'>('voice'), id = useId();
  return <div className={`communications-panel${mobile ? ' mobile' : ''}`}>
    <div className="communications-tabs" role="tablist" aria-label="局内语音与文字子分页" onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); const next = event.key === 'Home' ? 'voice' : event.key === 'End' ? 'text' : tab === 'voice' ? 'text' : 'voice';
      setTab(next); document.getElementById(`${id}-${next}`)?.focus();
    }}>
      <button id={`${id}-voice`} role="tab" aria-selected={tab === 'voice'} aria-controls={`${id}-voice-panel`} tabIndex={tab === 'voice' ? 0 : -1} onClick={() => setTab('voice')}><AudioLines size={16} />语音</button>
      <button id={`${id}-text`} role="tab" aria-selected={tab === 'text'} aria-controls={`${id}-text-panel`} tabIndex={tab === 'text' ? 0 : -1} onClick={() => setTab('text')}><MessageSquare size={16} />文字</button>
    </div>
    <div id={`${id}-voice-panel`} role="tabpanel" aria-labelledby={`${id}-voice`} hidden={tab !== 'voice'}><ListenInPanel request={request} mobile={mobile} active={tab === 'voice'} /></div>
    <div id={`${id}-text-panel`} role="tabpanel" aria-labelledby={`${id}-text`} hidden={tab !== 'text'}>{tab === 'text' && <ChatPanel request={chatRequest} mobile={mobile} />}</div>
  </div>;
}
