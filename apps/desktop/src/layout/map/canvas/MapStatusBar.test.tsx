import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MapStatusBar } from './MapStatusBar';

it('renders only meaningful inline status without a duplicate zoom row', () => {
  const { rerender } = render(<MapStatusBar cursor={null} waypointCount={0} />);
  expect(screen.getByLabelText('地图状态')).toBeEmptyDOMElement();
  rerender(<MapStatusBar cursor={{ x: 12.4, y: 25.8 }} waypointCount={3} />);
  expect(screen.getByText('12, 26')).toBeVisible();
  expect(screen.getByText('3 路点')).toBeVisible();
  expect(screen.getByLabelText('地图状态')).not.toHaveClass('h-8');
});
