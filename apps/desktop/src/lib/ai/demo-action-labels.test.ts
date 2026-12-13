import { expect, it } from 'vitest';

import { decodeAction, describeToken } from './demo-action-labels';
import type { KeyBinding } from '@/stores/gameProfile.store';

const buttons: KeyBinding[] = [
  { key: 'j', label: '普攻', x: 0.8, y: 0.6, modelKey: 'LB' },
  { key: 'k', label: '跳跃', x: 0.9, y: 0.5 },
];

it('按当前映射把 token 变成按钮名和映射键', () => {
  expect(describeToken('LB', buttons)).toEqual({ label: '普攻', key: 'j' });
  expect(describeToken('W', buttons)).toEqual({ label: '前进', key: 'w' });
  expect(describeToken('K', buttons)).toEqual({ label: '跳跃', key: 'k' });
  expect(describeToken('Unknown', buttons)).toEqual({ label: 'Unknown', key: '' });
});

it('解码整段动作：每组名字、高亮键、方向向量', () => {
  const decoded = decodeAction('<|action_start|>0 0 0 ; W LB ; W LB ; A ; ; ; <|action_end|>', buttons);
  expect(decoded.labels).toEqual(['前进 + 普攻', '前进 + 普攻', '左移', '', '', '']);
  expect(decoded.keys).toEqual(['w', 'j', 'a']);
  expect(decoded.vector.dy).toBeLessThan(0);
  expect(decoded.vector.dx).toBeLessThan(0);
  expect(decoded.mouse).toEqual([0, 0, 0]);
});

it('换过键位后用当前映射解释旧 token', () => {
  const remapped: KeyBinding[] = [{ key: 'u', label: '重击', x: 0.7, y: 0.7, modelKey: 'LB' }];
  expect(describeToken('LB', remapped)).toEqual({ label: '重击', key: 'u' });
  expect(describeToken('LB', [])).toEqual({ label: 'LB', key: '' });
});
