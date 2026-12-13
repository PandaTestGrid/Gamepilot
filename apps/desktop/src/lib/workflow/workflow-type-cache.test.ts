/**
 * 工作流类型缓存：切工作区/列表刷新期间不把 Jev / 行为树按流程打开。
 */
import { describe, expect, it } from 'vitest';

import { cachedWorkflowType, rememberWorkflowType } from '@/lib/workflow/workflow-type-cache';

describe('工作流类型缓存', () => {
  it('按目录记住类型（Windows 斜杠/大小写/尾部分隔符视为同一个）', () => {
    rememberWorkflowType('S:\\game\\flows\\消消乐\\', 'jev');
    expect(cachedWorkflowType('s:/game/flows/消消乐')).toBe('jev');
    expect(cachedWorkflowType('S:\\game\\flows\\消消乐\\')).toBe('jev');
  });

  it('没记过的目录返回 undefined（调用方再按流程兜底）', () => {
    expect(cachedWorkflowType('S:/game/flows/never-opened')).toBeUndefined();
  });
});
