export interface TournamentPlayer {
  steamId: string;
  name: string;
  realName: string;
  country: string;
  avatar: string;
  portrait: string;
  isCoach: boolean;
}
export interface TournamentTeam {
  id: string;
  name: string;
  short: string;
  logo: string;
  color: string;
  roster: string[];
  coachSteamId: string;
}
export interface TournamentStage {
  id: string;
  name: string;
  format: string;
  order: number;
  pointsWin: number;
  pointsDraw: number;
  teamOrder: string[];
  diagramPositions: { id: string; x: number; y: number }[];
}
export interface TournamentSource {
  matchId: string;
  outcome: "winner" | "loser";
}
export interface TournamentMapResult {
  id: string;
  map: string;
  scoreA: number;
  scoreB: number;
  playedAt: string;
  players: {
    steamId: string;
    name: string;
    team: "A" | "B";
    kills: number | null;
    deaths: number | null;
    assists: number | null;
    damage: number | null;
    adr: number | null;
  }[];
}
export interface TournamentMatch {
  id: string;
  name: string;
  stageId: string;
  group: string;
  bracket: string;
  round: number;
  order: number;
  scheduledAt: string;
  streamId: string;
  bestOf: number;
  status: "scheduled" | "live" | "finished" | "postponed" | "cancelled";
  teamAId: string;
  teamBId: string;
  sideA: "CT" | "T";
  sourceA: TournamentSource | null;
  sourceB: TournamentSource | null;
  scoreA: number;
  scoreB: number;
  winnerId: string;
  resultMode: "score" | "adjudication";
  resultReason: string;
  veto: Record<string, any>[];
  mapResults: TournamentMapResult[];
  resultUpdatedAt: string;
  notes: string;
}
export interface Tournament {
  id: string;
  name: string;
  description: string;
  logo: string;
  timeZone: string;
  updatedAt: string;
  stages: TournamentStage[];
  players: TournamentPlayer[];
  teams: TournamentTeam[];
  matches: TournamentMatch[];
  broadcastMatchId: string;
  nextMatchId: string;
}
export interface TournamentCollection {
  version: 1;
  items: Tournament[];
}
export const tournamentDefaults: TournamentCollection;
export const tournamentStatuses: string[];
export const tournamentFormats: string[];
export function validateTournament(input: unknown): Tournament;
export function validateTournaments(input?: unknown): TournamentCollection;
export function mergeTournamentDocument(
  previous: Tournament | null | undefined,
  input: unknown,
): Tournament;
export function updateTournamentFeedBaseline(previous: any, input: any): any;
export function changedTournamentDocument(previous: any, input: any): any;
export function resolveTournamentBracket(input: Tournament): Tournament;
export function tournamentStandings(
  tournament: Tournament,
  stageId?: string,
  group?: string,
): {
  teamId: string;
  name: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  points: number;
  mapsFor: number;
  mapsAgainst: number;
}[];
export function nextTournamentMatch(
  tournament: Tournament,
  activeMatchId?: string,
  streamId?: string,
): TournamentMatch | null;
export function generateTournamentMatches(
  tournament: Tournament,
  stageId: string,
  teamIds: string[],
  bestOf?: number,
): Tournament;
