/** GameScaling 操作模型纯逻辑：词表映射 / prompt / 解析 / steps→events。 */
import { describe, expect, it } from 'vitest';

import {
  actionKeyToMappingKey,
  buildKeyBindings,
  buildSystemPrompt,
  mappingKeyToActionToken,
  normalizeActionText,
  parseAction,
  stepsToEvents,
} from '@/lib/ai/gamescaling';
import type { KeyBinding } from '@/stores/gameProfile.store';

const button = (key: string, label: string): KeyBinding => ({ key, label, x: 0.9, y: 0.8 });

describe('词表 token ↔ 键盘映射键位', () => {
  it('字母 / 数字词 / F 键 / 命名键双向可逆', () => {
    expect(actionKeyToMappingKey('W')).toBe('w');
    expect(actionKeyToMappingKey('one')).toBe('1');
    expect(actionKeyToMappingKey('One')).toBe('f1');
    expect(actionKeyToMappingKey('Space')).toBe(' ');
    expect(actionKeyToMappingKey('Shift')).toBe('shift');
    expect(actionKeyToMappingKey('Ctrl')).toBe('control');
    expect(actionKeyToMappingKey('Up')).toBe('arrowup');

    expect(mappingKeyToActionToken('w')).toBe('W');
    expect(mappingKeyToActionToken('1')).toBe('one');
    expect(mappingKeyToActionToken('f1')).toBe('One');
    expect(mappingKeyToActionToken(' ')).toBe('Space');
    expect(mappingKeyToActionToken('shift')).toBe('Shift');
  });

  it('鼠标键 / 无法映射到触屏的 token 返回 null', () => {
    expect(actionKeyToMappingKey('LB')).toBeNull();
    expect(actionKeyToMappingKey('Enter')).toBeNull();
    expect(actionKeyToMappingKey('Esc')).toBeNull();
  });
});

describe('buildKeyBindings', () => {
  it('固定移动键 + 动作键 + 鼠标行', () => {
    const text = buildKeyBindings([button('j', 'Normal attack'), button('1', 'Skill 1')]);
    expect(text).toContain('- W -> Move forward');
    expect(text).toContain('- J -> Normal attack');
    expect(text).toContain('- one -> Skill 1');
    expect(text).toContain('- Mouse X Y -> aim / rotate the camera');
  });
});

describe('buildSystemPrompt', () => {
  it('填入游戏名 / 规则 / 键位', () => {
    const prompt = buildSystemPrompt('City Arena', 'Defeat enemies.', '- W -> Move forward');
    expect(prompt).toContain('City Arena');
    expect(prompt).toContain('Defeat enemies.');
    expect(prompt).toContain('- W -> Move forward');
    expect(prompt).toContain('<|action_start|>');
  });
});

describe('parseAction', () => {
  it('解析带结束标签的动作', () => {
    const parsed = parseAction('<|action_start|>-62 19 0 ; A S ; ; ; ; ;<|action_end|>');
    expect(parsed.parsed).toBe(true);
    expect(parsed.mouse).toEqual([-62, 19, 0]);
    expect(parsed.steps).toHaveLength(6);
    expect(parsed.steps[0]).toEqual(['A', 'S']);
  });

  it('结束标签被 stop 剥掉时也能解析', () => {
    const parsed = parseAction('\n\n<|action_start|>1 2 0 ; A ; ; ; ; ;');
    expect(parsed.parsed).toBe(true);
    expect(parsed.mouse).toEqual([1, 2, 0]);
    expect(parsed.steps[0]).toEqual(['A']);
  });

  it('含 <think> 推理时取最后一个 action 块', () => {
    const parsed = parseAction('<think>reasons</think><|action_start|>0 0 0 ; ; ; ; ; ;<|action_end|>');
    expect(parsed.parsed).toBe(true);
    expect(parsed.steps.every((group) => group.length === 0)).toBe(true);
  });

  it('无 action 块返回 parsed=false', () => {
    expect(parseAction('nothing useful').parsed).toBe(false);
  });
});

describe('normalizeActionText', () => {
  it('规范化成历史动作文本', () => {
    expect(normalizeActionText([1, 2, 0], [['A'], [], [], [], [], []])).toBe(
      '<|action_start|>1 2 0 ; A ;  ;  ;  ;  ; <|action_end|>',
    );
  });
});

describe('stepsToEvents', () => {
  const buttons = [button('j', 'Normal attack')];

  it('相邻组同键保持按下，只在下一次松开', () => {
    const events = stepsToEvents([['w'], ['w'], ['j'], ['j'], [], []], buttons);
    expect(events).toEqual([
      { atMs: 0, phase: 'down', key: 'w' },
      { atMs: 66, phase: 'down', key: 'j' },
      { atMs: 66, phase: 'up', key: 'w' },
      { atMs: 132, phase: 'up', key: 'j' },
    ]);
  });

  it('丢弃未映射的 token（LB 等），不影响已映射键', () => {
    const events = stepsToEvents([['LB', 'j'], ['j'], [], [], [], []], buttons);
    expect(events.map((event) => event.key)).toEqual(['j', 'j']);
    expect(events[0]).toEqual({ atMs: 0, phase: 'down', key: 'j' });
  });

  it('数字词还原成档案里的数字键', () => {
    const events = stepsToEvents([['one'], [], [], [], [], []], [button('1', 'Skill')]);
    expect(events[0]).toEqual({ atMs: 0, phase: 'down', key: '1' });
  });

  it('holdMs：最后一组键保持到 6×33 + holdMs 才松开', () => {
    const events = stepsToEvents([['w'], ['w'], ['w'], ['w'], ['w'], ['w']], [], 1000);
    expect(events.at(-1)).toEqual({ atMs: 6 * 33 + 1000, phase: 'up', key: 'w' });
  });

  it('默认不额外保持：动作在 6×33ms 就结束（不一直按住）', () => {
    const events = stepsToEvents([['j'], ['j'], ['j'], ['j'], ['j'], ['j']], buttons);
    expect(events.at(-1)).toEqual({ atMs: 6 * 33, phase: 'up', key: 'j' });
  });
});

describe('模型键翻译（LB/RB → 实际按键）', () => {
  const attack: KeyBinding = { key: 'j', label: '普攻', x: 0.9, y: 0.8, modelKey: 'LB' };

  it('prompt 用模型键声明，而不是自定义按键名', () => {
    const text = buildKeyBindings([attack]);
    expect(text).toContain('- LB -> 普攻');
    expect(text).not.toContain('- J -> 普攻');
  });

  it('模型输出 LB 时翻译成攻击按键并执行', () => {
    const events = stepsToEvents([['LB'], ['LB'], ['LB'], ['LB'], ['LB'], ['LB']], [attack]);
    expect(events[0]).toEqual({ atMs: 0, phase: 'down', key: 'j' });
    expect(events.at(-1)).toEqual({ atMs: 6 * 33, phase: 'up', key: 'j' });
  });
});
