/**
 * 模型选择/管理弹窗：视觉提示卡 + 训练模型列表（设为当前 / 删除 / 训练入口）。
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ModelSelectorDialog } from '@/features/recognizers/training/ModelSelectorDialog';
import { datasetPreview, modelRemove, yoloModels, yoloSetModel } from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  yoloModels: vi.fn(),
  yoloSetModel: vi.fn(),
  modelRemove: vi.fn(),
  datasetPreview: vi.fn(),
  trainStart: vi.fn(),
  trainStatus: vi.fn(),
  trainCancel: vi.fn(),
  onEngineMessage: vi.fn(),
}));

const MODELS = {
  models: ['yoloe-11s-seg.pt', 'my-detect.pt', 'other.pt'],
  model: 'yoloe-11s-seg.pt',
  dir: 'D:/models',
  details: {
    'yoloe-11s-seg.pt': { modelType: 'yoloe' as const },
    'my-detect.pt': {
      modelType: 'detect' as const,
      classes: ['按钮', '血条'],
      metrics: { mAP50: 0.8, mAP50_95: 0.55 },
      createdAt: Date.UTC(2026, 9, 20),
      sizeMb: 12.5,
    },
    'other.pt': { modelType: 'detect' as const, classes: ['rare'], metrics: { mAP50: 0.6 }, sizeMb: 5 },
  },
};

function setup(patch: { currentModel?: string } = {}) {
  const onChanged = vi.fn();
  const onClose = vi.fn();
  const utils = render(
    <ModelSelectorDialog
      open
      onClose={onClose}
      currentModel={patch.currentModel ?? 'yoloe-11s-seg.pt'}
      onChanged={onChanged}
    />,
  );
  return { ...utils, onChanged, onClose };
}

beforeEach(() => {
  vi.mocked(yoloModels).mockReset();
  vi.mocked(yoloModels).mockResolvedValue(MODELS);
  vi.mocked(yoloSetModel).mockReset();
  vi.mocked(yoloSetModel).mockResolvedValue({ ...MODELS, model: 'other.pt', reloading: true, workerReady: false });
  vi.mocked(modelRemove).mockReset();
  vi.mocked(modelRemove).mockResolvedValue({ removed: true });
  vi.mocked(datasetPreview).mockReset();
  vi.mocked(datasetPreview).mockResolvedValue({
    root: 'D:/ws',
    workflows: [],
    classes: [],
    samples: [],
    sources: [],
    totalImages: 0,
    totalBoxes: 0,
    orphanImages: 0,
    warnings: [],
    blockers: [],
    ready: false,
  });
});

describe('模型选择弹窗', () => {
  it('两段式渲染：视觉提示卡 + 训练模型列表（类别数/mAP/大小/当前标记）', async () => {
    setup();
    expect(await screen.findByTestId('model-selector-visual')).toHaveTextContent('视觉提示（默认）');
    expect(screen.getByTestId('model-select-visual')).toBeDisabled(); // 默认视觉提示就是当前

    const row0 = screen.getByTestId('model-row-0');
    expect(row0).toHaveTextContent('my-detect.pt');
    expect(row0).toHaveTextContent('2 个类别');
    expect(row0).toHaveTextContent('mAP50 0.800');
    expect(row0).toHaveTextContent('12.5 MB');
    expect(screen.getByTestId('model-row-1')).toHaveTextContent('other.pt');
    // 当前是视觉提示（默认）：训练模型行没有「当前」标记、删除可用
    expect(screen.getByTestId('model-remove-0')).toBeEnabled();
  });

  it('设为当前调用 yolo.model.set 并提示重启', async () => {
    const user = userEvent.setup();
    const { onChanged } = setup();
    await user.click(await screen.findByTestId('model-set-1'));

    expect(yoloSetModel).toHaveBeenCalledWith('other.pt');
    expect(await screen.findByTestId('model-selector-note')).toHaveTextContent(
      '已切换到 other.pt（worker 重启约 3~10 秒）',
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it('删除需二次确认，调用 model.remove 并刷新列表', async () => {
    const user = userEvent.setup();
    const { onChanged } = setup();
    await user.click(await screen.findByTestId('model-remove-0'));
    expect(modelRemove).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('model-remove-confirm-0'));

    expect(modelRemove).toHaveBeenCalledWith('my-detect.pt');
    await waitFor(() => expect(yoloModels).toHaveBeenCalledTimes(2));
    expect(onChanged).toHaveBeenCalled();
  });

  it('当前训练模型不可删除', async () => {
    vi.mocked(yoloModels).mockResolvedValue({ ...MODELS, model: 'my-detect.pt' });
    setup({ currentModel: 'my-detect.pt' });
    expect(await screen.findByTestId('model-remove-0')).toBeDisabled();
    expect(screen.getByTestId('model-set-0')).toBeDisabled();
  });

  it('「训练新模型…」打开训练弹窗', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByTestId('model-new-train'));
    expect(await screen.findByTestId('train-dialog')).toBeInTheDocument();
  });
});
