import { useEffect, useState } from 'react';
import { useChatDisplay, useListenIn, useSettings } from '../state/store';
import type { ChatProgram } from './chat-types';
import { ChatCard } from './ChatCard';

export function ChatOutput() {
  const program = useChatDisplay(), voice = useListenIn(), settings = useSettings();
  const [shown, setShown] = useState<ChatProgram | null>(null), [phase, setPhase] = useState('enter');
  useEffect(() => {
    if (program && (!program.endAt || program.endAt > Date.now())) { setShown(program); setPhase('enter'); }
    else { setPhase('exit'); const timer = setTimeout(() => setShown(null), 350); return () => clearTimeout(timer); }
  }, [program?.id]);
  useEffect(() => {
    if (!shown?.endAt) return;
    const exit = setTimeout(() => setPhase('exit'), Math.max(0, shown.endAt - Date.now()));
    const hide = setTimeout(() => setShown(null), Math.max(0, shown.endAt + 350 - Date.now()));
    return () => { clearTimeout(exit); clearTimeout(hide); };
  }, [shown?.id]);
  if (!shown) return null;
  return <div className="chat-display-output" data-phase={phase} data-program={shown.id} data-with-voice={!!voice}>
    <ChatCard key={shown.id} messages={shown.messages} colors={{ CT: settings.broadcast.ctColor, T: settings.broadcast.tColor }} />
  </div>;
}
