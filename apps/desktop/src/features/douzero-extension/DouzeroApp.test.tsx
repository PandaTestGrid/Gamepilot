import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DouzeroApp } from './DouzeroApp';
import { GhostButton } from '@/layout/shell/PanelShell';
import type { ExtensionSdk, Device } from './sdk';
import { sanitizeSettings } from './settings';
import { readFileSync } from 'node:fs';
const assistantStyles = readFileSync('src/features/douzero-extension/assistant.css', 'utf8');
it('keeps native host styles scoped and uses host theme tokens without a document reset', () => {
  const selectors = [...assistantStyles.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1]!.trim())
    .filter((selector) => !selector.startsWith('@'));
  for (const selector of selectors)
    for (const part of selector.split(',')) expect(part.trim().startsWith('.douzero-assistant')).toBe(true);
  expect(assistantStyles).not.toMatch(/--gp-|:root|(?:^|[},])\s*(?:html|body)\s*[{,]/);
  expect(assistantStyles).toContain('var(--fg)');
});
let listener: (context: { device: Device | null }) => void;
let sdk: ExtensionSdk;
const invoke = vi.fn(),
  stop = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  sdk = {
    context: { device: { id: 'host', name: 'Phone' } },
    invoke,
    onContextChanged: (callback) => {
      listener = callback;
      return stop;
    },
  };
  invoke.mockImplementation((method: string) =>
    Promise.resolve(
      method === 'vision.models'
        ? { models: [{ id: 'cards', name: 'Cards', classes: ['3', 'bad'] }] }
        : method === 'storage.get'
          ? { value: null }
          : method === 'vision.capture'
            ? { frameId: 'one', width: 1600, height: 900, imageBase64: 'abc' }
            : {},
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('renders actual shared React controls, current host device, and no automatic capture or inference', async () => {
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  expect(screen.queryByRole('combobox', { name: '设备' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '牌面模型' })).toBeNull();
  expect(invoke.mock.calls.some((call) => call[0] === 'vision.detect' || call[0] === 'vision.detectClassify')).toBe(false);
  expect(screen.getByRole('combobox', { name: '定位器' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '模板' })).toBeNull();
  expect(
    invoke.mock.calls.some(
      (call) => call[0] === 'vision.devices' || call[0] === 'vision.capture' || call[0] === 'model.infer',
    ),
  ).toBe(false);
  render(<GhostButton>平台按钮基准</GhostButton>);
  expect(screen.getByRole('button', { name: '校准' }).className).toBe(
    screen.getByRole('button', { name: '平台按钮基准' }).className,
  );
  fireEvent.click(screen.getByRole('button', { name: '校准' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('vision.capture', { deviceId: 'host' }));
});
it('applies the recognition thresholds live from the settings panel, without an Apply action', async () => {
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  expect(screen.queryByRole('slider', { name: '默认匹配阈值' })).toBeNull();
  const slider = screen.getByRole('slider', { name: '最低置信度' });
  expect(slider).toHaveAttribute('min', '0.5');
  expect(slider).toHaveAttribute('max', '1');
  expect(slider).toHaveAttribute('step', '0.01');
  fireEvent.change(slider, { target: { value: '.73' } });
  expect(screen.getByLabelText('当前最低置信度')).toHaveTextContent('0.73');
  expect(screen.queryByRole('button', { name: '应用' })).not.toBeInTheDocument();
  await waitFor(() => expect(invoke.mock.calls.some(([method]) => method === 'storage.set')).toBe(true));
  expect(invoke.mock.calls.some(([method]) => method === 'vision.capture')).toBe(false);
});
it('has no manual game setup, advice, correction or history panel: the game starts from the screen and is operated on the table', async () => {
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  for (const name of ['设置牌局', '新牌局', '开始记牌', '提示出牌', '校正牌局', '校正', '识别', '牌局', '设置']) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  }
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: '牌局记录' })).not.toBeInTheDocument();
  // 直接在左侧牌桌上设地主、交换上家下家
  expect(screen.getByRole('button', { name: '上家设为地主' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '交换上家下家' })).toBeEnabled();
  expect(invoke.mock.calls.some(([method]) => method === 'model.infer' || method === 'vision.capture')).toBe(false);
});
it('follows host context and unsubscribes, disabling sampling with no selected device', async () => {
  const view = render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  act(() => listener({ device: null }));
  expect(screen.getByRole('button', { name: '分析一次' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '校准' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '开始游戏' })).toBeDisabled();
  act(() => listener({ device: { id: 'next', name: 'Tablet' } }));
  fireEvent.click(screen.getByRole('button', { name: '校准' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('vision.capture', { deviceId: 'next' }));
  view.unmount();
  expect(stop).toHaveBeenCalled();
});
it('分析一次 refreshes and recognises the current screen by itself, reports unmapped labels, and does not start a game', async () => {
  invoke.mockImplementation((method: string) =>
    Promise.resolve(
      method === 'vision.models'
        ? { models: [{ id: 'cards', name: 'Cards', classes: ['3', 'bad'] }] }
        : method === 'storage.get'
          ? {
              value: {
                assistant: {
                  recognizer: { locatorModel: 'loc.pt', classifierModel: 'cls-1', minConfidence: 0.6, minMargin: 0.1, imgsz: 960 },
                  regions: {
                    hand: { x: 0, y: 0, width: 0.4, height: 0.4 },
                    bottom: { x: 0.5, y: 0, width: 0.4, height: 0.4 },
                  },
                },
              },
            }
          : method === 'vision.capture'
            ? { frameId: 'one', width: 1600, height: 900, imageBase64: 'abc' }
            : method === 'vision.detectClassify'
              ? {
                  frameId: 'one',
                  width: 1600,
                  height: 900,
                  imageBase64: 'abc',
                  detections: [
                    { label: '3', confidence: 0.99, regionId: 'hand', box: { x: 1, y: 1, width: 2, height: 2 } },
                    { label: 'bad', confidence: 0.91, regionId: 'hand', box: { x: 4, y: 1, width: 2, height: 2 } },
                  ],
                }
              : {},
    ),
  );
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  // 没有截图也能直接分析：不需要先刷新截图、也不需要先点识别
  fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('未映射标签：bad');
  expect(invoke.mock.calls.filter(([method]) => method === 'vision.capture')).toHaveLength(0);
  const request = invoke.mock.calls.find(([method]) => method === 'vision.detectClassify')?.[1] as { frameId?: string };
  expect(request).not.toHaveProperty('frameId');
  expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
  const model = screen.getByRole('region', { name: '模型输出' });
  expect(within(model).getByText('等待牌局')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '重置牌局' })).toBeEnabled();
  // 还没建立牌局时也能先对好上家/下家读哪个框
  expect(screen.getByRole('button', { name: '交换上家下家' })).toBeEnabled();
});
it('sanitizes malformed storage and never adopts unknown or out of bounds regions', () => {
  expect(
    sanitizeSettings({
      regions: { bad: { x: 0, y: 0, width: 1, height: 1 }, hand: { x: -1, y: 0, width: 2, height: 1 } },
      confidence: NaN,
      labelMap: { x: '<script>' },
    }),
  ).toEqual({
    regions: {},
    seatRegions: { self: 'self', up: 'up', down: 'down' },
  });
});
