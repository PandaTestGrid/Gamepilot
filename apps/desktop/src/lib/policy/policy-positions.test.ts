import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearPolicyPositions,
  createPolicyPositionWriter,
  loadPolicyPositions,
  prunePolicyPositions,
  savePolicyPositions,
} from '@/lib/policy/policy-positions';
import type { PolicyNode } from '@/lib/policy/types';

function node(id: string, children: PolicyNode[] = []): PolicyNode {
  return { id, type: 'sequence', label: '', claim: [], params: {}, children };
}

describe('策略画布坐标记忆', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('保存 / 读取按工作流目录隔离', () => {
    savePolicyPositions('C:/wf/a', { p1: { x: 10, y: 20 } });
    savePolicyPositions('C:/wf/b', { p2: { x: 1, y: 2 } });
    expect(loadPolicyPositions('C:/wf/a')).toEqual({ p1: { x: 10, y: 20 } });
    expect(loadPolicyPositions('C:/wf/b')).toEqual({ p2: { x: 1, y: 2 } });
  });

  it('坏数据当没有，不抛异常', () => {
    window.localStorage.setItem('gamepilot.policy-positions:v2:C:/wf/bad', '{oops');
    expect(loadPolicyPositions('C:/wf/bad')).toEqual({});

    window.localStorage.setItem(
      'gamepilot.policy-positions:v2:C:/wf/bad',
      JSON.stringify({ p1: { x: 'no' }, p2: { x: 3, y: 4 } }),
    );
    expect(loadPolicyPositions('C:/wf/bad')).toEqual({ p2: { x: 3, y: 4 } });
  });

  it('旧的左右布局坐标不再生效（v1 缓存自动作废）', () => {
    window.localStorage.setItem(
      'gamepilot.policy-positions:C:/wf/old',
      JSON.stringify({ p1: { x: 900, y: 0 } }),
    );
    expect(loadPolicyPositions('C:/wf/old')).toEqual({});
  });

  it('清除只影响当前工作流', () => {
    savePolicyPositions('C:/wf/a', { p1: { x: 0, y: 0 } });
    savePolicyPositions('C:/wf/b', { p2: { x: 0, y: 0 } });
    clearPolicyPositions('C:/wf/a');
    expect(loadPolicyPositions('C:/wf/a')).toEqual({});
    expect(loadPolicyPositions('C:/wf/b')).toEqual({ p2: { x: 0, y: 0 } });
  });

  it('剪掉已不存在的节点', () => {
    expect(
      prunePolicyPositions({ a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }, [node('a', [node('c')])]),
    ).toEqual({ a: { x: 0, y: 0 } });
  });

  it('拖拽期间的摆位保存是节流写盘，flush 立即落盘', () => {
    vi.useFakeTimers();
    try {
      const writer = createPolicyPositionWriter('C:/wf/throttle', 250);
      writer.schedule({ p1: { x: 1, y: 1 } });
      writer.schedule({ p1: { x: 2, y: 2 } });
      expect(loadPolicyPositions('C:/wf/throttle')).toEqual({});
      vi.advanceTimersByTime(249);
      expect(loadPolicyPositions('C:/wf/throttle')).toEqual({});
      vi.advanceTimersByTime(1);
      expect(loadPolicyPositions('C:/wf/throttle')).toEqual({ p1: { x: 2, y: 2 } });

      writer.schedule({ p1: { x: 3, y: 3 } });
      writer.flush();
      expect(loadPolicyPositions('C:/wf/throttle')).toEqual({ p1: { x: 3, y: 3 } });

      writer.schedule({ p1: { x: 4, y: 4 } });
      writer.cancel();
      vi.advanceTimersByTime(500);
      expect(loadPolicyPositions('C:/wf/throttle')).toEqual({ p1: { x: 3, y: 3 } });
    } finally {
      vi.useRealTimers();
    }
  });
});
