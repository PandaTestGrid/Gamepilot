import { beforeEach, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MapGridControls, MapGridOverlay } from './MapGridOverlay';
import { useMapGridStore } from './map-grid.store';
const props = { left: 20, top: 30, width: 1000, height: 800, scale: 1, viewportWidth: 800, viewportHeight: 500 };
beforeEach(() => useMapGridStore.setState({ enabled: false, cellSize: 100 }));
it('is opt-in and controls cell size in native pixels', () => {
  render(<><MapGridControls /><MapGridOverlay {...props} /></>);
  expect(screen.queryByTestId('map-grid-overlay')).toBeNull();
  fireEvent.click(screen.getByLabelText('网格'));
  expect(screen.getByTestId('map-grid-overlay')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('网格大小（原图像素）'), { target: { value: '50' } });
  expect(useMapGridStore.getState().cellSize).toBe(50);
  expect(document.querySelector('pattern')?.getAttribute('width')).toBe('50');
});
it('anchors grid origin and spacing to pan and zoom without blocking input', () => {
  useMapGridStore.setState({ enabled: true });
  const { rerender } = render(<MapGridOverlay {...props} />);
  expect(document.querySelector('pattern')?.getAttribute('x')).toBe('20');
  rerender(<MapGridOverlay {...props} left={-40} scale={2} />);
  expect(document.querySelector('pattern')?.getAttribute('x')).toBe('-40');
  expect(document.querySelector('pattern')?.getAttribute('width')).toBe('200');
  expect(screen.getByTestId('map-grid-overlay').classList.contains('pointer-events-none')).toBe(true);
});
it('bounds dense grid rendering and rejects invalid sizes', () => {
  useMapGridStore.setState({ enabled: true, cellSize: 1 });
  render(<MapGridOverlay {...props} scale={0.001} />);
  expect(document.querySelectorAll('text').length).toBeLessThan(512);
  useMapGridStore.getState().setCellSize(0);
  expect(useMapGridStore.getState().cellSize).toBe(1);
  useMapGridStore.getState().setCellSize(Number.NaN);
  expect(useMapGridStore.getState().cellSize).toBe(1);
});
