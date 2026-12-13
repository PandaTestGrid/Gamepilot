import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GhostButton } from '@/layout/shell/PanelShell';
import { DouzeroApp } from './DouzeroApp';
import type { ExtensionSdk } from './sdk';

const invoke = vi.fn<ExtensionSdk['invoke']>();
const sdk: ExtensionSdk = {
  context: { device: { id: 'phone', name: 'Phone' } },
  invoke,
  onContextChanged: () => () => undefined,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  invoke.mockImplementation((method: string) =>
    Promise.resolve(
      method === 'storage.get'
        ? { value: null }
        : method === 'vision.capture'
          ? { frameId: 'captured', width: 100, height: 100, imageBase64: 'abc', detections: [] }
          : {},
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function capture() {
  fireEvent.click(screen.getByRole('button', { name: '校准' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '新建区域' })).not.toBeDisabled());
}

describe('explicit canvas editing interaction', () => {
  it('selects an existing overlapping region explicitly and only clears that selected region', async () => {
    const regions = {
      hand: { x: 0, y: 0, width: 0.5, height: 0.5 },
      bottom: { x: 0, y: 0, width: 0.5, height: 0.5 },
    };
    invoke.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'storage.get' ? { value: { assistant: { regions } } } : {},
      ),
    );
    render(<DouzeroApp sdk={sdk} />);
    fireEvent.click(screen.getByRole('button', { name: '校准' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '清除区域' })).toBeDisabled());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
    fireEvent.change(screen.getByRole('combobox', { name: '框选区域' }), { target: { value: 'bottom' } });
    expect(screen.getByRole('button', { name: '清除区域' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '清除区域' }));
    expect(invoke).toHaveBeenCalledWith('storage.set', {
      value: {
        assistant: {
          regions: { hand: regions.hand },
          seatRegions: { self: 'self', up: 'up', down: 'down' },
        },
      },
    });
    expect(screen.getByRole('button', { name: '清除区域' })).toBeDisabled();
  });
  it('has no manual advice or game-setup entry: the game and the advice come from the screen', async () => {
    render(<DouzeroApp sdk={sdk} />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
    for (const name of ['提示出牌', '设置牌局', '新牌局', '校正牌局']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  });
  it('defaults to selection and does not create regions or start recognition implicitly', async () => {
    render(
      <>
        <GhostButton>Host reference</GhostButton>
        <DouzeroApp sdk={sdk} />
      </>,
    );
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
    expect(screen.getByRole('button', { name: '校准' }).className).toBe(
      screen.getByRole('button', { name: 'Host reference' }).className,
    );
    fireEvent.click(screen.getByRole('button', { name: '校准' }));
    expect(screen.getByRole('button', { name: '选择' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '新建区域' })).toBeDisabled();
    const canvas = screen.getByLabelText('游戏截图及识别区域');
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 80, clientY: 80, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    // 进入校准只抓一张截图，不会识别、不会建区域（设置面板读模型列表是只读的）。
    expect(invoke.mock.calls.map(([method]) => method).filter((method) => method !== 'vision.models')).toEqual([
      'storage.get',
      'vision.capture',
    ]);
  });

  it('shows recognition errors as a floating card over the game screen without shifting the canvas', async () => {
    const view = render(<DouzeroApp sdk={sdk} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '自动识别' }));
    const error = await screen.findByRole('alert');
    expect(error).toHaveClass('douzero-toast');
    expect(screen.getByRole('region', { name: '游戏画面' })).toContainElement(error);
    expect(view.container.querySelector('.douzero-side')).not.toContainElement(error);
    expect(error).toBeVisible();
  });

  it('requires explicit region editing and Escape returns to view without storing a selection', async () => {
    render(<DouzeroApp sdk={sdk} />);
    await capture();
    fireEvent.click(screen.getByRole('button', { name: '新建区域' }));
    expect(screen.getByRole('button', { name: '新建区域' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: '框选区域' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '选择' })).toHaveAttribute('aria-pressed', 'true');
    expect(invoke.mock.calls.some(([method]) => method === 'storage.set')).toBe(false);
  });

  it('exits region editing on Escape and on start-recognition intent, leaving setup guards discoverable', async () => {
    render(<DouzeroApp sdk={sdk} />);
    await capture();
    fireEvent.click(screen.getByRole('button', { name: '新建区域' }));
    expect(screen.getByRole('button', { name: '新建区域' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '选择' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '新建区域' }));
    act(() => {
      fireEvent.click(screen.getByRole('checkbox', { name: '自动识别' }));
    });
    expect(screen.getByRole('button', { name: '选择' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('alert').textContent).toMatch(/定位器|识别区域/);
    expect(screen.getByLabelText('游戏截图及识别区域')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建区域' })).toBeEnabled();
    expect(invoke.mock.calls.filter(([method]) => method === 'vision.capture')).toHaveLength(1);
    expect(
      invoke.mock.calls.some(([method]) => method === 'storage.set' || method === 'vision.detectClassify' || method === 'model.infer'),
    ).toBe(false);
  });
});
