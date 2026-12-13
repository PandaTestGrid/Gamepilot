import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { DemoTrailMap } from '@/layout/dialogs/DemoTrailMap';

const vectors = [
  { dx: 1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 },
];

it('回放从起点显示红点，按采样进度逐步画出路线且比例不跳变', () => {
  const { rerender } = render(<DemoTrailMap vectors={vectors} playedSamples={0} />);
  const original = screen.getByTestId('demo-trail-original');
  const originalPoints = original.getAttribute('points');
  expect(original).toHaveAttribute('stroke', 'white');
  expect(originalPoints?.split(' ')).toHaveLength(4);
  const start = screen.getByTestId('demo-trail-position').getAttribute('cx');
  expect(screen.getByTestId('demo-trail-progress')?.getAttribute('points')?.split(' ')).toHaveLength(1);
  rerender(<DemoTrailMap vectors={vectors} playedSamples={1} />);
  const first = screen.getByTestId('demo-trail-position').getAttribute('cx');
  expect(first).not.toBe(start);
  expect(screen.getByTestId('demo-trail-progress')?.getAttribute('points')?.split(' ')).toHaveLength(2);
  rerender(<DemoTrailMap vectors={vectors} playedSamples={2} />);
  expect(screen.getByTestId('demo-trail-position').getAttribute('cx')).toBe(first);
  expect(screen.getByTestId('demo-trail-progress')?.getAttribute('points')?.split(' ')).toHaveLength(3);
  expect(screen.getByTestId('demo-trail-original')).toHaveAttribute('points', originalPoints);
  rerender(<DemoTrailMap vectors={vectors} playedSamples={3} />);
  expect(screen.getByTestId('demo-trail-progress')?.getAttribute('points')?.split(' ')).toHaveLength(4);
});

it('停止方向输入时红点停留原地', () => {
  const pausedVectors = [
    { dx: 1, dy: 0 },
    { dx: 0, dy: 0 },
  ];
  const { rerender } = render(<DemoTrailMap vectors={pausedVectors} playedSamples={1} />);
  const before = screen.getByTestId('demo-trail-position').outerHTML;
  rerender(<DemoTrailMap vectors={pausedVectors} playedSamples={2} />);
  expect(screen.getByTestId('demo-trail-position').outerHTML).toBe(before);
});

it('录制模式仍然显示完整轨迹', () => {
  render(<DemoTrailMap vectors={vectors} />);
  expect(
    screen.getByTestId('demo-trail-map').querySelector('polyline')?.getAttribute('points')?.split(' '),
  ).toHaveLength(4);
});
