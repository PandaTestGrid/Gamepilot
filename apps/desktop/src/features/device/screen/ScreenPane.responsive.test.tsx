import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDeviceStore } from '@/stores/device.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useOcrStore } from '@/stores/ocr.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

import { ScreenPane } from './ScreenPane';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock('@/lib/input/use-realtime-keyboard', () => ({ useRealtimeKeyboard: vi.fn() }));
vi.mock('./single-screen', () => ({ SingleScreen: () => <div data-testid="screen-viewport"><img alt="实时画面" /></div> }));
vi.mock('./screen-grid', () => ({ ScreenGrid: () => <div data-testid="screen-grid" /> }));
vi.mock('@/features/device/controls/EmulatorDisplayTabs', () => ({
  EmulatorDisplayTabs: ({ addOnly }: { addOnly?: boolean }) =>
    addOnly
      ? <button type="button">添加屏幕</button>
      : <div data-testid="emulator-display-tabs"><span>屏幕</span><button>主屏</button></div>,
}));

const DEVICE = 'android:responsive';
const originalObserver = globalThis.ResizeObserver;
let observers: ResizeObserverCallback[] = [];

function measure(width: number): void {
  const size = [{ inlineSize: width, blockSize: 100 }];
  const entry = {
    target: document.body,
    contentRect: { width, height: 100 },
    borderBoxSize: size,
    contentBoxSize: size,
    devicePixelContentBoxSize: size,
  } as unknown as ResizeObserverEntry;
  act(() => {
    for (const callback of observers) callback([entry], {} as ResizeObserver);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { observers.push(callback); }
    observe = vi.fn(); unobserve = vi.fn(); disconnect = vi.fn();
  };
  useDeviceStore.setState({
    activeId: DEVICE,
    gridView: false,
    devices: [{ id: DEVICE, name: 'Android', uri: 'Android:///?serial=responsive', kind: 'android', status: 'connected', resolution: [1080, 1920], fps: 12 }],
  });
  useSessionStore.setState({ ready: { [DEVICE]: true }, frames: {}, pressKey: vi.fn(() => Promise.resolve()) });
  useUiStore.setState({ controlMode: true, recordMode: 'off', recordActionMode: false, draft: null });
  useKeyboardMapStore.setState({ enabled: false, editing: false });
  useOcrStore.setState({
    refreshStatus: vi.fn(() => Promise.resolve(useOcrStore.getState().status)),
    scanScreenForPick: vi.fn(() => Promise.resolve([])),
    scanningScreen: false,
    recognizing: false,
    status: { ...useOcrStore.getState().status, state: 'ready', progress: 100 },
  });
});

afterEach(() => {
  globalThis.ResizeObserver = originalObserver;
});

describe('画面栏窄屏只有一个 ⋮ 菜单', () => {
  it('keeps primary tools on their row at 380px and only moves OCR/power into the existing menu', () => {
    render(<ScreenPane />);
    measure(380);
    const header = screen.getByTestId('screen-header-actions');
    expect(screen.queryByText('画面')).toBeNull();
    expect(within(header).getByRole('button', { name: '控制' })).toBeVisible();
    expect(within(header).queryByRole('button', { name: 'OCR' })).toBeNull();
    const trigger = within(header).getByRole('button', { name: '更多画面工具' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '更多画面工具' });
    expect(within(menu).getByRole('button', { name: 'OCR' })).toBeVisible();
    expect(within(menu).getByRole('button', { name: '电源' })).toBeVisible();
    expect(within(menu).queryByRole('button', { name: '控制' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: '更多画面工具' })).toBeNull();
  });

  it('collapses the primary tools into the same menu only when the row truly cannot fit', () => {
    render(<ScreenPane />);
    measure(300);
    const header = screen.getByTestId('screen-header-actions');
    for (const name of ['控制', '映射', 'OCR', '电源']) expect(within(header).queryByRole('button', { name })).toBeNull();
    fireEvent.click(within(header).getByRole('button', { name: '更多画面工具' }));
    const menu = screen.getByRole('menu', { name: '更多画面工具' });
    for (const name of ['控制', '映射', 'OCR', '电源', '启动应用']) {
      expect(within(menu).getByText(name)).toBeVisible();
    }
  });

  it('keeps the title and primary row, with the more menu at the end, at medium width', () => {
    render(<ScreenPane />);
    measure(500);
    const header = screen.getByTestId('screen-header-actions');
    expect(screen.getByText('画面')).toBeVisible();
    expect(within(header).getByRole('button', { name: '控制' })).toBeVisible();
    expect(within(header).queryByRole('button', { name: 'OCR' })).toBeNull();
    fireEvent.click(within(header).getByRole('button', { name: '更多画面工具' }));
    const menu = screen.getByRole('menu', { name: '更多画面工具' });
    expect(within(menu).getByRole('button', { name: 'OCR' })).toBeVisible();
    expect(within(menu).queryByRole('button', { name: '控制' })).toBeNull();
  });

  it('restores inline OCR and power on a wide panel', () => {
    render(<ScreenPane />);
    measure(800);
    expect(screen.getByText('画面')).toBeVisible();
    expect(screen.getByRole('button', { name: '控制' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'OCR' })).toBeVisible();
    expect(screen.getByRole('button', { name: '电源' })).toBeVisible();
  });
});

it('keeps the viewport toolbar single-row by moving display tabs into the same menu when compact', () => {
  render(<ScreenPane viewportTools />);
  measure(500);
  expect(screen.getByTestId('screen-viewport-displays')).toBeEmptyDOMElement();
  fireEvent.click(screen.getByRole('button', { name: '更多画面工具' }));
  const menu = screen.getByRole('menu', { name: '更多画面工具' });
  expect(within(menu).getByTestId('emulator-display-tabs')).toBeVisible();
});

it('keeps display tabs inline on a wide viewport toolbar', () => {
  render(<ScreenPane viewportTools />);
  measure(800);
  expect(screen.getByTestId('emulator-display-tabs')).toBeVisible();
});
