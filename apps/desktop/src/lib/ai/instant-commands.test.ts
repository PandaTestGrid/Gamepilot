import { describe, expect, it } from 'vitest';

import { parseInstantCommand } from '@/lib/ai/instant-commands';

describe('本地即时命令', () => {
  it('识别开始/停止/状态短指令', () => {
    expect(parseInstantCommand('开始')).toBe('start');
    expect(parseInstantCommand('运行当前工作流！')).toBe('start');
    expect(parseInstantCommand('stop')).toBe('stop');
    expect(parseInstantCommand('停止运行')).toBe('stop');
    expect(parseInstantCommand('现在在跑什么？')).toBe('status');
    expect(parseInstantCommand('run status')).toBe('status');
  });

  it('普通对话不当成即时命令', () => {
    expect(parseInstantCommand('帮我开始运行签到流程')).toBeNull();
    expect(parseInstantCommand('为什么停止了')).toBeNull();
    expect(parseInstantCommand('状态不对')).toBeNull();
  });
});
