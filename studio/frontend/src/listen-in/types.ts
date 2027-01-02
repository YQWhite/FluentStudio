export type ListenTeam = { id: string; name: string; logo: string; side: 'CT' | 'T' | null; color: string; brandColor?: string };
export type VoiceClip = { id: string; bot: string; uid: string; steamId: string; teamId: string; name: string; isCoach: boolean;
  start: number; end: number; peaks: number[]; text: string; recognition: 'off' | 'queued' | 'done' | 'error'; error?: string;
  segments?: { start: number; end: number; text: string }[] };
export type ListenProgram = { id: string; url: string; startAt: number; endAt: number; duration: number; team: ListenTeam;
  sourceStart: number; sourceEnd: number;
  label: string; peaks: number[]; outputError: string };
export type ListenState = { revision: number; cloudRecognition?: boolean; preferences: { recognition: boolean | null; label: string; retentionMinutes?: number;
  recognitionModel?: 'tiny' | 'small';
  recognitionLanguage?: 'auto' | 'zh' | 'en'; recognitionAdaptive?: boolean };
  recognition: { phase: string; progress: number; error: string; component?: string; downloadedBytes?: number; totalBytes?: number }; clips: VoiceClip[]; teams: ListenTeam[];
  program: ListenProgram | null; engineAvailable: boolean; retentionMinutes: number; recordingDays?: string[]; historyDay?: string; historyBefore?: number; nextBefore?: number | null; nextBeforeId?: string | null };
export type ListenRequest = <T>(body?: object) => Promise<T>;
export const listenRequest: ListenRequest = async <T,>(body?: object): Promise<T> => {
  const response = await fetch('/api/listenin', { cache: 'no-store', ...(body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || '语音操作未完成');
  return value as T;
};
export const voiceTime = (value: number) => new Date(value).toLocaleTimeString('zh-CN', { hour12: false });
