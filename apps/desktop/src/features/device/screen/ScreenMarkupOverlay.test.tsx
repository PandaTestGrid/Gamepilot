import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useScreenMarkupStore } from '@/stores/screenMarkup.store';
import { ScreenMarkupOverlay } from './ScreenMarkupOverlay';
import { ScreenMarkupTools } from './ScreenMarkupTools';

const imageBox = { left: 0, top: 0, width: 200, height: 100 };

beforeEach(() => {
  useScreenMarkupStore.setState({ enabled: false, strokes: {} });
  vi.restoreAllMocks();
});

function mockLayerRect(): HTMLElement {
  const layer = screen.getByTestId('screen-markup-layer');
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 200,
    height: 100,
    right: 200,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  return layer;
}

describe('画面标注', () => {
  it('拖动鼠标后把归一化笔画写入当前设备', () => {
    useScreenMarkupStore.setState({ enabled: true });
    render(<ScreenMarkupOverlay deviceId="dev" imageBox={imageBox} />);
    const layer = mockLayerRect();
    fireEvent.pointerDown(layer, { button: 0, pointerId: 1, clientX: 20, clientY: 10 });
    fireEvent.pointerMove(layer, { pointerId: 1, clientX: 100, clientY: 50 });
    fireEvent.pointerUp(layer, { pointerId: 1, clientX: 100, clientY: 50 });

    const strokes = useScreenMarkupStore.getState().strokes.dev ?? [];
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.id).toMatch(/^markup-/);
    expect(strokes[0]?.points).toEqual([[0.1, 0.1], [0.5, 0.5]]);
  });

  it('关闭标注时不拦截画面指针事件', () => {
    render(<ScreenMarkupOverlay deviceId="dev" imageBox={imageBox} />);
    const layer = screen.getByTestId('screen-markup-layer');
    expect(layer).toHaveAttribute('data-enabled', 'false');
    expect(layer).toHaveClass('pointer-events-none');
  });

  it('Alt+D 切换标注，Esc 清空当前设备并退出', () => {
    render(<ScreenMarkupOverlay deviceId="dev" imageBox={imageBox} />);
    fireEvent.keyDown(window, { key: 'd', code: 'KeyD', altKey: true });
    expect(useScreenMarkupStore.getState().enabled).toBe(true);
    act(() => useScreenMarkupStore.getState().addStroke('dev', { id: 'one', points: [[0, 0], [0.2, 0.2]] }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useScreenMarkupStore.getState().enabled).toBe(false);
    expect(useScreenMarkupStore.getState().strokes.dev).toEqual([]);
  });

  it('工具栏可以开关标注并清除当前设备的笔画', () => {
    render(<ScreenMarkupTools deviceId="dev" />);
    fireEvent.click(screen.getByTestId('screen-markup-toggle'));
    expect(useScreenMarkupStore.getState().enabled).toBe(true);
    act(() => useScreenMarkupStore.getState().addStroke('dev', { id: 'one', points: [[0, 0]] }));
    fireEvent.click(screen.getByTestId('screen-markup-clear'));
    expect(useScreenMarkupStore.getState().strokes.dev).toEqual([]);
  });
});
