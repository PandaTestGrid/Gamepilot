import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DepthRegionEditor } from './DepthRegionEditor';
import { defaultAvoidance, type AvoidanceConfig } from '@/lib/rpc/avoidance-types';

beforeEach(() => {
  // jsdom has no native PointerEvent; preserve coordinates and pointer identity.
  class TestPointerEvent extends MouseEvent {
    pointerId: number;
    isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.isPrimary = init.isPrimary ?? true; }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
});
function setup(mode: 'mask' | 'roi' | null = 'mask', enabled = true) {
  const onConfig = vi.fn<(config: AvoidanceConfig) => void>();
  const onDone = vi.fn();
  const parent = vi.fn();
  const config = { ...defaultAvoidance, maskEnabled: enabled };
  const view = render(<div onPointerDown={parent} onPointerMove={parent} onPointerUp={parent} onKeyDown={parent} onClick={parent} onWheel={parent}>
    <DepthRegionEditor config={config} width={1600} height={800} mode={mode} onConfig={onConfig} onDone={onDone} />
  </div>);
  const svg = screen.getByLabelText('深度区域编辑');
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 400, height: 400 } as DOMRect);
  const capture = vi.fn();
  Object.assign(svg, { setPointerCapture: capture, hasPointerCapture: () => true, releasePointerCapture: vi.fn() });
  return { ...view, svg, onConfig, onDone, parent, capture, config };
}
function drag(target: Element, svg: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(target, { clientX: from[0], clientY: from[1], pointerId: 1, button: 0 });
  fireEvent.pointerMove(svg, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(svg, { clientX: to[0], clientY: to[1], pointerId: 1 });
}
it('draws only inside the image, commits once, enables cleared masking, and isolates device input', () => {
  const { svg, onConfig, parent, capture } = setup('mask', false);
  expect(screen.queryByLabelText('角色屏蔽区')).not.toBeInTheDocument();
  drag(svg, svg, [100, 30], [200, 200]);
  expect(onConfig).not.toHaveBeenCalled();
  fireEvent.pointerDown(svg, { clientX: 50, clientY: 140, pointerId: 1, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 330, clientY: 280, pointerId: 1 });
  expect(onConfig).not.toHaveBeenCalled();
  fireEvent.pointerUp(svg, { clientX: 330, clientY: 280, pointerId: 1 });
  expect(capture).toHaveBeenCalledWith(1);
  expect(onConfig).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ maskEnabled: true, maskLeft: .1, maskRight: .8, maskTop: .1, maskBottom: .8 }));
  fireEvent.click(svg); fireEvent.wheel(svg); fireEvent.keyDown(svg, { key: 'a' });
  expect(parent).not.toHaveBeenCalled();
});
it('moves existing masks and resizes corners without creating a replacement rectangle', () => {
  const { svg, onConfig } = setup();
  drag(screen.getByLabelText('角色屏蔽区'), svg, [210, 240], [410, 300]);
  expect(onConfig).toHaveBeenLastCalledWith(expect.objectContaining({ maskRight: 1, maskBottom: 1 }));
  drag(screen.getByLabelText('屏蔽区左上角'), svg, [162, 190], [90, 160]);
  expect(onConfig).toHaveBeenLastCalledWith(expect.objectContaining({ maskLeft: .2, maskTop: .2, maskRight: .62, maskBottom: 1 }));
});
it('cancels pointer cancellation, lost capture and Escape without publishing drafts', () => {
  const { svg, onConfig, onDone } = setup('mask', false);
  for (const cancel of ['pointerCancel', 'lostPointerCapture', 'escape']) {
    fireEvent.pointerDown(svg, { clientX: 50, clientY: 140, pointerId: 1, button: 0 });
    fireEvent.pointerMove(svg, { clientX: 330, clientY: 280, pointerId: 1 });
    if (cancel === 'escape') fireEvent.keyDown(svg, { key: 'Escape' });
    else fireEvent[ cancel as 'pointerCancel' | 'lostPointerCapture' ](svg, { pointerId: 1 });
    expect(screen.queryByLabelText('角色屏蔽区')).not.toBeInTheDocument();
  }
  expect(onConfig).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
  fireEvent.keyDown(svg, { key: 'Escape' });
  expect(onDone).toHaveBeenCalledOnce();
});
it('drags ROI edges with constraints and offers accessible keyboard sliders', () => {
  const { svg, onConfig, parent } = setup('roi');
  const top = screen.getByRole('slider', { name: '检测上边界' });
  drag(top, svg, [210, 190], [210, 320]);
  expect(onConfig).toHaveBeenLastCalledWith(expect.objectContaining({ roiTop: .79 }));
  fireEvent.keyDown(top, { key: 'ArrowUp' });
  expect(onConfig.mock.lastCall?.[0].roiTop).toBeCloseTo(.34);
  fireEvent.keyDown(screen.getByRole('slider', { name: '检测下边界' }), { key: 'Home' });
  expect(onConfig.mock.lastCall?.[0].roiBottom).toBeCloseTo(.36);
  expect(top).toHaveAttribute('aria-valuenow', '35');
  expect(parent).not.toHaveBeenCalled();
});
it('null mode is non-interactive and unknown dimensions do not render an editor', () => {
  const { svg, rerender, onConfig } = setup(null);
  expect(svg).toHaveClass('pointer-events-none');
  expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  rerender(<DepthRegionEditor config={defaultAvoidance} width={0} height={0} mode="mask" onConfig={onConfig} />);
  expect(screen.queryByLabelText('深度区域编辑')).not.toBeInTheDocument();
});
it('changing modes cancels an active gesture', () => {
  const { svg, rerender, onConfig, config } = setup('mask', false);
  fireEvent.pointerDown(svg, { clientX: 50, clientY: 140, pointerId: 1, button: 0 });
  fireEvent.pointerMove(svg, { clientX: 330, clientY: 280, pointerId: 1 });
  rerender(<DepthRegionEditor config={config} width={1600} height={800} mode="roi" onConfig={onConfig} />);
  fireEvent.pointerUp(svg, { clientX: 330, clientY: 280, pointerId: 1 });
  expect(onConfig).not.toHaveBeenCalled();
});
