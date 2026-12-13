import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/recognizers/RecognizerPicker', () => ({
  RecognizerPicker: ({
    value,
    labels,
    onChange,
  }: {
    value: string;
    labels?: readonly string[];
    onChange: (label: string) => void;
  }) => (
    <select aria-label="识别器" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">未选择</option>
      {(labels ?? []).map((label) => (
        <option key={label} value={label}>
          {label}
        </option>
      ))}
      {value && !(labels ?? []).includes(value) ? <option value={value}>{value}</option> : null}
    </select>
  ),
}));

import { PolicyInspector } from '@/features/policy/PolicyInspector';
import type { PolicyParentOption } from '@/lib/policy/policy-model';
import type { PolicyNode, PolicyNodeRuntime } from '@/lib/policy/types';

function node(type: string, params: Record<string, unknown> = {}): PolicyNode {
  return { id: `p_${type}`, type, label: '', claim: [], params, children: [] };
}

const noop = (): void => undefined;

describe('策略节点详情', () => {
  it('未选择节点时详情整块收起（不占右栏）', () => {
    render(<PolicyInspector node={null} status="idle" onChange={noop} onRemove={noop} />);
    expect(screen.queryByTestId('policy-inspector')).toBeNull();
    expect(screen.queryByText('未选择节点')).toBeNull();
  });

  it('识别条件 / 动作按类型渲染结构化表单', () => {
    const view = render(
      <PolicyInspector
        node={node('compare', { items: [{ key: 'detections.金币' }], mode: 'all' })}
        status="idle"
        onChange={noop}
        onRemove={noop}
        recognizerLabels={['金币']}
      />,
    );
    expect(screen.getByTestId('policy-condition-fields')).toBeInTheDocument();
    expect(screen.getByLabelText('识别器')).toHaveValue('金币');
    view.unmount();

    render(
      <PolicyInspector
        node={node('skill', { action: { type: 'click', x: 0.5, y: 0.5 } })}
        status="idle"
        onChange={noop}
        onRemove={noop}
      />,
    );
    expect(screen.getByTestId('policy-action-fields')).toBeInTheDocument();
    expect(screen.queryByTestId('policy-condition-fields')).toBeNull();
  });

  it('未知节点类型不伪造表单（保留类型名）', () => {
    render(<PolicyInspector node={node('if', { expr: 1 })} status="idle" onChange={noop} onRemove={noop} />);
    expect(screen.queryByTestId('policy-condition-fields')).toBeNull();
    expect(screen.queryByTestId('policy-action-fields')).toBeNull();
    expect(screen.getByLabelText('类型')).toHaveValue('if');
  });

  it('名称修改走 onChange patch；换类型重置成该类型默认参数', () => {
    const onChange = vi.fn();
    render(<PolicyInspector node={node('skill')} status="idle" onChange={onChange} onRemove={noop} />);
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '闪避' } });
    expect(onChange).toHaveBeenCalledWith({ label: '闪避' });

    fireEvent.change(screen.getByLabelText('类型'), { target: { value: 'compare' } });
    const patch = onChange.mock.calls.at(-1)?.[0] as { type: string; params: Record<string, unknown> };
    expect(patch.type).toBe('compare');
    expect(patch.params).toHaveProperty('items');
  });

  it('父节点下拉：当前父节点带「当前」标记，选择别的父节点触发 onReparent', () => {
    const options: PolicyParentOption[] = [
      { id: 'root', type: 'sequence', label: '根', depth: 0, current: true },
      { id: 'a', type: 'sequence', label: '分支', depth: 1, current: false },
    ];
    const onReparent = vi.fn();
    render(
      <PolicyInspector
        node={node('skill')}
        status="idle"
        onChange={noop}
        onRemove={noop}
        parentOptions={options}
        onReparent={onReparent}
      />,
    );
    const select = screen.getByTestId('policy-parent-select');
    expect(select).toHaveValue('root');
    // 当前父节点不再 disabled（disabled 的 option 在深色下拉里几乎看不清），改成文字标记
    expect(screen.getByRole('option', { name: /根（当前）/ })).not.toBeDisabled();

    fireEvent.change(select, { target: { value: 'a' } });
    expect(onReparent).toHaveBeenCalledWith('a');
  });

  it('当前节点的校验问题提示（结构 + 参数）', () => {
    render(
      <PolicyInspector
        node={node('guard')}
        status="idle"
        issues={['「条件守卫」至少需要 2 个子节点', '「条件守卫」还没有选识别器']}
        onChange={noop}
        onRemove={noop}
      />,
    );
    const issues = screen.getByTestId('policy-node-issues');
    expect(issues).toHaveTextContent('至少需要 2 个子节点');
    expect(issues).toHaveTextContent('还没有选识别器');
  });

  it('恢复默认参数按钮：仅在传 handler 时渲染并回调', () => {
    const onResetParams = vi.fn();
    const view = render(
      <PolicyInspector node={node('until', { max_iterations: 3 })} status="idle" onChange={noop} onRemove={noop} />,
    );
    expect(screen.queryByTestId('policy-reset-params')).toBeNull();
    view.unmount();

    render(
      <PolicyInspector
        node={node('until', { max_iterations: 3 })}
        status="idle"
        onChange={noop}
        onRemove={noop}
        onResetParams={onResetParams}
      />,
    );
    fireEvent.click(screen.getByTestId('policy-reset-params'));
    expect(onResetParams).toHaveBeenCalledTimes(1);
    // 延迟/重复直到也有参数表单
    expect(screen.getByTestId('policy-structure-fields')).toBeInTheDocument();
  });

  it('运行耗时与失败原因展示', () => {
    const runtime: PolicyNodeRuntime = { status: 'failed', ms: 12, totalMs: 34, error: '找不到目标' };
    render(
      <PolicyInspector node={node('skill')} status="failed" runtime={runtime} onChange={noop} onRemove={noop} />,
    );
    expect(screen.getByTestId('policy-inspector-ms')).toHaveTextContent('12 ms');
    expect(screen.getByTestId('policy-inspector-total-ms')).toHaveTextContent('34 ms');
    expect(screen.getByTestId('policy-inspector-error')).toHaveTextContent('找不到目标');
  });
});

