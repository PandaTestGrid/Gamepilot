import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gameState as G, type GameState, type RegionId } from './game-state.js';

const initial = [3,3,3,4,4,5,6,7,8,9,10,10,11,12,13,14,17,17,20,30];
const setup = (): GameState => G.createGame({ landlord: 'self', initialHand: initial, bottom: [3,20,30] });
function frames(state: GameState, regions: Partial<Record<RegionId, number[]>>, count = 3): GameState {
  let next = state;
  for (let i = 0; i < count; i++) next = G.observe(next, { frameId: next.frameId + 1, timestamp: next.timestamp + 100, regions });
  return next;
}

describe('ESM observed-state reducer vendor integrity', () => {
  it('retains the exact validated offline function body, independent of wrapper/line endings', () => {
    const source = readFileSync('src/features/douzero-extension-vendor/game-state.js', 'utf8').replace(/\r\n/g, '\n');
    const body = source.slice(source.indexOf("  'use strict';"), source.lastIndexOf('})();')).trimEnd();
    // SHA256 of external validated UMD reducer body, not an external runtime file dependency.
    expect(createHash('sha256').update(body).digest('hex')).toBe('30edcbc5ac1cfa1f16cc004af670b3c6347aed7e48439ac16994a3552b2231c4');
  });

  it('maps physical seat order and emits only the four observed inference fields', () => {
    expect(G.roles('up')).toEqual({ up: 'landlord', self: 'landlord_down', down: 'landlord_up' });
    expect(G.roles('down')).toEqual({ down: 'landlord', up: 'landlord_down', self: 'landlord_up' });
    const state = setup();
    expect(state.unknown).toHaveLength(34);
    const advice = G.adviceInput(state);
    expect(advice.ok).toBe(true);
    if (!advice.ok) throw Error(advice.reason);
    expect(Object.keys(advice.input).sort()).toEqual(['hand','history','position','three_landlord_cards']);
    expect(advice.input.history).toEqual([]);
    expect(state).not.toHaveProperty('opponentHands');
  });

  it('rejects impossible setup, ambiguous aliases and illegal combinations', () => {
    expect(() => G.createGame({ landlord: 'self', initialHand: Array<number>(20).fill(3), bottom: [3,4,5] })).toThrow();
    expect(() => G.createGame({ landlord: 'self', initialHand: initial, bottom: [6,6,6] })).toThrow();
    expect(G.parseRank('joker')).toBeNull();
    expect(G.parseRank('red')).toBeNull();
    expect(G.parseRank('red', { red: 30 })).toBe(30);
    expect(G.parseRank('♠A')).toBe(14);
    expect(() => G.move([3,4])).toThrow();
    expect(() => G.move([10,11,12,13,14,17])).toThrow();
    expect(G.move([3,3,3,4,4,4,5,5,6,6]).type).toBe('airplanePairs');
  });

  it('stabilizes three distinct frames without mutating input or replaying visible cards', () => {
    const original = setup();
    let state = frames(original, { self: [3] }, 2);
    expect(state.history).toHaveLength(0);
    state = frames(state, { self: [3] });
    expect(state.history).toHaveLength(1);
    expect(original.history).toHaveLength(0);
    expect(frames(state, { self: [3] }, 10).history).toHaveLength(1);
    expect(G.observe(state, { frameId: state.frameId, timestamp: state.timestamp + 1, regions: { down: [4] } })).toBe(state);
  });

  it('never infers missing passes and requires confirmation for repeated old overlays', () => {
    let state = frames(setup(), { self: [3] });
    state = frames(state, { self: [], down: [], up: [] });
    expect(state.history).toHaveLength(1);
    state = G.recordPass(state, 'down'); state = G.recordPass(state, 'up');
    expect(() => G.recordPass(state, 'self')).toThrow();
    state = frames(state, { self: [3] });
    expect(state.history).toHaveLength(3);
    expect(state.pending[0]!.reason).toContain('prior overlay');
    expect(G.adviceInput(state).ok).toBe(false);
    state = G.recordPlay(state, 'self', [3]);
    expect(state.history).toHaveLength(4);
    expect(state.pending).toHaveLength(0);
  });

  it('queues simultaneous/out-of-turn detections rather than guessing chronology', () => {
    const state = frames(setup(), { self: [3], down: [4] });
    expect(state.history).toHaveLength(0);
    expect(state.pending).toHaveLength(2);
    expect(G.adviceInput(state).ok).toBe(false);
    expect(() => G.recordPlay(setup(), 'up', [5])).toThrow();
  });

  it('validates same-frame own hand delta and rejects unresolved mismatch', () => {
    let state = frames(setup(), { self: [3], hand: initial.slice(1) });
    expect(state.pending).toHaveLength(0);
    expect(state.handVerified).toBe(true);
    state = frames(state, { hand: [3] });
    expect(state.hand).toHaveLength(19);
    expect(state.handVerified).toBe(false);
    expect(() => G.dismissPending(state, state.pending[0]!.id)).toThrow();
    expect(G.correct(state, { confirmedHand: state.hand }).pending).toHaveLength(0);
  });

  it('capture gaps require explicit review; undo rebuilds counts and accepted history', () => {
    let state = frames(setup(), { hand: initial });
    state = G.observe(state, { frameId: state.frameId + 1, timestamp: state.timestamp + 3100, regions: { hand: initial } });
    expect(state.pending[0]!.kind).toBe('gap');
    expect(() => G.dismissPending(state, state.pending[0]!.id)).toThrow();
    expect(G.adviceInput(state).ok).toBe(false);
    state = G.correct(state, {});
    expect(G.adviceInput(state).ok).toBe(true);
    state = G.recordPlay(state, 'self', [3]);
    const undone = G.undo(state);
    expect(undone.hand).toHaveLength(20);
    expect(undone.history).toHaveLength(0);
    expect(state.history).toHaveLength(1);
  });
});
