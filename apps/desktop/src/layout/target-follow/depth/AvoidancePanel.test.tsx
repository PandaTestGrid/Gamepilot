import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AvoidancePanel } from './AvoidancePanel';
import { defaultAvoidance } from '@/lib/rpc/avoidance-types';

it('shows only the selected compact configuration menu', () => {
  const view = render(<AvoidancePanel config={defaultAvoidance} onConfig={vi.fn()} />);
  expect(screen.getAllByRole('slider')).toHaveLength(4);
  expect(screen.queryByLabelText('检测上边界')).not.toBeInTheDocument();
  view.rerender(<AvoidancePanel section="roi" config={defaultAvoidance} onConfig={vi.fn()} />);
  expect(screen.getAllByRole('slider')).toHaveLength(2);
  expect(screen.getByRole('slider', { name: '检测上边界' })).toBeInTheDocument();
  view.rerender(<AvoidancePanel section="mask" config={defaultAvoidance} onConfig={vi.fn()} />);
  expect(screen.getAllByRole('slider')).toHaveLength(4);
  expect(screen.getByRole('slider', { name: '屏蔽下边界' })).toBeInTheDocument();
  expect(screen.queryByText(/试运行|急停|恢复默认|实验模式/)).not.toBeInTheDocument();
});

it('supports keyboard adjustment and direct entry with ordered configuration', () => {
  const onConfig = vi.fn();
  render(<AvoidancePanel config={defaultAvoidance} onConfig={onConfig} />);
  fireEvent.keyDown(screen.getByRole('slider', { name: '近障阈值' }), { key: 'ArrowUp' });
  expect(onConfig).toHaveBeenLastCalledWith({ ...defaultAvoidance, nearThreshold: 26 });
  fireEvent.doubleClick(screen.getByRole('slider', { name: '近障阈值' }));
  const input = screen.getByRole('spinbutton', { name: '近障阈值' });
  fireEvent.change(input, { target: { value: '60' } });
  fireEvent.blur(input);
  expect(onConfig).toHaveBeenLastCalledWith({ ...defaultAvoidance, nearThreshold: 60, warningThreshold: 60 });
});
