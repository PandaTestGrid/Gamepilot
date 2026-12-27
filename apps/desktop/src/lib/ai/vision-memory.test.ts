import { describe, expect, it } from 'vitest';
import { VISION_SHARED_SYSTEM_PROMPT, VisionMemory, estimateVisionTextTokens, type VisionMemoryFrame } from './vision-memory';

const frame: VisionMemoryFrame = { dataUrl: 'data:image/jpeg;base64,FRAME', index: 12, ts: 123.45, width: 640, height: 480 };
const options = { systemPrompt: '固定前缀', maxTokens: 4000, reserveOutputTokens: 0, pinPrefixTokens: 0, imageTokenEstimate: 40, maxSummaryChars: 300, now: () => 1_000_000 };

describe('append-only shared multimodal memory', () => {
  it('keeps one immutable system prefix for fast and slow calls', () => {
    const memory = new VisionMemory();
    memory.appendUser('打开设置', [frame], true);
    memory.appendAssistant('click 100 200');
    const fast = memory.modeMessages('FAST_ACTION', '最新目标');
    const slow = memory.modeMessages('LOW_THINK_REFLECT', '验收当前画面');
    expect(fast[0]).toEqual({ role: 'system', content: VISION_SHARED_SYSTEM_PROMPT });
    expect(slow.slice(0, -1)).toEqual(fast.slice(0, -1));
    expect(JSON.stringify(fast.at(-1))).toContain('[MODE: FAST_ACTION]');
    expect(JSON.stringify(slow.at(-1))).toContain('[MODE: LOW_THINK_REFLECT]');
    expect(memory.stats().prefixEpoch).toBe(0);
    expect(VISION_SHARED_SYSTEM_PROMPT).not.toContain('run_bash');
  });

  it('appending does not mutate previously returned arrays, message objects or frame metadata', () => {
    const inputFrame = { ...frame };
    const memory = new VisionMemory({ ...options });
    memory.appendUser('初始目标', [inputFrame], true);
    memory.appendAssistant('say "已收到"\ndone "ready"');
    const before = memory.messages();
    const serialized = JSON.stringify(before);
    inputFrame.dataUrl = 'CHANGED';
    memory.appendUser('新目标');
    const next = memory.messages();
    expect(JSON.stringify(before)).toBe(serialized);
    expect(next.slice(0, before.length)).toEqual(before);
    expect(JSON.stringify(before)).toContain('data:image/jpeg;base64,FRAME');
    expect(memory.turns()[0]?.frames[0]).toEqual(frame);
    expect(Object.isFrozen(before[1])).toBe(true);
  });

  it('preserves user/assistant alternation when a prior turn is interrupted', () => {
    const memory = new VisionMemory(options);
    memory.appendUser('第一条');
    const initial = memory.messages();
    memory.appendUser('新的用户指令');
    expect(memory.messages().map((entry) => entry.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(memory.messages().slice(0, initial.length)).toEqual(initial);
    expect(() => new VisionMemory(options).appendAssistant('无对应用户')).toThrow();
  });

  it('ephemeral partial/noop watch probes do not commit, compact or alter pinned history', () => {
    const memory = new VisionMemory(options);
    memory.appendUser('监控下载', [frame], true);
    memory.appendAssistant('say "正在观察"\ndone "watching"');
    const before = memory.messages();
    const stats = memory.stats();
    for (let index = 0; index < 30; index++) {
      const probe = memory.ephemeralUser(`部分语音 ${index}`, [frame]);
      expect(probe.slice(0, before.length)).toEqual(before);
    }
    expect(memory.messages()).toEqual(before);
    expect(memory.stats()).toEqual(stats);
  });

  it('ephemeral probes append a temporary interrupted pair without committing it', () => {
    const memory = new VisionMemory(options);
    memory.appendUser('未回复目标');
    const before = memory.messages();
    expect(memory.ephemeralUser('新画面').map((entry) => entry.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(memory.messages()).toEqual(before);
  });

  it('uses a Chinese-aware text estimate and accounts for images', () => {
    expect(estimateVisionTextTokens('')).toBe(0);
    expect(estimateVisionTextTokens('中文')).toBeGreaterThan(estimateVisionTextTokens('ab'));
    const empty = new VisionMemory(options);
    const images = new VisionMemory(options);
    empty.appendUser('内容');
    images.appendUser('内容', [frame]);
    expect(images.stats().estimatedTokens - empty.stats().estimatedTokens).toBeGreaterThanOrEqual(40);
    expect(images.stats().attachedImages).toBe(1);
  });

  it('below the high-water mark does not evict or rebuild any prefix', () => {
    const memory = new VisionMemory(options);
    memory.appendUser('开场', [], true);
    memory.appendAssistant('say "收到"');
    const prefix = memory.messages();
    for (let index = 0; index < 3; index++) { memory.appendUser(`指令${index}`); memory.appendAssistant('noop'); }
    expect(memory.stats().evictedTurns).toBe(0);
    expect(memory.messages().slice(0, prefix.length)).toEqual(prefix);
  });

  it('compacts whole old pairs toward 65 percent and preserves initial/pinned content', () => {
    const memory = new VisionMemory(options);
    memory.appendUser('初始偏好：只读审查', [frame], true);
    memory.appendAssistant('say "收到偏好"');
    const initial = memory.messages();
    memory.appendUser('永久保留的中途要求', [], true);
    memory.appendAssistant('say "已记录"');
    const oldSnapshots = memory.messages();
    for (let index = 0; index < 24; index++) {
      memory.appendUser(`历史用户${index} ${'中'.repeat(140)}`, [{ ...frame, index: index + 20 }]);
      memory.appendAssistant(`say "历史结果${index} ${'文'.repeat(140)}"`);
    }
    memory.appendUser('最新目标');
    const stats = memory.stats();
    expect(stats.evictedTurns).toBeGreaterThan(0);
    expect(stats.evictedTurns % 2).toBe(0);
    expect(stats.prefixEpoch).toBeGreaterThan(0);
    expect(stats.needsPrefill).toBe(true);
    expect(memory.messages().slice(0, initial.length)).toEqual(initial);
    expect(JSON.stringify(memory.messages())).toContain('永久保留的中途要求');
    expect(JSON.stringify(memory.messages())).toContain('历史摘要');
    expect(memory.messages().at(-1)?.role).toBe('user');
    expect(stats.estimatedTokens).toBeLessThanOrEqual(Math.ceil(stats.inputBudget * 0.65));
    expect(JSON.stringify(oldSnapshots)).toContain('永久保留的中途要求');
    memory.markPrefilled(5);
    expect(memory.stats()).toMatchObject({ needsPrefill: false, prefillCount: 1 });
  });

  it('an oversized pinned prefix reports budget pressure instead of deleting pinned content', () => {
    const memory = new VisionMemory({ ...options, maxTokens: 1000 });
    memory.appendUser('中'.repeat(1400), [frame], true);
    memory.appendAssistant('say "x"');
    memory.appendUser('最新');
    expect(memory.stats().overBudget).toBe(true);
    expect(JSON.stringify(memory.messages())).toContain('中'.repeat(1400));
    expect(memory.stats().evictedTurns).toBe(0);
  });

  it('recalls actual archived turns and source screenshots, without invoking scripts or claiming disk archives', () => {
    let now = 1_000_000;
    const memory = new VisionMemory({ ...options, now: () => now });
    memory.appendUser('开场', [], true);
    memory.appendAssistant('say "ready"');
    for (let index = 0; index < 18; index++) {
      now += 1000;
      memory.appendUser(`回忆${index} ${'中'.repeat(180)}`, [{ ...frame, seq: index + 20, index: index + 20 }]);
      memory.appendAssistant(`say "回复${index} ${'文'.repeat(180)}"`);
    }
    memory.appendUser('现在');
    const recalled = memory.recall({ fromSeq: 21, toSeq: 23, keyword: '回忆', maxFrames: 3 });
    expect(recalled.turns.length).toBeGreaterThan(0);
    expect(recalled.frames.length).toBeGreaterThan(0);
    expect(recalled.frames.every((item) => (item.seq ?? item.index ?? -1) >= 21 && (item.seq ?? item.index ?? -1) <= 23)).toBe(true);
    expect(recalled.frames[0]?.dataUrl).toBe(frame.dataUrl);
    expect(recalled.text).not.toContain('history.txt');
    expect(memory.recall('last 5m').turns.length).toBeGreaterThan(0);
    expect(memory.recall('turns 1-2').turns).toHaveLength(2);
    expect(() => memory.recall('run_bash rm -rf /')).toThrow();
  });
});
