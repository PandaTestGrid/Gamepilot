import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DouzeroApp } from './DouzeroApp';
import type { Detection, ExtensionSdk, Settings } from './sdk';

const invoke = vi.fn<ExtensionSdk['invoke']>();
const sdk: ExtensionSdk = {
  context: { device: { id: 'host', name: 'Phone' } },
  invoke,
  onContextChanged: () => () => undefined,
};
const regions: Settings['regions'] = { hand: { x: 0.05, y: 0.7, width: 0.9, height: 0.28 } };
const frame = { frameId: 'F1', width: 1920, height: 864, imageBase64: 'pixels' };
const hand = (label: string, x: number): Detection => ({
  label,
  regionId: 'hand',
  confidence: 0.95,
  box: { x, y: 600, width: 77, height: 254 },
  source: 'locator+classifier',
});
let saved: Partial<Settings>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  saved = { regions };
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve({ value: { assistant: saved } });
    if (method === 'vision.capture') return Promise.resolve(frame);
    if (method === 'vision.models')
      return Promise.resolve({
        models: [{ id: 'loc.pt', name: 'loc.pt', classes: ['目标'], role: 'locator' }],
        classifiers: [{ id: 'cls-1', name: 'cls-1', classes: ['3'], inputSize: [32, 96], color: 'rgb' }],
      });
    if (method === 'vision.detectClassify')
      return Promise.resolve({ ...frame, detections: [hand('3', 100), hand('J', 200)], ambiguous: 0, rejected: 0 });
    return Promise.resolve({});
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const storedRecognizer = (): unknown => {
  const writes = invoke.mock.calls.filter(([method]) => method === 'storage.set');
  const last = writes.at(-1)?.[1] as { value: { assistant: Settings } } | undefined;
  return last?.value.assistant.recognizer;
};

it('shows the recognition settings directly: model fields only, no template panel or mode switch', async () => {
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  expect(screen.queryByRole('button', { name: '模板' })).toBeNull();
  expect(screen.getByRole('combobox', { name: '定位器' })).toBeInTheDocument();
  expect(screen.queryByRole('radiogroup', { name: '识别方式' })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: '回退模板' })).toBeNull();
  expect(screen.queryByRole('region', { name: '牌点模板' })).toBeNull();
});

it('choosing models persists, lists them and recognises through the classifier', async () => {
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  await waitFor(() => expect(screen.getByRole('option', { name: 'loc.pt' })).toBeInTheDocument());
  fireEvent.change(screen.getByRole('combobox', { name: '定位器' }), { target: { value: 'loc.pt' } });
  fireEvent.change(screen.getByRole('combobox', { name: '分类器' }), { target: { value: 'cls-1' } });
  await waitFor(() =>
    expect(storedRecognizer()).toMatchObject({
      locatorModel: 'loc.pt',
      classifierModel: 'cls-1',
      minConfidence: 0.6,
      minMargin: 0.1,
      imgsz: 960,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
  await waitFor(() => expect(invoke.mock.calls.some(([method]) => method === 'vision.detectClassify')).toBe(true));
  expect(invoke.mock.calls.some(([method]) => method === 'vision.matchTemplates')).toBe(false);
  // 读成功了，只是还凑不出完整的手牌和底牌，不是识别错误
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('还没识别到完整的手牌和底牌'));
});

it('shows a missing model through the toast without calling the engine', async () => {
  saved = { ...saved, recognizer: { minConfidence: 0.6, minMargin: 0.1, imgsz: 960 } };
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('请先选择定位器模型');
  expect(invoke.mock.calls.some(([method]) => method === 'vision.detectClassify')).toBe(false);
});

it('shows an engine error through the toast', async () => {
  saved = {
    ...saved,
    recognizer: {
      locatorModel: 'loc.pt',
      classifierModel: 'cls-1',
      minConfidence: 0.6,
      minMargin: 0.1,
      imgsz: 960,
    },
  };
  invoke.mockImplementation((method) => {
    if (method === 'storage.get') return Promise.resolve({ value: { assistant: saved } });
    if (method === 'vision.capture') return Promise.resolve(frame);
    if (method === 'vision.detectClassify')
      return Promise.reject(new Error('分类器不存在或登记信息损坏：cls-1。请先在模型训练里训练分类器'));
    return Promise.resolve({});
  });
  render(<DouzeroApp sdk={sdk} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.get'));
  fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('分类器不存在或登记信息损坏：cls-1');
});
