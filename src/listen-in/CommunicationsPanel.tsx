import { memo, useState } from 'react';
import { AudioLines, MessageSquare, Settings2 } from 'lucide-react';
import ListenInPanel from './ListenInPanel';
import ChatPanel from './ChatPanel';
import ListenInSettings from './ListenInSettings';
import type { ListenRequest } from './types';
import { SectionTabs } from '../design/ui';

export default memo(function CommunicationsPanel({ request, chatRequest, mobile = false }: { request?: ListenRequest; chatRequest?: ListenRequest; mobile?: boolean }) {
  const [tab, setTab] = useState<'voice' | 'text' | 'settings'>('voice');
  return <div className={`communications-panel${mobile ? ' mobile' : ''}`} data-tour="in-game-interaction">
    <SectionTabs vertical={!mobile} label="局内语音与文字子分页" value={tab} onChange={next => setTab(next as typeof tab)} items={[
      { id: 'voice', label: '语音', description: '录音 · 语句剪选 · 多轨回放', icon: <AudioLines size={17}/>, content: <ListenInPanel request={request} mobile={mobile} active={tab === 'voice'} embedded={!mobile}/> },
      { id: 'text', label: '文字', description: '聊天记录 · 选取与播出', icon: <MessageSquare size={17}/>, content: <ChatPanel request={chatRequest} mobile={mobile} embedded={!mobile}/> },
      ...(!mobile ? [{ id: 'settings', label: '设置', description: '语音识别 · 录音保存', icon: <Settings2 size={17}/>, content: <ListenInSettings request={request}/> }] : []),
    ]}/>
  </div>;
});
