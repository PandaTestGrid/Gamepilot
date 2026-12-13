import { expect, it } from 'vitest';

import { adviceReasonText } from './advice-reason';

it('把给建议时的英文拒绝原因换成中文，并带上当前轮到谁', () => {
  expect(adviceReasonText('not our turn', 'up')).toContain('当前轮到上家');
  expect(adviceReasonText('not our turn', null)).toBe('还没轮到你出牌');
  expect(adviceReasonText('own hand is not verified', 'self')).toContain('新牌局');
  expect(adviceReasonText('game is over', null)).toContain('已结束');
  expect(adviceReasonText('unresolved observations require confirmation or correction', 'self')).toContain('对不上');
  expect(adviceReasonText('其它中文原因', 'self')).toBe('其它中文原因');
});
