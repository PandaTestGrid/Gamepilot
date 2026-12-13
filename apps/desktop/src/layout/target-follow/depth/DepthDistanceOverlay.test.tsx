import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DepthDistanceOverlay } from './DepthDistanceOverlay';

it('shows distance grid immediately without click handling', () => {
  const values = new Float32Array([0, .25, .5, 1]);
  render(<DepthDistanceOverlay depth={{ width: 2, height: 2, imageWidth: 2, imageHeight: 2, depth: btoa(String.fromCharCode(...new Uint8Array(values.buffer))), model: 'small' }} />);
  const grid = screen.getByRole('img', { name: '相对距离网格，0近100远' });
  expect(grid).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');
  expect(grid).toHaveClass('pointer-events-none');
  expect(screen.getByTestId('depth-grid-values').querySelectorAll('text')).toHaveLength(36);
  expect(new Set(Array.from(screen.getByTestId('depth-grid-values').querySelectorAll('text'), text => text.textContent))).toEqual(new Set(['100', '75', '50', '0']));
  expect(screen.queryByLabelText('点击查看相对距离')).not.toBeInTheDocument();
});

it('keeps non-square frames on a square lattice without edge rulers', () => {
  const values = new Float32Array(20 * 11).fill(.5);
  render(<DepthDistanceOverlay depth={{ width: 20, height: 11, imageWidth: 20, imageHeight: 11, depth: btoa(String.fromCharCode(...new Uint8Array(values.buffer))), model: 'small' }} />);
  const grid = screen.getByRole('img');
  const pattern = grid.querySelector('pattern');
  expect(pattern?.getAttribute('width')).toBe(pattern?.getAttribute('height'));
  expect(grid.querySelectorAll('text')).toHaveLength(24);
  expect(grid.querySelectorAll('text')).toHaveLength(screen.getByTestId('depth-grid-values').querySelectorAll('text').length);
  expect(grid.querySelectorAll(':scope > rect')).toHaveLength(1);
  expect(screen.getByTestId('depth-grid-values').querySelectorAll('rect')).toHaveLength(0);
  expect(grid.querySelectorAll('rect')).toHaveLength(1);
});

it('samples compact image automatically and discards late old-frame loading', () => {
  const images: { onload: null | (() => void); onerror: null | (() => void); src: string }[] = [];
  vi.stubGlobal('Image', class { onload = null; onerror = null; src = ''; constructor() { images.push(this); } });
  const draw = vi.fn();
  const pixels = new Uint8ClampedArray(6 * 3 * 4).fill(255);
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw, getImageData: () => ({ data: pixels }) } as unknown as CanvasRenderingContext2D);
  try {
    const view = render(<DepthDistanceOverlay depth={{ width: 200, height: 100, imageWidth: 200, imageHeight: 100, depth: '', image: 'old', model: 'small' }} />);
    const late = images[0]?.onload;
    view.rerender(<DepthDistanceOverlay depth={{ width: 200, height: 100, imageWidth: 200, imageHeight: 100, depth: '', image: 'new', model: 'small' }} />);
    act(() => { late?.(); });
    expect(draw).not.toHaveBeenCalled();
    act(() => { images[1]?.onload?.(); });
    expect(draw).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('depth-grid-values').querySelectorAll('text')).toHaveLength(18);
    expect(screen.getByRole('img').textContent).not.toContain('100100');
    view.unmount();
  } finally { spy.mockRestore(); vi.unstubAllGlobals(); }
});
