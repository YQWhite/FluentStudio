export interface VoiceMember {
  uid: string; rtc: string; name: string; inChannel: boolean; connected: boolean; published: boolean;
  identityConflict: boolean; speaking: boolean; micMuted: boolean | null; volume: number;
}
export interface VoiceBinding { uid: string; channel: string; steamId: string; teamId: string }
export interface VoiceBot {
  id: 'A' | 'B'; account: { uid: string; name: string } | null; teamId: string;
  area: { id: string; name: string } | null; channel: { id: string; name: string } | null;
  bindings: VoiceBinding[]; members: VoiceMember[]; phase: string; error: string;
  loggedIn: boolean; busy: boolean; saved: boolean; updatedAt: number; loginMessage: string;
}
export interface VoiceState {
  runtime: { phase: string; progress: number; error: string };
  bots: VoiceBot[];
}
export interface VoiceRoom { id: string; name: string }
export interface VoiceGsiPlayer { steamId: string; name: string; side: 'CT' | 'T' | null }
