export type Seat = 'self' | 'up' | 'down';
export type RegionId = Seat | 'hand' | 'bottom';
export interface Play {
  seat: Seat;
  cards: number[];
}
export interface Pending {
  id: number;
  kind: string;
  seat?: string;
  cards: number[];
  reason: string;
}
export interface GameState {
  landlord: Seat;
  position: 'landlord' | 'landlord_up' | 'landlord_down';
  turn: Seat;
  initialHand: number[];
  hand: number[];
  bottom: number[];
  history: Play[];
  pending: Pending[];
  remaining: Record<Seat, number>;
  played: Record<Seat, number[]>;
  unknown: number[];
  over: boolean;
  handVerified: boolean;
  stableFrames: number;
  frameId: number;
  timestamp: number;
}
export interface Setup {
  landlord: Seat;
  initialHand: number[];
  bottom: number[];
  stableFrames?: number;
}
export interface Correction extends Partial<Setup> {
  history?: Play[];
  confirmedHand?: number[];
}
export interface AdviceInput {
  position: string;
  hand: number[];
  three_landlord_cards: number[];
  history: number[][];
}
export interface Move {
  type: string;
  rank: number;
  size: number;
  length: number;
}
export interface GameStateApi {
  createGame(options: Setup): GameState;
  observe(
    state: GameState,
    frame: { frameId: number; timestamp: number; regions: Partial<Record<RegionId, number[]>> },
  ): GameState;
  recordPlay(state: GameState, seat: Seat, cards: number[]): GameState;
  recordPass(state: GameState, seat: Seat): GameState;
  undo(state: GameState): GameState;
  correct(state: GameState, changes: Correction): GameState;
  dismissPending(state: GameState, id: number): GameState;
  adviceInput(state: GameState): { ok: true; input: AdviceInput } | { ok: false; reason: string };
  parseRank(label: string | number, map?: Record<string, number | null>): number | null;
  roles(landlord: Seat): Record<Seat, string>;
  move(cards: number[]): Move;
}
/** Pure observed-state reducer, copied from the validated offline extension and ESM-wrapped only. */
export const gameState: GameStateApi;
