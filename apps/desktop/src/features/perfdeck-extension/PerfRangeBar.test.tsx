import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PerfRangeBar } from './PerfRangeBar';

describe('PerfRangeBar', () => {
  it('shows the window and resets with 全程 only while zoomed', () => {
    const onChange = vi.fn();
    const { rerender } = render(<PerfRangeBar domain={[0, 120]} range={null} onChange={onChange} />);
    expect(screen.getByText('0:00 – 2:00')).toBeInTheDocument();
    expect(screen.getByText('范围')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全程' })).not.toBeInTheDocument();
    rerender(<PerfRangeBar domain={[0, 120]} range={[30, 60]} onChange={onChange} />);
    expect(screen.getByText('0:30 – 1:00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全程' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('pans the window by dragging its body', () => {
    const onChange = vi.fn();
    render(<PerfRangeBar domain={[0, 100]} range={[0, 50]} onChange={onChange} />);
    const track = screen.getByRole('slider').parentElement as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 10, right: 200, bottom: 10, x: 0, y: 0, toJSON: () => ({}) });
    const body = screen.getByRole('slider');
    fireEvent.pointerDown(body, { clientX: 20, pointerId: 1 });
    fireEvent.pointerMove(body, { clientX: 60, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ min: 20, max: 70, follow: false });
  });
});
