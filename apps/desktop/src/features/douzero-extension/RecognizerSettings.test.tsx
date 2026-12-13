import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRecognizer } from './recognizer-settings';
import { RecognizerSettingsSection } from './RecognizerSettings';
import type { ExtensionSdk, RecognizerSettings } from './sdk';
import { parseModels } from './use-recognizer-models';

const invoke = vi.fn<ExtensionSdk['invoke']>();
const sdk: ExtensionSdk = {
  context: { device: { id: 'host', name: 'Phone' } },
  invoke,
  onContextChanged: () => () => undefined,
};
const listing = {
  models: [
    { id: 'loc-a.pt', name: 'loc-a.pt', classes: ['目标'], role: 'locator' },
    { id: 'loc-b.pt', name: 'loc-b.pt', classes: ['目标'], role: 'locator' },
    { id: 'cards.pt', name: 'cards.pt', classes: ['3', '4'], role: 'detector' },
    { id: 'legacy.pt', name: 'legacy.pt', classes: ['3'] },
  ],
  classifiers: [
    { id: 'cls-1', name: 'cls-1', classes: ['3', '4'], inputSize: [32, 96], color: 'rgb' },
    { id: 'cls-2', name: 'cls-2', classes: ['3', '4'], inputSize: [48, 48], color: 'rgb' },
  ],
};
const classifier: RecognizerSettings = defaultRecognizer();
const onChange = vi.fn();
function show(value: RecognizerSettings = defaultRecognizer()) {
  return render(<RecognizerSettingsSection sdk={sdk} value={value} onChange={onChange} />);
}
const options = (select: HTMLElement): string[] =>
  within(select).getAllByRole('option').map((item) => item.textContent ?? '');
beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockImplementation((method) =>
    method === 'vision.models' ? Promise.resolve(listing) : Promise.resolve({}),
  );
});
afterEach(cleanup);

describe('parseModels', () => {
  it('keeps locators by role and every classifier, dropping malformed entries', () => {
    expect(parseModels(listing)).toEqual({ locators: ['loc-a.pt', 'loc-b.pt'], classifiers: ['cls-1', 'cls-2'] });
    expect(parseModels(null)).toEqual({ locators: [], classifiers: [] });
    expect(parseModels({ models: 'x', classifiers: [null, 1, {}, { id: '' }, { id: 'a' }, { id: 'a' }] })).toEqual({
      locators: [],
      classifiers: ['a'],
    });
  });
});

describe('RecognizerSettings', () => {
  it('has no recognition-mode switch and no template fallback: it always shows the model fields', async () => {
    show();
    expect(screen.queryByRole('radiogroup', { name: '识别方式' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: '回退模板' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('combobox', { name: '定位器' })).toBeInTheDocument());
  });

  it('lists locators and classifiers from vision.models once, nothing else', async () => {
    show(classifier);
    await waitFor(() => expect(options(screen.getByRole('combobox', { name: '定位器' }))).toContain('loc-a.pt'));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('vision.models');
    expect(options(screen.getByRole('combobox', { name: '定位器' }))).toEqual(['未选择', 'loc-a.pt', 'loc-b.pt']);
    expect(options(screen.getByRole('combobox', { name: '分类器' }))).toEqual(['未选择', 'cls-1', 'cls-2']);
    expect(options(screen.getByRole('combobox', { name: '图像尺寸' }))).toEqual(['640', '800', '960', '1280']);
  });

  it('selecting a model, size and thresholds reports patches', async () => {
    show({ ...classifier, locatorModel: 'loc-a.pt', classifierModel: 'cls-1' });
    await waitFor(() => expect(options(screen.getByRole('combobox', { name: '分类器' }))).toContain('cls-2'));
    fireEvent.change(screen.getByRole('combobox', { name: '定位器' }), { target: { value: 'loc-b.pt' } });
    expect(onChange).toHaveBeenLastCalledWith({ locatorModel: 'loc-b.pt' });
    fireEvent.change(screen.getByRole('combobox', { name: '分类器' }), { target: { value: 'cls-2' } });
    expect(onChange).toHaveBeenLastCalledWith({ classifierModel: 'cls-2' });
    fireEvent.change(screen.getByRole('combobox', { name: '定位器' }), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ locatorModel: undefined });
    fireEvent.change(screen.getByRole('combobox', { name: '图像尺寸' }), { target: { value: '1280' } });
    expect(onChange).toHaveBeenLastCalledWith({ imgsz: 1280 });
    const confidence = screen.getByRole('slider', { name: '最低置信度' });
    expect(confidence).toHaveAttribute('min', '0.5');
    expect(confidence).toHaveAttribute('max', '1');
    fireEvent.change(confidence, { target: { value: '0.75' } });
    expect(onChange).toHaveBeenLastCalledWith({ minConfidence: 0.75 });
    const margin = screen.getByRole('slider', { name: '最小间隔' });
    expect(margin).toHaveAttribute('min', '0');
    expect(margin).toHaveAttribute('max', '0.5');
    fireEvent.change(margin, { target: { value: '0.3' } });
    expect(onChange).toHaveBeenLastCalledWith({ minMargin: 0.3 });
  });

  it('reflects the saved values', async () => {
    show({
      ...classifier,
      locatorModel: 'loc-b.pt',
      classifierModel: 'cls-2',
      minConfidence: 0.8,
      minMargin: 0.2,
      imgsz: 800,
    });
    await waitFor(() => expect(options(screen.getByRole('combobox', { name: '分类器' }))).toContain('cls-2'));
    expect(screen.getByRole('combobox', { name: '定位器' })).toHaveValue('loc-b.pt');
    expect(screen.getByRole('combobox', { name: '分类器' })).toHaveValue('cls-2');
    expect(screen.getByRole('combobox', { name: '图像尺寸' })).toHaveValue('800');
    expect(screen.getByLabelText('当前最低置信度')).toHaveTextContent('0.80');
    expect(screen.getByLabelText('当前最小间隔')).toHaveTextContent('0.20');
  });

  it('keeps a saved model that is no longer installed visible and marked', async () => {
    show({ ...classifier, locatorModel: 'gone.pt', classifierModel: 'cls-1' });
    await waitFor(() => expect(screen.getByRole('option', { name: 'gone.pt（未找到）' })).toBeInTheDocument());
    expect(screen.getByRole('combobox', { name: '定位器' })).toHaveValue('gone.pt');
  });

  it('refresh reloads the list', async () => {
    show(classifier);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '刷新模型列表' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  });

  it('shows an actionable message when the list cannot be read', async () => {
    invoke.mockRejectedValue(new Error('Extension lacks vision.read permission'));
    show(classifier);
    expect(await screen.findByRole('alert')).toHaveTextContent('扩展缺少 vision.read 权限，请更新扩展');
  });

  it('has no explanatory prose', async () => {
    const { container } = show(classifier);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    const text = container.textContent ?? '';
    for (const banned of ['用于', '请先', '可以', '用来', '。']) expect(text).not.toContain(banned);
    expect(container.querySelectorAll('p')).toHaveLength(0);
  });
});
