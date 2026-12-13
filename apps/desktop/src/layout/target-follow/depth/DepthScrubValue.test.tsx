import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DepthScrubValue } from './DepthScrubValue';

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
it('drags values upward and downward with clamping and cancellation', () => {
  const onChange = vi.fn();
  render(<DepthScrubValue label="阈值" value={40} min={0} max={100} step={1} onChange={onChange} />);
  const slider = screen.getByRole('slider', { name: '阈值' });
  fireEvent.pointerDown(slider, { clientY: 100, button: 0 });
  fireEvent.pointerMove(slider, { clientY: 80 });
  expect(onChange).toHaveBeenLastCalledWith(45);
  fireEvent.pointerMove(slider, { clientY: 300 });
  expect(onChange).toHaveBeenLastCalledWith(0);
  fireEvent.pointerCancel(slider);
  expect(onChange).toHaveBeenLastCalledWith(40);
  fireEvent.pointerMove(slider, { clientY: 0 });
  expect(onChange).toHaveBeenCalledTimes(3);
});
it('formats dragged boundaries to two decimals in display and direct entry', () => {
  const onChange = vi.fn();
  render(<DepthScrubValue label="检测下边界" value={.71491228} min={0} max={1} step={.01} onChange={onChange} />);
  expect(screen.getByRole('slider')).toHaveTextContent('0.71');
  expect(screen.getByRole('slider')).not.toHaveTextContent('71491228');
  fireEvent.doubleClick(screen.getByRole('slider'));
  const input = screen.getByRole('spinbutton');
  expect(input).toHaveValue(.71);
  fireEvent.change(input, { target: { value: '.718493' } });
  fireEvent.blur(input);
  expect(onChange).toHaveBeenLastCalledWith(.72);
});
it('supports fine ratio steps and keyboard bounds', () => {
  const onChange = vi.fn();
  render(<DepthScrubValue label="占比" value={.2} min={.05} max={1} step={.01} onChange={onChange} />);
  const slider = screen.getByRole('slider', { name: '占比' });
  fireEvent.keyDown(slider, { key: 'ArrowDown' });
  expect(onChange).toHaveBeenLastCalledWith(.19);
  fireEvent.keyDown(slider, { key: 'End' });
  expect(onChange).toHaveBeenLastCalledWith(1);
});
