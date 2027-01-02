import type { ChatColors, ChatMessage } from './chat-types';
import './chat-display.css';

export function ChatCard({ messages, colors }: { messages: ChatMessage[]; colors: ChatColors }) {
  return <div className="chat-display-card" data-compact={messages.length > 2} aria-label="局内聊天展示">
    {messages.map(message => <div className="chat-display-message" key={message.id} title={`${message.name}: ${message.text}`}>
      <strong style={{ color: colors[message.side] }}>{message.name}</strong><span className="chat-display-text">: {message.text}</span>
    </div>)}
  </div>;
}
