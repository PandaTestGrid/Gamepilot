import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PerceptionCompass } from './PerceptionCompass';

it.each([0, 90, 180, 270])('renders screen-relative clockwise bearing %s with Chinese cardinal labels', angle => {
  render(<PerceptionCompass angle={angle} />);
  const compass = screen.getByRole('img', { name: '朝向指南针' });
  expect(compass).toHaveAttribute('viewBox', '0 0 144 144');
  for (const label of ['北', '东', '南', '西']) expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.getByTestId('compass-needle')).toHaveAttribute('transform', `rotate(${angle} 72 72)`);
  expect(screen.getByText(`${angle.toFixed(1)}°`)).toBeVisible();
});
it.each([null, NaN, Infinity, -Infinity])('omits needle and numerical heading for unavailable angle %s', angle => {
  render(<PerceptionCompass angle={angle} />);
  expect(screen.getByRole('img', { name: '朝向指南针' })).toBeInTheDocument();
  expect(screen.queryByTestId('compass-needle')).not.toBeInTheDocument();
  expect(screen.queryByText(/°/)).not.toBeInTheDocument();
});
it('normalizes wraparound without an animation', () => {
  const { rerender } = render(<PerceptionCompass angle={-90} />);
  expect(screen.getByTestId('compass-needle')).toHaveAttribute('transform', 'rotate(270 72 72)');
  rerender(<PerceptionCompass angle={720} />);
  expect(screen.getByTestId('compass-needle')).toHaveAttribute('transform', 'rotate(0 72 72)');
});
