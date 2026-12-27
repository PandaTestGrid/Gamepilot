import { describe, expect, it } from 'vitest';

import { catPerformance, catReactionZone, CAT_REACTION_MS } from './cat-performance';

const base = {
  nowMs: 1234,
  mouth: 0,
  gaze: { x: 0, y: 0, active: false },
  reaction: null,
} as const;

describe('小猫表情与交互', () => {
  it('按位置识别摸头、戳肚子、尾巴和爪子', () => {
    expect(catReactionZone(0.5, 0.2)).toBe('head');
    expect(catReactionZone(0.5, 0.65)).toBe('belly');
    expect(catReactionZone(0.1, 0.8)).toBe('tail');
    expect(catReactionZone(0.9, 0.8)).toBe('paw');
  });

  it('不同通话阶段使用不同表情', () => {
    const listening = catPerformance({ ...base, phase: 'listening' });
    const acting = catPerformance({ ...base, phase: 'acting' });
    const error = catPerformance({ ...base, phase: 'error' });
    expect(listening.params.PARAM_EYE_FORM).toBeLessThan(-0.5);
    expect(listening.params.PARAM_BIG_FACE).toBeGreaterThan(0.2);
    expect(acting.params.PARAM_EYE_FORM).toBeGreaterThan(0.2);
    expect(acting.params.PARAM_TAIL_ANGRY).toBeGreaterThan(0.1);
    expect(error.params.PARAM_EAR_L).toBeLessThan(-0.5);
    expect(error.params.PARAM_MOUTH_FORM).toBe(2);
    expect(error.params.PARAM_MOUTH_OPEN_Y).toBe(0);
  });

  it('说话时口型跟随音频，越响表情越兴奋', () => {
    const quiet = catPerformance({ ...base, phase: 'speaking', mouth: 0 });
    const loud = catPerformance({ ...base, phase: 'speaking', mouth: 1 });
    expect(quiet.params.PARAM_MOUTH_OPEN_Y).toBe(0);
    expect(loud.params.PARAM_MOUTH_OPEN_Y).toBe(1);
    expect(loud.params.PARAM_BIG_FACE ?? 0).toBeGreaterThan(quiet.params.PARAM_BIG_FACE ?? 0);
    expect(loud.params.PARAM_TAIL ?? 0).toBeGreaterThan(quiet.params.PARAM_TAIL ?? 0);
  });

  it('摸头会闭眼开心吐舌，拉尾巴会生气', () => {
    const nowMs = 5000;
    const head = catPerformance({
      ...base,
      nowMs,
      phase: 'idle',
      reaction: { zone: 'head', startedAtMs: nowMs - Math.round(CAT_REACTION_MS.head * 0.55) },
    });
    expect(head.params.PARAM_EYE_L_OPEN).toBe(0);
    expect(head.params.PARAM_TONGUE).toBeGreaterThan(0.5);
    expect(head.params.PARAM_BIG_FACE).toBeGreaterThan(0.3);

    const tail = catPerformance({
      ...base,
      nowMs,
      phase: 'idle',
      reaction: { zone: 'tail', startedAtMs: nowMs - 200 },
    });
    expect(tail.params.PARAM_EAR_L).toBeLessThan(-0.5);
    expect(tail.params.PARAM_TAIL_ANGRY).toBeGreaterThan(0.4);
    expect(tail.params.PARAM_EYE_FORM).toBeGreaterThan(0.3);
  });

  it('眼睛跟随指针偏移，互动过期后恢复阶段表情', () => {
    const center = catPerformance({ ...base, phase: 'idle' });
    const look = catPerformance({ ...base, phase: 'idle', gaze: { x: 1, y: -1, active: true } });
    expect(look.params.PARAM_EYE_BALL_X).toBeGreaterThan(0.7);
    expect(look.params.PARAM_EYE_BALL_Y).toBeLessThan(-0.7);
    expect(look.additions.PARAM_ANGLE_X ?? 0).not.toBeCloseTo(center.additions.PARAM_ANGLE_X ?? 0);

    const expired = catPerformance({
      ...base,
      nowMs: 9000,
      phase: 'idle',
      reaction: { zone: 'head', startedAtMs: 100 },
    });
    expect(expired.params.PARAM_EYE_L_OPEN).toBeUndefined();
    expect(expired.params.PARAM_TONGUE).toBe(0);
  });
});
