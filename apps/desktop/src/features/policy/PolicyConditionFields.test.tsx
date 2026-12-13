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

import { PolicyConditionFields } from '@/features/policy/PolicyConditionFields';
import type { PolicyNode } from '@/lib/policy/types';

const node: PolicyNode = { id: 'p_cond', type: 'compare', label: '', claim: [], params: {}, children: [] };

function setup(params: Record<string, unknown>, onChange = vi.fn()) {
  render(
    <PolicyConditionFields
      params={params}
      onChange={onChange}
      recognizerLabels={['金币', '血条']}
      nodeId={node.id}
    />,
  );
  return onChange;
}

describe('识别条件表单', () => {
  it('单图：选择识别器写回 detections.<识别器>', () => {
    const onChange = setup({ items: [{ key: 'detections.金币' }] });
    expect(screen.getByTestId('policy-condition-mode-single')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('识别器')).toHaveValue('金币');

    fireEvent.change(screen.getByLabelText('识别器'), { target: { value: '血条' } });
    expect(onChange).toHaveBeenCalledWith({ items: [{ key: 'detections.血条' }] });
  });

  it('切到「且」：补一个空槽位并写 mode', () => {
    const onChange = setup({ items: [{ key: 'detections.金币' }] });
    fireEvent.click(screen.getByTestId('policy-condition-mode-all'));
    expect(onChange).toHaveBeenCalledWith({
      items: [{ key: 'detections.金币' }, { key: '' }],
      mode: 'all',
    });
  });

  it('加一张图 / 删除一张图', () => {
    const onChange = setup({ items: [{ key: 'detections.金币' }], mode: 'all' });
    fireEvent.click(screen.getByTestId('policy-condition-add'));
    expect(onChange).toHaveBeenCalledWith({
      items: [{ key: 'detections.金币' }, { key: '' }],
      mode: 'all',
    });

    const remove = setup({
      items: [{ key: 'detections.金币' }, { key: 'detections.血条' }],
      mode: 'all',
    });
    fireEvent.click(screen.getByTestId('policy-condition-remove-0'));
    expect(remove).toHaveBeenCalledWith({ items: [{ key: 'detections.血条' }] });
  });

  it('空条件也显示一个可选的槽位，选中后直接写入', () => {
    const onChange = setup({});
    expect(screen.getByTestId('policy-condition-item-0')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('识别器'), { target: { value: '金币' } });
    expect(onChange).toHaveBeenCalledWith({ items: [{ key: 'detections.金币' }] });
  });
});
