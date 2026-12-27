import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDeviceStore } from '@/stores/device.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useOcrStore } from '@/stores/ocr.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

import { ScreenPane } from './ScreenPane';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock('@/lib/input/use-realtime-keyboard', () => ({ useRealtimeKeyboard: vi.fn() }));
vi.mock('./single-screen', () => ({
  SingleScreen: () => (
    <div data-testid="screen-viewport">
      <img alt="实时画面" />
    </div>
  ),
}));
vi.mock('./screen-grid', () => ({ ScreenGrid: () => <div data-testid="screen-grid" /> }));
vi.mock('@/features/device/controls/EmulatorDisplayTabs', () => ({
  EmulatorDisplayTabs: ({ addOnly }: { addOnly?: boolean }) =>
    addOnly ? (
      <button type="button">添加屏幕</button>
    ) : (
      <div data-testid="emulator-display-tabs">
        <span>屏幕</span>
        <button>主屏</button>
      </div>
    ),
}));

const DEVICE = 'android:viewport';
const pressKey = vi.fn(() => Promise.resolve());
const scan = vi.fn(() => Promise.resolve([]));

beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({
    activeId: DEVICE,
    gridView: false,
    devices: [
      {
        id: DEVICE,
        name: 'Android',
        uri: 'Android:///?serial=viewport',
        kind: 'android',
        status: 'connected',
        resolution: [1280, 720],
        fps: 12,
      },
    ],
  });
  useSessionStore.setState({ ready: { [DEVICE]: true }, frames: {}, pressKey });
  useUiStore.setState({ controlMode: true, recordMode: 'off', recordActionMode: false, draft: null });
  useKeyboardMapStore.setState({ enabled: false, editing: false });
  useOcrStore.setState({
    refreshStatus: vi.fn(() => Promise.resolve(useOcrStore.getState().status)),
    scanScreenForPick: scan,
    scanningScreen: false,
    recognizing: false,
    status: { ...useOcrStore.getState().status, state: 'ready', progress: 100 },
  });
});

describe('ScreenPane viewport tools', () => {
  it('keeps default title, external tools, tabs and viewport padding unchanged', () => {
    render(<ScreenPane />);
    const host = screen.getByTestId('recording-hud-host');
    expect(screen.getByText('画面')).toBeInTheDocument();
    expect(screen.queryByTestId('screen-viewport-tools')).not.toBeInTheDocument();
    expect(host).not.toContainElement(screen.getByRole('button', { name: '控制' }));
    // 独立的「屏幕」标签行已去掉；「添加屏幕」收进右侧 ⋮ 菜单（默认收起）
    expect(screen.queryByTestId('emulator-display-tabs')).toBeNull();
    expect(screen.queryByRole('button', { name: '添加屏幕' })).toBeNull();
    expect(host.parentElement).toHaveClass('p-2', 'gap-1');
    expect(screen.getAllByTestId('screen-viewport')).toHaveLength(1);
  });

  it('mounts each control and display tabs once inside an edge-to-edge viewport, without a title row', () => {
    render(<ScreenPane viewportTools />);
    const host = screen.getByTestId('recording-hud-host');
    const tools = screen.getByTestId('screen-viewport-tools');
    expect(screen.queryByText('画面')).not.toBeInTheDocument();
    expect(host).toContainElement(tools);
    expect(host.parentElement).not.toHaveClass('p-2', 'gap-1');
    expect(tools).toHaveClass('pointer-events-none', 'absolute', 'top-2');
    expect(screen.getByRole('group', { name: '画面工具' })).not.toHaveClass('bg-panel/75');
    for (const name of ['文字识别', '画面控制', '键位映射', '多开布局', '电源']) {
      expect(screen.getByRole('group', { name })).toHaveClass('pointer-events-auto', 'bg-panel/75', 'rounded-full', 'backdrop-blur-sm');
    }
    expect(screen.getByTestId('screen-viewport-displays')).toContainElement(
      screen.getByTestId('emulator-display-tabs'),
    );
    expect(screen.getAllByRole('button', { name: '控制' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '映射' })).toHaveLength(1);
    expect(screen.getAllByTestId('emulator-display-tabs')).toHaveLength(1);
    expect(screen.getAllByTestId('screen-viewport')).toHaveLength(1);
    expect(screen.getByTestId('screen-viewport')).not.toContainElement(tools);
  });

  it('preserves control, OCR, power, mapping menu and multiview interactions', () => {
    render(<ScreenPane viewportTools />);
    fireEvent.click(screen.getByRole('button', { name: '控制' }));
    expect(useUiStore.getState().controlMode).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'OCR' }));
    expect(scan).toHaveBeenCalledWith(DEVICE);
    fireEvent.click(screen.getByRole('button', { name: '电源' }));
    expect(pressKey).toHaveBeenCalledWith(DEVICE, 'power');
    fireEvent.click(screen.getByRole('button', { name: '映射' }));
    expect(useKeyboardMapStore.getState().enabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '映射设置' }));
    const menu = screen.getByRole('dialog', { name: '映射设置' });
    fireEvent.click(within(menu).getByRole('button', { name: '编辑' }));
    expect(useKeyboardMapStore.getState().editing).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^多开/ }));
    expect(useDeviceStore.getState().gridView).toBe(true);
    expect(useKeyboardMapStore.getState().editing).toBe(false);
    expect(screen.getByTestId('screen-grid')).toBeInTheDocument();
    expect(screen.queryByTestId('screen-viewport')).not.toBeInTheDocument();
  });

  it('isolates toolbar pointer, mouse and wheel events without blocking button or menu clicks', () => {
    const leak = vi.fn();
    render(
      <div
        onPointerDown={leak}
        onPointerMove={leak}
        onPointerUp={leak}
        onMouseDown={leak}
        onMouseMove={leak}
        onMouseUp={leak}
        onWheel={leak}
        onClick={leak}
      >
        <ScreenPane viewportTools />
      </div>,
    );
    const button = screen.getByRole('button', { name: '映射设置' });
    fireEvent.pointerDown(button);
    fireEvent.pointerMove(button);
    fireEvent.pointerUp(button);
    fireEvent.mouseDown(button);
    fireEvent.mouseMove(button);
    fireEvent.mouseUp(button);
    fireEvent.wheel(button, { deltaY: 120 });
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: '映射设置' })).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '映射设置' })).getByRole('button', { name: '编辑' }),
    );
    expect(useKeyboardMapStore.getState().editing).toBe(true);
    expect(leak).not.toHaveBeenCalled();
  });

  it('retains disconnected power safety and existing content-browser navigation', () => {
    render(<ScreenPane viewportTools bottomPane={<div>素材列表</div>} />);
    expect(screen.getAllByTestId('device-controls')).toHaveLength(1);
    expect(screen.getByTestId('content-browser-header')).toContainElement(
      screen.getByTestId('device-controls'),
    );
    act(() => useSessionStore.setState({ ready: {} }));
    expect(screen.getByRole('button', { name: '电源' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '电源' })).toHaveAttribute(
      'title',
      expect.stringContaining('设备未连接'),
    );
  });
});
