import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WalkabilityMultiView } from './WalkabilityMultiView';
import type { WalkabilityView } from './walkability-editor-canvas';

const props = { width: 1000, height: 500, originalImage: 'source', mask: 'mask', binaryMask: 'binary', tool: 'rect' as const, state: 2 as const, brushSize: 24, disabled: false, onOperation: vi.fn() };
function prepare(view: WalkabilityView) {
  const pane = screen.getByRole('region', { name: { original: '原图', mask: '通行蒙版', overlay: '叠加' }[view] });
  const viewport = within(pane).getByTestId('walkability-viewport');
  viewport.setPointerCapture = vi.fn(); viewport.hasPointerCapture = vi.fn(() => false);
  vi.spyOn(within(pane).getByRole('img'), 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, x: 0, y: 0, toJSON: () => ({}) });
  return { pane, viewport };
}
it('renders two or three views with binary mask and restores maximized pane', () => {
  const { rerender } = render(<WalkabilityMultiView {...props} views={['original', 'mask']} />);
  expect(screen.getAllByRole('region')).toHaveLength(2);
  expect(screen.getAllByRole('separator')).toHaveLength(1);
  expect(prepare('mask').pane.querySelector('image')).toHaveAttribute('href', 'binary');
  rerender(<WalkabilityMultiView {...props} views={['original', 'mask', 'overlay']} />);
  expect(screen.getAllByRole('region')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: '最大化叠加' }));
  expect(screen.getAllByRole('region')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '还原视图' }));
  expect(screen.getAllByRole('region')).toHaveLength(3);
});
it('keeps original paint read-only and pan and zoom independent from editable panes', () => {
  const operation = vi.fn();
  render(<WalkabilityMultiView {...props} onOperation={operation} views={['original', 'mask']} />);
  const { viewport } = prepare('original');
  fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 160, clientY: 135 });
  fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 160, clientY: 135 });
  expect(operation).not.toHaveBeenCalled();
  const images = screen.getAllByRole('img');
  expect(images[0]!.style.transform).not.toBe(images[1]!.style.transform);
  expect(images[0]!.style.transform).toContain('translate(60px, 35');
  fireEvent.click(screen.getByRole('button', { name: '放大原图' }));
  expect(images[0]!.style.transform).not.toBe(images[1]!.style.transform);
  const editable = prepare('mask').viewport;
  fireEvent.pointerDown(editable, { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
  fireEvent.pointerUp(editable, { pointerId: 2, clientX: 150, clientY: 150 });
  expect(operation).toHaveBeenCalledOnce();
});
it('uses the footer to zoom and fit only the active pane', () => {
  const changed = vi.fn();
  render(<WalkabilityMultiView {...props} views={['mask', 'original', 'overlay']} camera={{ scale: 0.5, centerX: 300, centerY: 200 }} onCameraChange={changed} fixedFit={0.4} />);
  fireEvent.click(screen.getByRole('button', { name: '放大' }));
  expect(changed).toHaveBeenLastCalledWith({ scale: 0.625, centerX: 300, centerY: 200 });
  fireEvent.click(screen.getByRole('button', { name: '缩小' }));
  expect(changed).toHaveBeenLastCalledWith({ scale: 0.4, centerX: 300, centerY: 200 });
  fireEvent.click(screen.getByRole('button', { name: '适合窗口' }));
  expect(changed).toHaveBeenLastCalledWith({ scale: 0.4, centerX: 500, centerY: 250 });
  for (const view of ['original','mask'] as const) {
    const image=within(prepare(view).pane).getByRole('img');
    const zoom = Number(/scale\(([^)]+)\)/.exec(image.style.transform)?.[1]);
    expect(parseFloat(image.style.width) * zoom / props.width).toBeCloseTo(0.5);
    expect(image.style.transform).toContain('translate(100px, 25px)');
  }
});

