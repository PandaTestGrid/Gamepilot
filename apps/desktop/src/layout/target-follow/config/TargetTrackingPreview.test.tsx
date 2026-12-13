import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TargetTrackingPreview, type TargetTrackingObservation } from './TargetTrackingPreview';

const observation: TargetTrackingObservation = {
  found: true, frameWidth: 1600, frameHeight: 900, frameIndex: 12,
  candidates: [{ bbox: [.1, .2, .3, .4], score: .91 }, { bbox: [.6, .2, .1, .2], score: .72 }],
};
it('renders diagnostics over the existing screen without another live image', () => {
  render(<TargetTrackingPreview overlayOnly image="LIVE" resolution={[1600, 900]} observation={observation} />);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getAllByTestId('target-tracking-candidate')).toHaveLength(2);
  expect(screen.getByRole('region', { name: '目标实时预览' })).toHaveClass('pointer-events-none');
});

const originalObserver = globalThis.ResizeObserver;
const originalPointerEvent = globalThis.PointerEvent;
afterEach(() => { globalThis.ResizeObserver = originalObserver; globalThis.PointerEvent = originalPointerEvent; });

function exclusionEditor() {
  globalThis.PointerEvent = class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
  } as typeof PointerEvent;
  const editor = screen.getByTestId('target-exclusion-editor');
  vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 187.5, right: 500, bottom: 412.5, width: 400, height: 225 } as DOMRect);
  let captured = false;
  Object.assign(editor, { setPointerCapture: vi.fn(() => { captured = true; }), hasPointerCapture: vi.fn(() => captured), releasePointerCapture: vi.fn(() => { captured = false; }) });
  return editor;
}

it('fits image and overlay inside both viewport dimensions and updates after resize', () => {
  let resize = () => {};
  globalThis.ResizeObserver = class { constructor(callback: ResizeObserverCallback) { resize = () => callback([], {} as ResizeObserver); } observe() {} unobserve() {} disconnect() {} };
  render(<TargetTrackingPreview image="data:image/png;base64,LIVE" observation={observation} />);
  const viewport = screen.getByTestId('target-tracking-viewport');
  Object.defineProperties(viewport, { clientWidth: { configurable: true, value: 400 }, clientHeight: { configurable: true, value: 400 } });
  act(() => resize());
  const fit = screen.getByTestId('target-tracking-image-fit');
  expect(fit).toHaveStyle({ width: '400px', height: '225px', aspectRatio: `${1600 / 900}` });
  expect(screen.getAllByTestId('target-tracking-candidate')[0]).toHaveStyle({ left: '10%', top: '20%', width: '30%', height: '40%' });
  expect(screen.getByText('最佳 0.91')).toBeInTheDocument();
  expect(screen.getByText('候选 2 0.72')).toBeInTheDocument();
  expect(screen.getByTestId('target-tracking-overlay')).toHaveClass('pointer-events-none');
  Object.defineProperty(viewport, 'clientHeight', { value: 100 });
  act(() => resize());
  expect(Number.parseFloat(fit.style.width)).toBeCloseTo(100 * 1600 / 900, 3);
  expect(fit).toHaveStyle({ height: '100px' });
});

it('uses loaded image geometry over observation dimensions', () => {
  render(<TargetTrackingPreview image="data:image/png;base64,LIVE" observation={observation} />);
  const image = screen.getByRole('img');
  Object.defineProperties(image, { naturalWidth: { value: 600 }, naturalHeight: { value: 800 } });
  fireEvent.load(image);
  expect(screen.getByTestId('target-tracking-image-fit')).toHaveStyle({ aspectRatio: '0.75' });
  expect(image).toHaveClass('object-contain');
});

it('shows failed candidates as uncertain, never as a found target', () => {
  render(<TargetTrackingPreview image="LIVE" observation={{ ...observation, found: false, reason: 'ambiguous' }} />);
  expect(screen.getByRole('status')).toHaveTextContent('未确认目标');
  expect(screen.queryByText(/最佳/)).not.toBeInTheDocument();
  expect(screen.getByText('候选 1 0.91')).toBeInTheDocument();
  screen.getAllByTestId('target-tracking-candidate').forEach(box => expect(box).toHaveClass('border-dashed', 'border-amber-400'));
});

it('suppresses invalid normalized boxes and invalid scores', () => {
  render(<TargetTrackingPreview image="LIVE" observation={{ ...observation, candidates: [
    { bbox: [-.1, 0, .2, .2], score: .9 }, { bbox: [0, 0, 0, .2], score: .9 },
    { bbox: [.9, 0, .2, .2], score: .9 }, { bbox: [0, NaN, .2, .2], score: .9 },
    { bbox: [0, 0, .2, .2], score: Infinity }, { bbox: [0, 0, .2, .2], score: .8 },
  ] }} />);
  expect(screen.getAllByTestId('target-tracking-candidate')).toHaveLength(1);
});

it('keeps the live image but hides stale observations and their frame index', () => {
  render(<TargetTrackingPreview image="NEW" observation={observation} stale />);
  expect(screen.getByRole('status')).toHaveTextContent('检测已过期');
  expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,NEW');
  expect(screen.queryByTestId('target-tracking-candidate')).not.toBeInTheDocument();
  expect(screen.queryByText('帧 12')).not.toBeInTheDocument();
  expect(screen.queryByText('已找到目标')).not.toBeInTheDocument();
});

