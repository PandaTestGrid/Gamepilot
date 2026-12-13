import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session.store';
import { LiveCaptureRoi } from './LiveCaptureRoi';
const frame = (imageUrl: string) => ({ imageUrl, index: 1, resolution: [1000, 500] as const, node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [], ts: Date.now() / 1000 });
beforeEach(() => useSessionStore.setState({ ready: { original: true, other: true }, frames: { original: frame('original-1'), other: frame('other') } }));
it('crops the selected ROI and stays bound to the original device as its stream updates', () => {
 const { rerender } = render(<LiveCaptureRoi deviceId="original" roi={[0.1, 0.2, 0.4, 0.5]} />);
 expect(screen.getByRole('img')).toHaveAttribute('src', 'original-1');
 expect(screen.getByRole('img')).toHaveStyle({ width: '250%', left: '-25%', top: '-40%' });
 act(() => useSessionStore.setState({ frames: { original: frame('original-2'), other: frame('other-new') } }));
 expect(screen.getByRole('img')).toHaveAttribute('src', 'original-2');
 rerender(<LiveCaptureRoi deviceId="original" roi={[0.2, 0, 0.5, 0.5]} />);
 expect(screen.getByRole('img')).toHaveStyle({ width: '200%', left: '-40%' });
});
it('does not present disconnected, stale or failed source frames as live', () => {
 vi.useFakeTimers(); const { unmount } = render(<LiveCaptureRoi deviceId="original" roi={[0, 0, 1, 1]} />);
 act(() => { vi.advanceTimersByTime(4000); }); expect(screen.queryByRole('img')).not.toBeInTheDocument();
 act(() => useSessionStore.setState({ frames: { original: frame('new') } }));
 fireEvent.error(screen.getByRole('img')); expect(screen.queryByRole('img')).not.toBeInTheDocument();
 act(() => useSessionStore.setState({ ready: { original: false, other: true } }));
 expect(screen.getByRole('status')).toHaveTextContent('源设备未连接'); unmount(); vi.useRealTimers();
});