describe('策略节点详情 · 优先级', () => {
  it('优先级输入回传 number patch，默认显示 0', () => {
    const onChange = vi.fn();
    render(<PolicyInspector node={node('skill')} status="idle" onChange={onChange} onRemove={noop} />);
    const input = screen.getByLabelText('优先级');
    expect(input).toHaveValue(0);
    fireEvent.change(input, { target: { value: '9' } });
    expect(onChange).toHaveBeenCalledWith({ priority: 9 });
  });
});

describe('策略节点详情 · 动作类型补齐（对齐流程图动作组）', () => {
  it('双击 / 长按 / 触点写出运行时认识的字段', () => {
    const onChange = vi.fn();
    render(
      <PolicyInspector
        node={node('skill', { action: { type: 'click', x: 0.5, y: 0.5 } })}
        status="idle"
        onChange={onChange}
        onRemove={noop}
      />,
    );
    const lastAction = (): Record<string, unknown> => {
      const patch = onChange.mock.calls.at(-1)?.[0] as
        | { params?: { action?: Record<string, unknown> } }
        | undefined;
      return patch?.params?.action ?? {};
    };

    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'long_press' } });
    expect(lastAction()).toMatchObject({ type: 'long_press', duration_ms: 600 });

    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'double_click' } });
    expect(lastAction()).toMatchObject({ type: 'double_click', x: 0.5, y: 0.5 });

    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'touch' } });
    expect(lastAction()).toMatchObject({ type: 'touch', phase: 'down', x: 0.5, y: 0.5 });
  });
});
