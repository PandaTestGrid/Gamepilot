import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapturePreview } from './CapturePreview';
import type { NavScanStatus } from '@/lib/rpc/nav';

afterEach(cleanup);
const status: NavScanStatus = { scanId: 'scan', active: true, frames: 1, placed: 1, width: 200, height: 200, preview: 'first', previewWidth: 200, previewHeight: 200, elapsedMs: 100, error: null, originX: 0, originY: 0, frameRect: { x: 0, y: 0, width: 200, height: 200 } };
describe('progressive capture canvas', () => {
  it('marks the previous position stale when matching is lost', () => {
    render(<CapturePreview image="first" width={200} height={200} scanning status={{ ...status, lastOutcome: 'unaligned' }} onClose={vi.fn()} />);
    expect(screen.getByLabelText('当前拼接区域')).toHaveClass('border-dashed');
    expect(screen.getByRole('status')).toHaveTextContent('等待重新对齐');
  });
  it('shows real backlog but omits a meaningless zero queue count', () => {
    const { rerender } = render(<CapturePreview image="first" width={200} height={200} scanning status={{ ...status, bufferFrames: 7 }} onClose={vi.fn()} />);
    expect(screen.getByText('待拼 7 帧')).toBeInTheDocument();
    rerender(<CapturePreview image="first" width={200} height={200} scanning status={{ ...status, bufferFrames: 0 }} onClose={vi.fn()} />);
    expect(screen.queryByText(/待拼/)).not.toBeInTheDocument();
  });
  it('shows unexplored canvas before the first stitched frame without displaying a source screenshot', () => {
    render(<CapturePreview image={null} width={0} height={0} scanning onClose={vi.fn()} />);
    expect(screen.getByTestId('scan-world-canvas')).toBeInTheDocument();
    expect(screen.getByLabelText('采集预览画面')).toHaveStyle({ scrollbarGutter: 'stable', overflowAnchor: 'none' });
    expect(screen.queryByAltText('采集大图')).not.toBeInTheDocument();
  });
  it('updates accumulated image and current placement while capture remains active', () => {
    const { rerender } = render(<CapturePreview image="first" width={200} height={200} scanning status={status} onClose={vi.fn()} />);
    expect(screen.getByAltText('采集大图')).toHaveAttribute('src', 'first');
    expect(screen.getByLabelText('当前拼接区域')).toHaveClass('border-2');
    expect(screen.getByLabelText('当前拼接区域')).toHaveClass('border-white');
    expect(screen.queryByText('匹配区域')).not.toBeInTheDocument();
    const before = screen.getByLabelText('当前拼接区域').style.left;
    rerender(<CapturePreview image="second" width={240} height={200} scanning status={{ ...status, width: 240, placed: 2, frames: 2, frameRect: { ...status.frameRect!, x: 40 } }} onClose={vi.fn()} />);
    expect(screen.getByAltText('采集大图')).toHaveAttribute('src', 'second');
    expect(screen.getByText('2 已拼接 / 2 帧')).toBeInTheDocument();
    expect(screen.getByLabelText('当前拼接区域').style.left).not.toBe(before);
  });
});
