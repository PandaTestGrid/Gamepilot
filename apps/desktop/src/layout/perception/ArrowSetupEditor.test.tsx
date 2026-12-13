import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PerceptionSampleDraft } from '@/lib/rpc/nav-perception';
import { ArrowSetupEditor } from './ArrowSetupEditor';

const bounds = { left: 10, top: 20, width: 350, height: 200, right: 360, bottom: 220, x: 10, y: 20, toJSON: () => ({}) };
const point = (x: number, y: number) => ({ clientX: 10 + x * 350, clientY: 32.5 + y * 175, pointerId: 1, button: 0 });
function setup(patch: Partial<Parameters<typeof ArrowSetupEditor>[0]> = {}) {
  const props = { image: 'raw-frame', width: 400, height: 200, ...patch, onSave: vi.fn<(draft: PerceptionSampleDraft) => void>(), onCancel: vi.fn() };
  const view = render(<ArrowSetupEditor {...props} />);
  const canvas = screen.getByRole('application', { name: '箭头设置画面' });
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(bounds);
  return { ...view, props, canvas };
}
function drag(canvas: HTMLElement, start = [0.2, 0.2], end = [0.8, 0.8]) {
  const adjust = screen.queryByRole('button', { name: '矩形' });
  if (adjust) fireEvent.click(adjust);
  fireEvent.pointerDown(canvas, point(start[0]!, start[1]!));
  fireEvent.pointerMove(canvas, point(end[0]!, end[1]!));
  fireEvent.pointerUp(canvas, point(end[0]!, end[1]!));
}
beforeEach(() => vi.stubGlobal('PointerEvent', MouseEvent));
describe('ArrowSetupEditor', () => {
  it('matches recording preview density with flat tools, raised status and a full-width outlined primary action', () => {
    const { canvas } = setup();
    const toolbar = screen.getByRole('toolbar', { name: '箭头标注工具' });
    expect(toolbar).toHaveClass('px-2', 'py-1', 'shrink-0');
    for (const name of ['矩形', '多边形', '方向']) {
      expect(screen.getByRole('button', { name })).toHaveClass('h-5', 'text-badge', 'border-r', 'last:border-r-0');
      expect(screen.getByRole('button', { name }).parentElement).toHaveClass('inline-flex', 'h-5', 'rounded-sm', 'border', 'border-line', 'overflow-hidden');
    }
    expect(screen.getByRole('status')).toHaveClass('h-6', 'bg-raised', 'border-y');
    expect(canvas).toHaveClass('flex-1', 'min-h-0', 'bg-canvas');
    const confirm = screen.getByRole('button', { name: '确认并测试' });
    expect(confirm).toHaveClass('h-6', 'flex-1', 'border', 'border-brand', 'text-brand');
    expect(confirm.parentElement).toHaveClass('px-2', 'py-1', 'shrink-0');
    expect(screen.getByRole('status').compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(canvas.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toolbar.compareDocumentPosition(confirm.parentElement!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: '调整选框' })).not.toBeInTheDocument();
  });
  it('starts without a shape and cannot submit from an isolated click', () => {
    const { canvas, props } = setup();
    fireEvent.load(canvas.querySelector('image')!);
    expect(screen.queryByTestId('arrow-setup-mask')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
    fireEvent.pointerDown(canvas, point(0.8, 0.5));
    fireEvent.pointerUp(canvas, point(0.8, 0.5));
    fireEvent.click(screen.getByRole('button', { name: '确认并测试' }));
    expect(props.onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
  });
  it('guides a rectangle then a single tip click and emits the actual frame and validated geometry', () => {
    const { canvas, props } = setup();
    fireEvent.load(canvas.querySelector('image')!);
    expect(screen.getByText('拖动框选箭头')).toBeVisible();
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['矩形', '多边形', '方向', '取消', '确认并测试']);
    expect(screen.getByRole('toolbar', { name: '箭头标注工具' })).toBeVisible();
    drag(canvas);
    expect(screen.getByText('点击箭头尖端')).toBeVisible();
    expect(screen.getByTestId('arrow-setup-center')).toBeVisible();
    expect(screen.queryByTestId('arrow-setup-direction')).not.toBeInTheDocument();
    expect(screen.getByTestId('arrow-setup-mask')).toHaveAttribute('points', '80,40 320,40 320,160 80,160');
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    fireEvent.pointerDown(canvas, point(0.75, 0.5));
    expect(screen.getByTestId('arrow-setup-direction')).toHaveAttribute('x2', '300');
    fireEvent.click(screen.getByRole('button', { name: '确认并测试' }));
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ image: 'raw-frame', width: 400, height: 200,
      polygon: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]], tip: [0.75, 0.5] }));
    expect(props.onSave.mock.calls[0]![0].center[0]).toBeCloseTo(0.5);
    expect(props.onSave.mock.calls[0]![0].center[1]).toBeCloseTo(0.5);
    fireEvent.keyDown(canvas, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledOnce();
  });
  it('requires a loaded source, ignores letterboxing and never fabricates a valid mask', () => {
    const { canvas, props } = setup();
    drag(canvas);
    expect(screen.queryByTestId('arrow-setup-direction')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    fireEvent.load(canvas.querySelector('image')!);
    fireEvent.click(screen.getByRole('button', { name: '矩形' }));
    fireEvent.pointerDown(canvas, { ...point(0.5, 0.5), clientY: 21 });
    fireEvent.pointerUp(canvas, point(0.8, 0.8));
    expect(screen.queryByTestId('arrow-setup-mask')).not.toBeInTheDocument();
    drag(canvas, [0.2, 0.2], [0.201, 0.201]);
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it('rejects a too-short direction, accepts a new tip click, and supports keyboard adjustment and Enter', () => {
    const { canvas, props } = setup();
    fireEvent.load(canvas.querySelector('image')!); drag(canvas);
    fireEvent.pointerDown(canvas, point(0.5, 0.5));
    expect(screen.getByRole('alert')).toHaveTextContent('请点击离中心更远的箭头尖端');
    expect(screen.getByTestId('arrow-setup-center')).toBeVisible();
    expect(screen.queryByTestId('arrow-setup-direction')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    fireEvent.pointerDown(canvas, point(0.75, 0.5));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('arrow-setup-center')).toHaveLength(1);
    fireEvent.pointerDown(canvas, point(0.7, 0.4));
    fireEvent.keyDown(canvas, { key: 'ArrowRight' });
    fireEvent.keyDown(canvas, { key: 'Enter' });
    const draft = props.onSave.mock.calls[0]![0];
    expect(draft.tip[0]).toBeCloseTo(0.7 + 1 / 399);
    expect(draft.tip[1]).toBeCloseTo(0.4);
  });
  it('redraws or backs out without retaining obsolete direction', () => {
    const { canvas, props } = setup();
    fireEvent.load(canvas.querySelector('image')!); drag(canvas);
    fireEvent.pointerDown(canvas, point(0.75, 0.5));
    fireEvent.click(screen.getByRole('button', { name: '矩形' }));
    expect(screen.queryByTestId('arrow-setup-mask')).not.toBeInTheDocument();
    expect(screen.queryByTestId('arrow-setup-direction')).not.toBeInTheDocument();
    drag(canvas);
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(screen.getByText('拖动框选箭头')).toBeVisible();
    expect(props.onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledOnce();
  });
  it('clears canceled drag gestures and resets when the captured frame changes', () => {
    const { canvas, props, rerender } = setup();
    fireEvent.load(canvas.querySelector('image')!);
    fireEvent.click(screen.getByRole('button', { name: '矩形' }));
    fireEvent.pointerDown(canvas, point(0.2, 0.2));
    fireEvent.pointerMove(canvas, point(0.8, 0.8));
    fireEvent.pointerCancel(canvas, point(0.8, 0.8));
    expect(screen.queryByTestId('arrow-setup-mask')).not.toBeInTheDocument();
    drag(canvas);
    rerender(<ArrowSetupEditor {...props} image="different-frame" />);
    expect(screen.queryByTestId('arrow-setup-mask')).not.toBeInTheDocument();
    expect(screen.queryByTestId('arrow-setup-direction')).not.toBeInTheDocument();
    expect(screen.getByText('正在加载画面')).toBeVisible();
  });
  it.each(['double-click', 'Enter', 'button', 'first-point'])('closes a clicked polygon with %s then chooses a direction without duplicate vertices or accidental submit', finish => {
    const { canvas, props } = setup(); fireEvent.load(canvas.querySelector('image')!);
    fireEvent.click(screen.getByRole('button', { name: '多边形' }));
    const vertices = [[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]] as const;
    for (const [x, y] of vertices) fireEvent.pointerDown(canvas, { ...point(x, y), detail: 1 });
    if (finish === 'double-click') {
      fireEvent.pointerDown(canvas, { ...point(0.5, 0.8), detail: 2 });
      fireEvent.doubleClick(canvas, point(0.5, 0.8));
    } else if (finish === 'first-point') fireEvent.pointerDown(canvas, point(0.205, 0.205));
    else if (finish === 'Enter') fireEvent.keyDown(canvas, { key: 'Enter' });
    else fireEvent.click(screen.getByRole('button', { name: '闭合' }));
    expect(screen.getByRole('button', { name: '方向' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByTestId('arrow-setup-center')).toHaveLength(1);
    expect(screen.queryByTestId('arrow-setup-direction')).not.toBeInTheDocument();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    fireEvent.pointerDown(canvas, point(0.5, 0.2));
    fireEvent.keyDown(canvas, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledOnce();
    const draft = props.onSave.mock.calls[0]![0];
    expect(draft.polygon).toEqual(vertices);
    expect(draft.center[0]).toBeCloseTo(0.5); expect(draft.center[1]).toBeCloseTo(0.4);
    expect(draft.tip[0]).toBeCloseTo(0.5); expect(draft.tip[1]).toBeCloseTo(0.2);
  });
  it('rejects crossed polygons and lets Escape clear unfinished geometry without canceling setup', () => {
    const { canvas, props } = setup(); fireEvent.load(canvas.querySelector('image')!);
    fireEvent.click(screen.getByRole('button', { name: '多边形' }));
    for (const [x, y] of [[0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]]) fireEvent.pointerDown(canvas, point(x!, y!));
    fireEvent.keyDown(canvas, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent('自交');
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('arrow-setup-mask')).not.toBeInTheDocument();
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it('shows open polygon feedback and undoes pending vertices', () => {
    const { canvas, props } = setup(); fireEvent.load(canvas.querySelector('image')!);
    fireEvent.click(screen.getByRole('button', { name: '多边形' }));
    for (const [x, y] of [[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]]) fireEvent.pointerDown(canvas, point(x!, y!));
    expect(screen.getAllByTestId('arrow-setup-vertex')).toHaveLength(3);
    expect(screen.getByTestId('arrow-setup-outline').tagName.toLowerCase()).toBe('polyline');
    fireEvent.pointerMove(canvas, point(0.3, 0.5));
    expect(screen.getByTestId('arrow-setup-rubberband')).toHaveAttribute('x2', '120');
    fireEvent.keyDown(canvas, { key: 'Backspace' });
    expect(screen.getAllByTestId('arrow-setup-vertex')).toHaveLength(2);
    fireEvent.keyDown(canvas, { key: 'Delete' });
    expect(screen.getAllByTestId('arrow-setup-vertex')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it('shows source errors and retains cancellation rather than enabling submission', () => {
    const { canvas, props, rerender } = setup();
    fireEvent.error(canvas.querySelector('image')!);
    expect(screen.getByRole('alert')).toHaveTextContent('图像加载失败');
    drag(canvas);
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(props.onCancel).toHaveBeenCalledOnce();
    rerender(<ArrowSetupEditor {...props} width={0} />);
    expect(screen.getByRole('alert')).toHaveTextContent('图像尺寸无效');
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
  });
});
