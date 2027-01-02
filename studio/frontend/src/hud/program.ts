import type { Match } from '../types';

type Card = { id: string; position: string };
type ElementValue = { src?: string; image?: boolean; steamId?: string; text?: string };
type Track = { id: string; key: string; asset: string; priority: number; volume: number; loop: boolean; resume: boolean };
type Intent = { loops: Track[]; oneShots: Track[] };
type Media = { system: boolean; browser: boolean; native: boolean; monitor: Intent;
  all: { browser: Intent; native: Intent }; hud: { browser: Intent; native: Intent } };
export type Program = {
  revision: string;
  scene: string;
  previous?: { scene: string; visible: Record<string, number> } | null;
  visible: Record<string, number>;
  state: { timeout: boolean; technical: boolean; defaultTechnicalPause: boolean; pauseSideCT: boolean; pauseSideT: boolean;
    visibleFocus: boolean; layerFocus: number; layerKillfeed: number; connected: boolean; running: boolean };
  outcome: { gameOver: boolean; matchWin: boolean; matchKey: string; roundKey: string };
  results: { known: boolean; key: string; name: string; score: [number, number] | null; series: [number, number]; isFinal: boolean; winner: "A" | "B" | null; manual: boolean; roundCount: number; state: "waiting" | "partial" | "ready" };
  timeout: Record<"CT" | "T", { equip: number | null; loss: number | null; timeouts: number | null }>;
  scoreboard: { A: number; B: number; series: { A: number; B: number }; needed: number; target: number | null;
    aliveA: number; aliveB: number; combat: boolean; resetKey: string;
    bp: { key: string; map: string; choice: "A" | "B" | "decider" | null; picker: string; action: string; score: string; state: string; editorScore: string; automatic: boolean }[];
    rows: { key: string; map: string; picker: 'A' | 'B' | 'decider' | null; state: string; score: string; result: string }[] };
  bomb: { round: string; state: string; actionEndsAt: number; defuseDuration: number; explosionEndsAt: number; explosionDuration: number } | null;
  clutch: { mode: string; cards: Card[]; rosters: { A: boolean; B: boolean } };
  media: Media | null;
  bindings: { nodes: Record<string, { type: string; value?: string | number | boolean }>; elements: Record<string, ElementValue> };
};

export function programFor(frame: Match): Program | undefined {
  return (frame as Match & { _program?: Program })._program;
}

// Each bit selects one viewport from the shared Rust snapshot.
const layers = new Map(['all','hud','radar','scoreboard','rosters','focus','series','announcement','killfeed','veto'].map((name, index) => [name, 1 << index]));
export const layerBit = (layer: string) => layers.get(layer) ?? 1024;
export function isVisible(program: Program | undefined, id: string, layer: string, scene?: string) {
  const map = scene && scene === program?.previous?.scene ? program.previous.visible : program?.visible;
  return !!((map?.[id] ?? 0) & layerBit(layer));
}
