import { describe, expect, it } from 'vitest';
import { formatNodes, formatScore, formatTime } from './analysis-format';

describe('formatScore', () => {
  it('shows centipawns from the red side regardless of the side to move', () => {
    expect(formatScore({ type: 'cp', value: 120 }, 'red')).toBe('+1.20');
    expect(formatScore({ type: 'cp', value: 120 }, 'black')).toBe('-1.20');
    expect(formatScore({ type: 'cp', value: -45 }, 'black')).toBe('+0.45');
    expect(formatScore({ type: 'cp', value: 0 }, 'red')).toBe('+0.00');
  });

  it('names the mating side for mate scores', () => {
    expect(formatScore({ type: 'mate', value: 3 }, 'red')).toBe('红方 3 步杀');
    expect(formatScore({ type: 'mate', value: 3 }, 'black')).toBe('黑方 3 步杀');
    expect(formatScore({ type: 'mate', value: -4 }, 'red')).toBe('黑方 4 步杀');
  });
});

describe('search info formatting', () => {
  it('abbreviates node counts and seconds', () => {
    expect(formatNodes(999)).toBe('999');
    expect(formatNodes(12_340)).toBe('12.3k');
    expect(formatNodes(2_500_000)).toBe('2.5M');
    expect(formatTime(500)).toBe('0.5s');
  });
});
