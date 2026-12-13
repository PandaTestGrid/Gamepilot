import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

import { PolicyActionFields } from '@/features/policy/PolicyActionFields';

function setup(action: Record<string, unknown>, onChange = vi.fn()) {
  render(
    <PolicyActionFields
      params={{ action }}
      onChange={onChange}
      recognizerLabels={['按钮', '血条']}
      nodeId="p_skill"
    />,
  );
  return onChange;
}

function emitted(onChange: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const params = onChange.mock.calls.at(-1)?.[0] as Record<string, unknown>;
  return params.action as Record<string, unknown>;
}

describe('动作表单', () => {
  it('点击识别器：换目标只改 target', () => {
    const onChange = setup({ type: 'click', target: '按钮' });
    expect(screen.getByTestId('policy-action-position')).toHaveValue('recognizer');
    expect(screen.getByLabelText('识别器')).toHaveValue('按钮');

    fireEvent.change(screen.getByLabelText('识别器'), { target: { value: '血条' } });
    expect(emitted(onChange)).toEqual({ type: 'click', target: '血条' });
  });

  it('坐标点击：改坐标保留 click 类型', () => {
    const onChange = setup({ type: 'click', x: 0.5, y: 0.5 });
    expect(screen.getByTestId('policy-action-position')).toHaveValue('coords');
    fireEvent.change(screen.getByTestId('policy-action-x'), { target: { value: '0.25' } });
    expect(emitted(onChange)).toEqual({ type: 'click', x: 0.25, y: 0.5 });
  });

  it('识别器 → 坐标：清掉 target', () => {
    const onChange = setup({ type: 'click', target: '按钮' });
    fireEvent.change(screen.getByTestId('policy-action-position'), { target: { value: 'coords' } });
    const action = emitted(onChange);
    expect(action.target).toBeUndefined();
    expect(action.x).toBe(0.5);
  });

  it('换动作类型补齐该类型需要的字段', () => {
    const onChange = setup({ type: 'click', target: '按钮' });
    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'delay' } });
    expect(emitted(onChange)).toEqual({ type: 'delay', duration_ms: 500 });

    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'key' } });
    expect(emitted(onChange)).toMatchObject({ type: 'key', name: 'back' });
  });

  it('导航动作选项不沿用旧动作字段或伪造校准', () => {
    const onChange = setup({ type: 'click', target: '按钮', x: 0.5 });
    expect(screen.getByRole('option', { name: '定位角色' })).toHaveValue('nav_locate');
    expect(screen.getByRole('option', { name: '移动到路点' })).toHaveValue('nav_move_to');
    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'nav_move_to' } });
    expect(emitted(onChange)).toEqual({ type: 'nav_move_to', calibrated: false });
    fireEvent.change(screen.getByTestId('policy-action-type'), { target: { value: 'nav_locate' } });
    expect(emitted(onChange)).toEqual({ type: 'nav_locate' });
  });

  it('按键 / 文字 / 滑动 / 延时字段可用', () => {
    const key = setup({ type: 'key', name: 'back' });
    fireEvent.change(screen.getByTestId('policy-action-key'), { target: { value: 'home' } });
    expect(emitted(key)).toMatchObject({ type: 'key', name: 'home' });
    cleanup();

    const text = setup({ type: 'text', text: '你好' });
    fireEvent.change(screen.getByTestId('policy-action-text'), { target: { value: '再见' } });
    expect(emitted(text)).toMatchObject({ type: 'text', text: '再见' });
    cleanup();

    const swipe = setup({ type: 'swipe', x: 0.5, y: 0.8, to: [0.5, 0.2], duration_ms: 300 });
    fireEvent.change(screen.getByTestId('policy-action-to-y'), { target: { value: '0.1' } });
    expect(emitted(swipe)).toMatchObject({ type: 'swipe', to: [0.5, 0.1] });
    cleanup();

    const delay = setup({ type: 'delay', duration_ms: 500 });
    fireEvent.change(screen.getByTestId('policy-action-duration'), { target: { value: '800' } });
    expect(emitted(delay)).toMatchObject({ type: 'delay', duration_ms: 800 });
  });
});
