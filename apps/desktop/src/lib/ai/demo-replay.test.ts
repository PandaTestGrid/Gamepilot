import { expect, it } from 'vitest';

import { buildReplayChunks, buildReplayPlan, sampleKeys } from './demo-replay';
import type { KeyBinding } from '@/stores/gameProfile.store';

const buttons: KeyBinding[] = [
  { key: 'j', label: '普攻', x: 0.8, y: 0.6, modelKey: 'LB' },
  { key: 'k', label: '跳跃', x: 0.9, y: 0.5 },
];
const action = (group: string): string =>
  `<|action_start|>0 0 0 ; ${Array.from({ length: 6 }, () => group).join(' ; ')}<|action_end|>`;

it('一帧动作解析成当前映射下的按键', () => {
  expect(sampleKeys(action('W LB'), buttons)).toEqual(['w', 'j']);
  expect(sampleKeys(action('W A'), buttons)).toEqual(['w', 'a']);
  expect(sampleKeys(action('Unknown'), buttons)).toEqual([]);
});

it('相邻相同的按键合并成一次长按，变化时才切换', () => {
  const chunks = buildReplayChunks([action('W'), action('W'), action('W LB'), action('LB')], buttons);
  expect(chunks).toHaveLength(1);
  const events = chunks[0] ?? [];
  expect(events).toEqual([
    { atMs: 0, phase: 'down', key: 'w' },
    { atMs: 400, phase: 'down', key: 'j' },
    { atMs: 600, phase: 'up', key: 'w' },
    { atMs: 800, phase: 'up', key: 'j' },
  ]);
});

it('长录制裁成多段，每段结尾都松开全部键', () => {
  const frames = Array.from({ length: 100 }, () => action('W'));
  const chunks = buildReplayChunks(frames, buttons);
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks) {
    expect(chunk.at(-1)?.phase).toBe('up');
    expect(Math.max(...chunk.map((event) => event.atMs))).toBeLessThanOrEqual(10_000);
  }
  // 段内不应该出现「重复按下同一个键」
  for (const chunk of chunks) {
    const pressed = new Set<string>();
    for (const event of chunk) {
      if (event.phase === 'down') {
        expect(pressed.has(event.key)).toBe(false);
        pressed.add(event.key);
      } else {
        expect(pressed.has(event.key)).toBe(true);
        pressed.delete(event.key);
      }
    }
  }
});

it('计划保留原始采样偏移与数量，跳过中间纯无输入段也不压缩偏移', () => {
  const frames = [
    ...Array.from({ length: 40 }, () => action('W')),
    ...Array.from({ length: 40 }, () => action('Unknown')),
    action('A'),
    action('Unknown'),
    action('Unknown'),
  ];
  const chunks = buildReplayPlan(frames, buttons);
  expect(chunks.map(({ sampleOffset, sampleCount }) => ({ sampleOffset, sampleCount }))).toEqual([
    { sampleOffset: 0, sampleCount: 40 },
    { sampleOffset: 80, sampleCount: 3 },
  ]);
  expect(chunks[1]?.events).toEqual([
    { atMs: 0, phase: 'down', key: 'a' },
    { atMs: 200, phase: 'up', key: 'a' },
  ]);
  expect(buildReplayChunks(frames, buttons)).toEqual(chunks.map((chunk) => chunk.events));
});

it('计划在自定义采样间隔时也保留原采样索引', () => {
  const frames = Array.from({ length: 18 }, () => action('W'));
  expect(
    buildReplayPlan(frames, buttons, 500).map(({ sampleOffset, sampleCount }) => ({
      sampleOffset,
      sampleCount,
    })),
  ).toEqual([
    { sampleOffset: 0, sampleCount: 16 },
    { sampleOffset: 16, sampleCount: 2 },
  ]);
});

it('没有任何按键的示范不会产生空段', () => {
  expect(buildReplayChunks([action('Unknown')], buttons)).toEqual([]);
});
