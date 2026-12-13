import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MapCanvas } from './MapCanvas';
import type { WalkabilityCamera } from '../walkability/walkability-editor-canvas';

it('keeps the map DOM and transfers the live native camera through inline editing', () => {
  const onAdd = vi.fn();
  const props = { image: 'source', width: 1000, height: 500, waypoints: [], hiddenIds: new Set<string>(), lockedIds: new Set<string>(), selectedId: null, tool: 'waypoint' as const, onAdd, onSelect: vi.fn(), onMove: vi.fn(), onCursorChange: vi.fn(), onZoomChange: vi.fn() };
  const view = render(<MapCanvas {...props} />);
  const canvas = screen.getByTestId('navigation-map');
  const image = screen.getByRole('img', { name: '导航地图' });
  let camera: WalkabilityCamera | undefined;
  view.rerender(<MapCanvas {...props} overlay={(current, update) => {
    camera = current;
    return <button onClick={() => update({ scale: 0.75, centerX: 200, centerY: 150 })}>编辑画布</button>;
  }} />);
  expect(screen.getByTestId('navigation-map')).toBe(canvas);
  expect(screen.getByRole('img', { name: '导航地图' })).toBe(image);
  const editor = screen.getByRole('button', { name: '编辑画布' });
  fireEvent.pointerDown(editor, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
  fireEvent.pointerUp(editor, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
  expect(onAdd).not.toHaveBeenCalled();
  fireEvent.click(editor);
  expect(camera).toEqual({ scale: 0.75, centerX: 200, centerY: 150 });
  const transform = image.parentElement?.getAttribute('style');
  view.rerender(<MapCanvas {...props} />);
  expect(screen.getByRole('img', { name: '导航地图' })).toBe(image);
  expect(image.parentElement?.getAttribute('style')).toBe(transform);
});
