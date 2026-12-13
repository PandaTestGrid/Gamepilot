import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { RouteToolbar } from './RouteToolbar';

it('uses compact inspector controls and preserves route planning guards', () => {
  const plan = vi.fn();
  const props = { canPlan: false, canLocate: false, hideLocate: true, busy: false, routeLength: 0, pose: null, onPlan: plan, onLocate: vi.fn(), onClear: vi.fn() };
  const { rerender } = render(<RouteToolbar {...props} />);
  const button = screen.getByRole('button', { name: '规划路线' });
  expect(button).toHaveClass('h-6', 'bg-raised', 'border-line');
  expect(button).toBeDisabled();
  expect(button.parentElement).toHaveClass('bg-canvas', 'flex-wrap');
  fireEvent.click(button);
  expect(plan).not.toHaveBeenCalled();
  rerender(<RouteToolbar {...props} canPlan routeLength={12} />);
  fireEvent.click(button);
  expect(plan).toHaveBeenCalledOnce();
  expect(screen.getByTestId('nav-route-length')).toHaveTextContent('12 格');
  expect(screen.getByRole('button', { name: '清除路线与定位' })).toHaveClass('h-6');
});
