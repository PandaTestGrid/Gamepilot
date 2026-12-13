import { describe, expect, it } from 'vitest';

import { policyDropTargetId } from '@/lib/policy/policy-drop-target';

const A = { id: 'a', x: 0, y: 0, width: 184, height: 58 };
const B = { id: 'b', x: 200, y: 0, width: 184, height: 58 };

describe('policyDropTargetId', () => {
  it('中心落在卡片内即命中', () => {
    expect(policyDropTargetId({ x: 90, y: 30 }, [A, B])).toBe('a');
    expect(policyDropTargetId({ x: 300, y: 30 }, [A, B])).toBe('b');
  });

  it('只是边缘相交不算换父：中心不在卡内', () => {
    // x=190 与 a 的右边缘相交，但中心没进 a
    expect(policyDropTargetId({ x: 190, y: 30 }, [A])).toBeNull();
  });

  it('多张卡同时命中时取中心最近的那个', () => {
    const left = { id: 'left', x: 0, y: 0, width: 184, height: 58 };
    const right = { id: 'right', x: 120, y: 0, width: 184, height: 58 };
    // 与 left 中心（92）更近
    expect(policyDropTargetId({ x: 100, y: 29 }, [left, right])).toBe('left');
    // 与 right 中心（212）更近
    expect(policyDropTargetId({ x: 165, y: 29 }, [left, right])).toBe('right');
  });

  it('tolerance 允许卡片边缘外一点命中', () => {
    expect(policyDropTargetId({ x: -5, y: 30 }, [A])).toBeNull();
    expect(policyDropTargetId({ x: -5, y: 30 }, [A], 8)).toBe('a');
  });
});
