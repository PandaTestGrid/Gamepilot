import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { WalkabilityOperation } from '@/lib/rpc/nav-walkability';
import { WalkabilityEditorCanvas } from './walkability-editor-canvas';
import { WalkabilityMultiView } from './WalkabilityMultiView';

const props = { width: 1000, height: 500, originalImage: 'source', mask: 'mask', tool: 'brush' as const, state: 2 as const, brushSize: 24, disabled: false, onOperation: vi.fn() };
const operations: readonly WalkabilityOperation[] = [
  { kind: 'stroke', points: [{ x: 20, y: 30 }, { x: 50, y: 60 }], radius: 12, state: 2, source: 'manual' },
  { kind: 'rect', x: 70, y: 80, width: 20, height: 30, state: 1, source: 'manual' },
];

it('passes optimistic operations through all panes but draws them only over mask and overlay before markers', () => {
  render(<WalkabilityMultiView {...props} views={['original', 'mask', 'overlay']} optimisticOperations={operations} route={[[1, 2], [3, 4]]} />);
  expect(within(screen.getByRole('region', { name: '原图' })).queryByTestId('walkability-optimistic-operations')).toBeNull();
  for (const [label, opacity] of [['通行蒙版', '1'], ['叠加', '0.6']]) {
    const pane = screen.getByRole('region', { name: label });
    const pending = within(pane).getByTestId('walkability-optimistic-operations');
    expect(pending).toHaveAttribute('opacity', opacity);
    expect(pending.querySelector('polyline')).toHaveAttribute('points', '20,30 50,60');
    expect(pending.querySelector('rect')).toHaveAttribute('x', '70');
    expect(pending.previousElementSibling?.tagName.toLowerCase()).toBe('image');
    expect(pending.nextElementSibling).toBe(within(pane).getByTestId('walkability-test-route'));
  }
});

it('removes or replaces optimistic shapes immediately when the authoritative parent list changes', () => {
  const view = render(<WalkabilityEditorCanvas {...props} view="mask" optimisticOperations={operations} />);
  expect(screen.getByTestId('walkability-optimistic-operations').children).toHaveLength(2);
  view.rerender(<WalkabilityEditorCanvas {...props} view="mask" optimisticOperations={[operations[1]!]} />);
  expect(screen.getByTestId('walkability-optimistic-operations').querySelector('polyline')).toBeNull();
  expect(screen.getByTestId('walkability-optimistic-operations').children).toHaveLength(1);
  view.rerender(<WalkabilityEditorCanvas {...props} view="mask" mask="new-raster" optimisticOperations={[]} />);
  expect(screen.queryByTestId('walkability-optimistic-operations')).toBeNull();
  expect(screen.getByRole('img').querySelector('image')).toHaveAttribute('href', 'new-raster');
});

it('does not retain a finished local stroke unless the parent supplies it as optimistic', () => {
  const commit = vi.fn();
  const view = render(<WalkabilityEditorCanvas {...props} view="overlay" onOperation={commit} />);
  const viewport = screen.getByTestId('walkability-viewport');
  viewport.setPointerCapture = vi.fn(); viewport.hasPointerCapture = vi.fn(() => false);
  const image = screen.getByRole('img');
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, x: 0, y: 0, toJSON: () => ({}) });
  fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 20, clientY: 30 });
  fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 50, clientY: 60 });
  expect(image.querySelector('polyline')).not.toBeNull();
  fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 50, clientY: 60 });
  expect(commit).toHaveBeenCalledOnce();
  expect(image.querySelector('polyline')).toBeNull();
  view.rerender(<WalkabilityEditorCanvas {...props} view="overlay" onOperation={commit} optimisticOperations={[commit.mock.calls[0]![0] as WalkabilityOperation]} />);
  expect(screen.getByTestId('walkability-optimistic-operations').querySelector('polyline')).not.toBeNull();
});