it('allows picking and selecting regions in original and falls back to the mask', () => {
  const pick = vi.fn(), region = vi.fn(), operation = vi.fn();
  const { rerender } = render(<WalkabilityMultiView {...props} binaryMask={null} views={['original', 'mask']} onPick={pick} onOperation={operation} />);
  expect(prepare('mask').pane.querySelector('image')).toHaveAttribute('href', 'mask');
  fireEvent.pointerDown(prepare('original').viewport, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  expect(pick).toHaveBeenCalledWith({ x: 100, y: 100 });
  rerender(<WalkabilityMultiView {...props} views={['original', 'mask']} selectingRegion onRegion={region} onOperation={operation} />);
  const { viewport } = prepare('original');
  fireEvent.pointerDown(viewport, { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
  expect(screen.getByRole('button', { name: '最大化原图' })).toBeDisabled();
  fireEvent.pointerUp(viewport, { pointerId: 2, clientX: 200, clientY: 150 });
  expect(region).toHaveBeenCalledWith({ x: 100, y: 100, width: 101, height: 51 });
  expect(operation).not.toHaveBeenCalled();
});
it('keeps exact native center and scale with unequal measured pane widths', () => {
  const callbacks: { callback: ResizeObserverCallback; target?: Element }[] = [];
  class Observer {
    entry: typeof callbacks[number];
    constructor(callback: ResizeObserverCallback) { this.entry = { callback }; callbacks.push(this.entry); }
    observe(target: Element) { this.entry.target = target; }
    disconnect() {}
    unobserve() {}
  }
  const originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = Observer;
  try {
    render(<WalkabilityMultiView {...props} views={['original', 'mask']} camera={{ scale: 0.5, centerX: 300, centerY: 200 }} />);
    act(() => {
      callbacks.forEach((entry, index) => entry.callback([{ target: entry.target, contentRect: { width: index ? 650 : 350, height: 400 } } as ResizeObserverEntry], {} as ResizeObserver));
    });
    const images = screen.getAllByRole('img');
    for(const item of images){const zoom=Number(/scale\(([^)]+)\)/.exec(item.style.transform)?.[1]);expect(parseFloat(item.style.width)*zoom/props.width).toBeCloseTo(0.5);}
    const image = images[0]!;
    const zoom = Number(/scale\(([^)]+)\)/.exec(image.style.transform)?.[1]);
    expect(parseFloat(image.style.width) * zoom / props.width).toBeCloseTo(0.5);
    expect(image.style.transform).toContain('translate(100px, 25px)');
  } finally { globalThis.ResizeObserver = originalObserver; }
});
it('resizes rows and columns with captured pointer and keyboard, clamped to 20–80%', () => {
  render(<WalkabilityMultiView {...props} views={['original', 'mask', 'overlay']} />);
  const images = screen.getAllByRole('img');
  const before = images.map(image => `${image.style.width}:${image.style.transform}`);
  for (const orientation of ['horizontal', 'vertical']) {
    const separator = screen.getAllByRole('separator').find(item => item.getAttribute('aria-orientation') === orientation)!;
    const capture = vi.fn();
    separator.setPointerCapture = capture; separator.hasPointerCapture = vi.fn(() => false);
    fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 10000, clientY: 10000 });
    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(capture).toHaveBeenCalledWith(1);
    expect(separator).toHaveAttribute('aria-valuenow', '80');
    fireEvent.keyDown(separator, { key: orientation === 'horizontal' ? 'ArrowUp' : 'ArrowLeft' });
    expect(separator).toHaveAttribute('aria-valuenow', '75');
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(separator).toHaveAttribute('aria-valuenow', '20');
    fireEvent.keyDown(separator, { key: orientation === 'horizontal' ? 'ArrowUp' : 'ArrowLeft' });
    expect(separator).toHaveAttribute('aria-valuenow', '20');
    expect(separator).toHaveClass(orientation === 'horizontal' ? 'h-px' : 'w-px');
    expect(separator.firstElementChild).toHaveClass(orientation === 'horizontal' ? 'h-[5px]' : 'w-[5px]');
  }
  expect(images.map(image => `${image.style.width}:${image.style.transform}`)).toEqual(before);
});

it('defaults overlay to the full-width 55% main pane independent of incoming order and swaps without duplication', () => {
  const { rerender } = render(<WalkabilityMultiView {...props} views={['mask', 'overlay', 'original']} />);
  expect(screen.getAllByRole('region').map(pane => pane.dataset.view)).toEqual(['overlay', 'original', 'mask']);
  expect(screen.getByTestId('walkability-pane-layout')).toHaveClass('flex-col');
  expect(screen.getByRole('region', { name: '叠加' }).parentElement!.style.flexGrow).toBe('55');
  expect(screen.getByTestId('walkability-secondary-panes').style.flexGrow).toBe('45');
  expect(screen.getByRole('region', { name: '叠加' }).querySelector('header')).toBeNull();
  expect(screen.getAllByRole('group', { name: '蒙版画布底栏' })).toHaveLength(1);
  expect(screen.getAllByRole('group', { name: '通行状态图例' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: '放大' })).toHaveLength(1);
  fireEvent.change(screen.getByRole('combobox', { name: '主视图' }), { target: { value: 'mask' } });
  expect(screen.getAllByRole('region').map(pane => pane.dataset.view)).toEqual(['mask', 'original', 'overlay']);
  expect(screen.getAllByRole('img')).toHaveLength(3);
  rerender(<WalkabilityMultiView {...props} views={['original', 'overlay']} />);
  expect(screen.getByTestId('walkability-pane-layout')).not.toHaveClass('flex-col');
  expect(screen.getAllByRole('separator')).toHaveLength(1);
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  rerender(<WalkabilityMultiView {...props} views={['mask']} />);
  expect(screen.getAllByRole('region')).toHaveLength(1);
  expect(screen.queryByRole('separator')).not.toBeInTheDocument();
});

it('guards shared controls, selectors, maximize and splitters while drawing', () => {
  render(<WalkabilityMultiView {...props} views={['original', 'mask', 'overlay']} />);
  const { viewport } = prepare('overlay');
  fireEvent.pointerDown(viewport, { button: 0, pointerId: 7, clientX: 100, clientY: 100 });
  expect(screen.getByRole('combobox', { name: '主视图' })).toBeDisabled();
  for (const name of ['放大', '缩小', '适合窗口', '最大化叠加', '最大化原图', '最大化通行蒙版']) expect(screen.getByRole('button', { name })).toBeDisabled();
  for (const separator of screen.getAllByRole('separator')) {
    const before = separator.getAttribute('aria-valuenow');
    const capture = vi.fn();
    separator.setPointerCapture = capture;
    fireEvent.keyDown(separator, { key: 'End' });
    fireEvent.pointerDown(separator, { button: 0, pointerId: 9, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(separator, { pointerId: 9, clientX: 1000, clientY: 1000 });
    expect(separator).toHaveAttribute('aria-valuenow', before);
    expect(capture).not.toHaveBeenCalled();
  }
  fireEvent.pointerCancel(viewport, { pointerId: 7 });
  expect(screen.getByRole('combobox', { name: '主视图' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: '放大' })).not.toBeDisabled();
});
