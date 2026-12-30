import type { ListenRequest } from './types';

export type ChatMessage = { id: string; steamId: string; name: string; text: string; side: 'CT' | 'T'; teamOnly: boolean; at: number; round: number };
export type ChatProgram = { id: string; shownAt: number; endAt: number | null; messages: ChatMessage[] };
export type ChatColors = { CT: string; T: string };
export type ChatState = { messages: ChatMessage[]; program: ChatProgram | null; duration: number; colors: ChatColors;
  sources?: { mode: 'live' | 'demo'; gsi: boolean; hlae: boolean; log: 'reading' | 'waiting' | 'missing' | 'unavailable' } };
export const chatRequest: ListenRequest = async <T,>(body?: object): Promise<T> => {
  const response = await fetch('/api/chat-display', { cache: 'no-store', ...(body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || '文字展示操作未完成');
  return value as T;
};
