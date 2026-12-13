import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { TargetAvoidanceControls } from './TargetAvoidanceControls';

it('changes follow avoidance without providing preview controls or a header', () => {
  const change = vi.fn();
  const view = render(<TargetAvoidanceControls enabled={false} locked={false} onEnabledChange={change} />);
  fireEvent.click(screen.getByRole('checkbox', { name: '跟随时使用避障' }));
  expect(change).toHaveBeenCalledExactlyOnceWith(true);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  view.rerender(<TargetAvoidanceControls enabled locked={false} onEnabledChange={change} />);
  expect(screen.getByRole('checkbox')).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(change).toHaveBeenLastCalledWith(false);
});

it('locks the follow setting while preserving its selected value', async () => {
  const change = vi.fn();
  render(<TargetAvoidanceControls enabled locked onEnabledChange={change} />);
  const checkbox = screen.getByRole('checkbox', { name: '跟随时使用避障' });
  expect(checkbox).toBeDisabled();
  expect(checkbox).toBeChecked();
  await userEvent.setup().click(checkbox);
  expect(change).not.toHaveBeenCalled();
});