it('always draws exclusions on the fitted image, including stale frames, without intercepting pointers', () => {
  render(<TargetTrackingPreview image="LIVE" observation={observation} stale excludeRegions={[[.1, .2, .3, .4]]} />);
  expect(screen.getByTestId('target-tracking-exclusion')).toHaveStyle({ left: '10%', top: '20%', width: '30%', height: '40%' });
  expect(screen.getByTestId('target-tracking-exclusion')).toHaveClass('pointer-events-none', 'border-dashed');
  expect(screen.getByText('屏蔽 1')).toBeInTheDocument();
  expect(screen.queryByTestId('target-exclusion-editor')).not.toBeInTheDocument();
});

it('normalizes fitted image bounds rather than letterboxing, clamps drags and keeps editing for multiple draws', () => {
  const add = vi.fn();
  const passthrough = vi.fn();
  render(<div onPointerDown={passthrough} onPointerUp={passthrough}><TargetTrackingPreview image="LIVE" observation={observation} editingExclusions onAddExclusion={add} /></div>);
  const editor = exclusionEditor();
  expect(editor).toHaveClass('cursor-crosshair', 'touch-none');
  fireEvent.pointerDown(editor, { button: 0, clientX: 200, clientY: 232.5, pointerId: 1 });
  fireEvent.pointerMove(editor, { clientX: 700, clientY: 500, pointerId: 1 });
  expect(screen.getByTestId('target-exclusion-draft')).toHaveStyle({ left: '25%', top: '20%', width: '75%', height: '80%' });
  fireEvent.pointerUp(editor, { clientX: 700, clientY: 500, pointerId: 1 });
  expect(add).toHaveBeenLastCalledWith([.25, .2, .75, .8]);
  expect(editor.hasPointerCapture(1)).toBe(false);
  fireEvent.pointerDown(editor, { button: 0, clientX: 300, clientY: 300, pointerId: 2 });
  fireEvent.pointerUp(editor, { clientX: 0, clientY: 0, pointerId: 2 });
  expect(add).toHaveBeenCalledTimes(2);
  expect(add.mock.calls[1]?.[0]).toEqual([0, 0, .5, .5]);
  expect(passthrough).not.toHaveBeenCalled();
});

it('ignores letterbox starts, nonleft buttons, tiny rectangles and the region limit', () => {
  const add = vi.fn();
  const { rerender } = render(<TargetTrackingPreview image="LIVE" observation={observation} editingExclusions onAddExclusion={add} />);
  const editor = exclusionEditor();
  for (const start of [{ button: 0, clientX: 200, clientY: 120 }, { button: 2, clientX: 200, clientY: 250 }, { button: 0, clientX: 200, clientY: 250 }]) {
    fireEvent.pointerDown(editor, { ...start, pointerId: 1 });
    fireEvent.pointerUp(editor, { clientX: 201, clientY: 251, pointerId: 1 });
  }
  rerender(<TargetTrackingPreview image="LIVE" observation={observation} editingExclusions onAddExclusion={add} excludeRegions={Array.from({ length: 32 }, () => [0, 0, .1, .1] as const)} />);
  fireEvent.pointerDown(editor, { button: 0, clientX: 200, clientY: 250, pointerId: 1 });
  fireEvent.pointerUp(editor, { clientX: 400, clientY: 400, pointerId: 1 });
  expect(add).not.toHaveBeenCalled();
});

it('cleans drafts and capture on pointer cancel, capture loss, Escape and leaving edit mode', () => {
  const add = vi.fn(), cancel = vi.fn(), stop = vi.fn();
  window.addEventListener('keydown', stop);
  const props = { image: 'LIVE', observation, editingExclusions: true, onAddExclusion: add, onCancelExclusion: cancel };
  const { rerender } = render(<TargetTrackingPreview {...props} />);
  const editor = exclusionEditor();
  const begin = () => {
    fireEvent.pointerDown(editor, { button: 0, clientX: 200, clientY: 250, pointerId: 1 });
    fireEvent.pointerMove(editor, { clientX: 400, clientY: 400, pointerId: 1 });
    expect(screen.getByTestId('target-exclusion-draft')).toBeInTheDocument();
  };
  begin(); fireEvent.pointerCancel(editor, { pointerId: 1 });
  expect(screen.queryByTestId('target-exclusion-draft')).not.toBeInTheDocument();
  begin(); fireEvent.lostPointerCapture(editor, { pointerId: 1 });
  expect(screen.queryByTestId('target-exclusion-draft')).not.toBeInTheDocument();
  begin(); rerender(<TargetTrackingPreview {...props} onCancelExclusion={() => { cancel(); }} />);
  expect(screen.getByTestId('target-exclusion-draft')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  expect(screen.queryByTestId('target-exclusion-draft')).not.toBeInTheDocument();
  begin(); rerender(<TargetTrackingPreview {...props} editingExclusions={false} />);
  expect(editor.hasPointerCapture(1)).toBe(false);
  rerender(<TargetTrackingPreview {...props} />);
  expect(screen.queryByTestId('target-exclusion-draft')).not.toBeInTheDocument();
  expect(add).not.toHaveBeenCalled();
  rerender(<TargetTrackingPreview {...props} editingExclusions={false} />);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(stop).toHaveBeenCalledOnce();
  window.removeEventListener('keydown', stop);
});
