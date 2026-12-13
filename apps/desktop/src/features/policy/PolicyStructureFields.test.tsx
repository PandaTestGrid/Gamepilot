import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PolicyStructureFields } from '@/features/policy/PolicyStructureFields';
import type { PolicyNode } from '@/lib/policy/types';

function node(type: string, params: Record<string, unknown> = {}): PolicyNode {
  return { id: `p_${type}`, type, label: '', claim: [], params, children: [] };
}

describe('限制类节点参数表单（新类型）', () => {
  it('延迟：秒数写回 params.seconds，最小 0.1', () => {
    const onChange = vi.fn();
    render(<PolicyStructureFields node={node('delay', { seconds: 1 })} onChange={onChange} />);
    const input = screen.getByLabelText('延迟秒数');
    expect(input).toHaveValue(1);
    fireEvent.change(input, { target: { value: '2.5' } });
    expect(onChange).toHaveBeenLastCalledWith({ seconds: 2.5 });
    fireEvent.change(input, { target: { value: '0' } });
    expect(onChange).toHaveBeenLastCalledWith({ seconds: 0.1 });
  });

  it('重复直到：次数整数，0=不限，钳在 0..10000', () => {
    const onChange = vi.fn();
    render(<PolicyStructureFields node={node('until', { max_iterations: 0 })} onChange={onChange} />);
    const input = screen.getByLabelText('循环最多次数');
    expect(input).toHaveValue(0);
    expect(input).toHaveAttribute('title', '0 表示不限');
    fireEvent.change(input, { target: { value: '5' } });
    expect(onChange).toHaveBeenLastCalledWith({ max_iterations: 5 });
    fireEvent.change(input, { target: { value: '-3' } });
    expect(onChange).toHaveBeenLastCalledWith({ max_iterations: 0 });
    fireEvent.change(input, { target: { value: '20000' } });
    expect(onChange).toHaveBeenLastCalledWith({ max_iterations: 10000 });
  });

  it('原有超时/冷却/并行/重试仍走同一套字段', () => {
    render(<PolicyStructureFields node={node('timeout', { seconds: 2 })} onChange={vi.fn()} />);
    expect(screen.getByLabelText('超时秒数')).toHaveValue(2);
    cleanup();

    render(<PolicyStructureFields node={node('cooldown', { seconds: 1 })} onChange={vi.fn()} />);
    expect(screen.getByLabelText('冷却秒数')).toHaveValue(1);
    cleanup();

    render(<PolicyStructureFields node={node('parallel', { mode: 'any' })} onChange={vi.fn()} />);
    expect(screen.getByTestId('policy-structure-mode')).toHaveValue('any');
    cleanup();

    render(<PolicyStructureFields node={node('retry', { retries: 2, cooldown: 0.5 })} onChange={vi.fn()} />);
    expect(screen.getByTestId('policy-structure-retries')).toHaveValue(2);
    expect(screen.getByTestId('policy-structure-cooldown')).toHaveValue(0.5);
  });
});
