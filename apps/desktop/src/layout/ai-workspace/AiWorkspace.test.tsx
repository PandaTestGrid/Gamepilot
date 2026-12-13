/**
 * AI 工作台：左导航四个 Tab（数据集/训练/评估/模型）+ 入口约。
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiWorkspace } from '@/layout/ai-workspace/AiWorkspace';
import {
  datasetPreview,
  modelRemove,
  onEngineMessage,
  trainStart,
  trainStatus,
  yoloModels,
  yoloSetModel,
  type DatasetPreview,
  type TrainStatus,
} from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  datasetPreview: vi.fn(),
  observeDatasetPreview: vi.fn().mockResolvedValue(() => undefined),
  yoloModels: vi.fn(),
  yoloSetModel: vi.fn(),
  modelRemove: vi.fn(),
  trainStart: vi.fn(),
  trainStatus: vi.fn(),
  trainCurrent: vi.fn().mockResolvedValue(null),
  trainCancel: vi.fn(),
  onEngineMessage: vi.fn(),
}));

type ProgressHandler = (method: string, params: Record<string, unknown>) => void;
let handlers: ProgressHandler[] = [];

const IMAGE = 'data:image/png;base64,iVBORw0KGgo=';

const PREVIEW: DatasetPreview = {
  root: 'D:/ws/甲',
  workflows: [],
  classes: [
    { label: '按钮', images: 2, boxes: 3, workflowCount: 2, notes: [] },
    { label: '血条', images: 1, boxes: 2, workflowCount: 1, notes: [] },
    { label: 'rare', images: 1, boxes: 1, workflowCount: 1, notes: [] },
  ],
  samples: [
    {
      label: '按钮',
      image: IMAGE,
      width: 320,
      height: 180,
      rect: [0.1, 0.1, 0.2, 0.2],
      source: 'D:/ws/甲/斗技/frames/1.jpg',
      boxes: 2,
      boxList: [
        { label: '按钮', rect: [0.1, 0.1, 0.2, 0.2] },
        { label: '血条', rect: [0.5, 0.6, 0.3, 0.1] },
      ],
    },
    {
      label: 'rare',
      image: IMAGE,
      width: 320,
      height: 180,
      rect: [0.2, 0.2, 0.2, 0.2],
      source: 'D:/ws/甲/御魂/frames/1.jpg',
      boxes: 1,
      boxList: [{ label: 'rare', rect: [0.2, 0.2, 0.2, 0.2] }],
    },
  ],
  sources: [
    { workflow: '斗技', path: 'D:/ws/甲/斗技', examples: 4, classes: ['按钮', '血条'] },
    { workflow: '御魂', path: 'D:/ws/甲/御魂', examples: 2, classes: ['rare'] },
  ],
  totalImages: 2,
  totalBoxes: 3,
  orphanImages: 0,
  warnings: [],
  blockers: [],
  ready: true,
};

const MODELS = {
  models: ['yoloe-11s-seg.pt', 'custom.pt', 'other.pt'],
  model: 'custom.pt',
  dir: 'D:/models',
  details: {
    'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt' as const, classes: [] },
    'custom.pt': {
      registered: true,
      modelType: 'fixed' as const,
      classes: ['按钮', '血条'],
      metrics: { mAP50: 0.8, mAP50_95: 0.55 },
      createdAt: '2026-10-20T12:00:00',
      sizeMb: 12.5,
    },
    'other.pt': {
      registered: true,
      modelType: 'fixed' as const,
      classes: ['rare'],
      metrics: { mAP50: 0.6 },
    },
  },
};

function status(): Promise<TrainStatus> {
  return Promise.resolve({
    jobId: 'job-1',
    state: 'preparing',
    epoch: 0,
    epochs: 30,
    progress: 0,
    history: [],
    dataset: { images: 2, classes: 3 },
  });
}

function renderWorkspace(): ReturnType<typeof render> {
  return render(<AiWorkspace open onClose={() => undefined} />);
}

beforeEach(() => {
  handlers = [];
  vi.mocked(datasetPreview).mockReset();
  vi.mocked(datasetPreview).mockResolvedValue(PREVIEW);
  vi.mocked(yoloModels).mockReset();
  vi.mocked(yoloModels).mockResolvedValue(MODELS);
  vi.mocked(yoloSetModel).mockReset();
  vi.mocked(yoloSetModel).mockResolvedValue({ ...MODELS, reloading: true, workerReady: false });
  vi.mocked(modelRemove).mockReset();
  vi.mocked(modelRemove).mockResolvedValue({ removed: true });
  vi.mocked(trainStart).mockReset();
  vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
  vi.mocked(trainStatus).mockReset();
  vi.mocked(trainStatus).mockImplementation(status);
  vi.mocked(onEngineMessage).mockImplementation((handler) => {
    handlers.push(handler);
    return Promise.resolve(() => undefined);
  });
});

function pushProgress(payload: Record<string, unknown>): void {
  act(() => {
    for (const handler of handlers) {
      handler('model.train.progress', payload);
    }
  });
}

describe('AI 工作台', () => {
  it('最小化隐藏遮罩但保留训练会话，恢复后保留设置', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(<AiWorkspace open initialTab="training" onClose={close} />);
    await screen.findByTestId('ws-dataset');
    await user.click(screen.getByRole('button', { name: '最小化训练窗口' }));
    expect(screen.queryByRole('dialog', { name: '训练模型' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '恢复训练窗口' })).toBeVisible();
    expect(close).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '恢复训练窗口' }));
    expect(screen.getByRole('dialog', { name: '训练模型' })).toBeVisible();
    expect(close).not.toHaveBeenCalled();
  });
  it('开始训练使用有边界的弹框，隐藏工作台导航，支持焦点循环和 Escape 关闭', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    const trigger = document.createElement('button');
    document.body.append(trigger); trigger.focus();
    const { unmount } = render(<AiWorkspace open initialTab="training" onClose={close} />);
    const dialog = screen.getByRole('dialog', { name: '训练模型' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveClass('w-[min(1180px,92vw)]');
    expect(dialog).not.toHaveClass('inset-0');
    expect(screen.queryByTestId('ws-nav')).not.toBeInTheDocument();
    expect(dialog).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: '最小化训练窗口' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: '最小化训练窗口' })).not.toHaveFocus();
    await user.keyboard('{Escape}');
    expect(close).toHaveBeenCalledTimes(1);
    unmount(); expect(trigger).toHaveFocus(); trigger.remove();
  });
  it('当前标注入口：预览、筛选、刷新与开始训练始终携带同一快照', async () => {
    const user = userEvent.setup();
    const snapshot = { images: ['current-image'], annotations: [{ imageId: 0, label: '当前类别', rect: [0.1, 0.1, 0.2, 0.2] as const, width: 320, height: 180 }] };
    vi.mocked(datasetPreview).mockResolvedValue({ ...PREVIEW, root: '当前标注', sources: [{ workflow: '当前标注', path: '当前标注', examples: 3, classes: ['当前类别', '额外类别'] }], classes: [{ ...PREVIEW.classes[0]!, label: '当前类别' }, { ...PREVIEW.classes[0]!, label: '额外类别' }], samples: [{ ...PREVIEW.samples![0]!, label: '当前类别' }] });
    render(<AiWorkspace open initialTab="training" annotationSnapshot={snapshot} onClose={() => undefined} />);
    await waitFor(() => expect(datasetPreview).toHaveBeenCalledWith(expect.objectContaining({ annotationSnapshot: snapshot })));
    await user.click(await screen.findByTestId('train-class-额外类别'));
    await waitFor(() => expect(datasetPreview).toHaveBeenLastCalledWith(expect.objectContaining({ annotationSnapshot: snapshot, sources: ['当前标注'], classes: ['当前类别'] })));
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('ws-dataset-refresh'));
    await waitFor(() => expect(datasetPreview).toHaveBeenLastCalledWith(expect.objectContaining({ annotationSnapshot: snapshot })));
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-start'));
    expect(trainStart).toHaveBeenCalledWith(expect.objectContaining({ annotationSnapshot: snapshot, sources: ['当前标注'] }));
    expect(vi.mocked(datasetPreview).mock.calls.every(([options]) => options?.annotationSnapshot === snapshot)).toBe(true);
  });
  it('数据集与训练合并为三栏，评估和模型保持独立', async () => {
    const user = userEvent.setup();
    renderWorkspace();

    expect(await screen.findByTestId('ws-dataset')).toBeInTheDocument();
    expect(screen.getByTestId('ws-nav')).toBeInTheDocument();

    expect(screen.queryByTestId('ws-nav-training')).not.toBeInTheDocument();
    const columns = screen.getByTestId('ws-dataset-columns');
    expect(columns.children[0]).toBe(screen.getByTestId('ws-dataset-filters'));
    expect(columns.children[1]).toBe(screen.getByTestId('ws-dataset-gallery'));
    expect(columns.children[2]).toBe(screen.getByTestId('ws-training'));
    expect(screen.queryByTestId('ws-go-training')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('ws-nav-eval'));
    expect(screen.getByTestId('ws-eval')).toBeInTheDocument();

    await user.click(screen.getByTestId('ws-nav-models'));
    expect(screen.getByTestId('ws-models')).toBeInTheDocument();
  });

  it('左栏筛选更新中间预览与真实统计，右栏直接训练所选范围', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await waitFor(() => expect(screen.getByTestId('ws-dataset-stats')).toHaveTextContent('2 工作流 · 3 类别 · 2 图 · 3 框'));
    vi.mocked(datasetPreview).mockResolvedValue({ ...PREVIEW, totalImages: 2, totalBoxes: 2, samples: [PREVIEW.samples![0]!], classes: PREVIEW.classes.slice(0, 2) });
    await user.click(screen.getByTestId('train-source-1'));
    await user.click(screen.getByTestId('train-class-rare'));
    await waitFor(() => expect(datasetPreview).toHaveBeenLastCalledWith(expect.objectContaining({ sources: ['斗技'], classes: ['按钮', '血条'] })));
    await waitFor(() => expect(screen.getByTestId('ws-dataset-stats')).toHaveTextContent('1 工作流 · 2 类别 · 2 图 · 2 框'));
    expect(screen.queryByTestId('dataset-sample-1')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('train-start'));
    expect(trainStart).toHaveBeenCalledWith(expect.objectContaining({ sources: ['斗技'], classes: ['按钮', '血条'] }));
  });

  it('筛选更新时保留样本，范围确认前禁止开始训练', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await screen.findByTestId('dataset-sample-0');
    let resolve!: (value: typeof PREVIEW) => void;
    vi.mocked(datasetPreview).mockImplementation(() => new Promise((done) => { resolve = done; }));
    await user.click(screen.getByTestId('train-class-rare'));
    expect(screen.getByTestId('dataset-sample-0')).toBeInTheDocument();
    expect(screen.getByTestId('train-start')).toBeDisabled();
    expect(screen.getByTestId('ws-dataset-gallery')).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    await act(async () => { resolve(PREVIEW); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
  });

  it('训练 Tab：开始训练参数正确，progress 驱动进度/曲线/日志', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await screen.findByTestId('ws-training');

    expect(await screen.findByTestId('train-split')).toHaveValue('20');
    await user.selectOptions(screen.getByTestId('train-split'), '30');
    await user.click(await screen.findByTestId('train-start'));
    expect(trainStart).toHaveBeenCalledWith(
      expect.objectContaining({
        base: 'yolo11n',
        baseModel: 'yolo11n',
        classes: ['按钮', '血条', 'rare'],
        sources: ['斗技', '御魂'],
        epochs: 30,
        valRatio: 0.3,
        imgsz: 640,
        device: 'auto',
      }),
    );

    pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 2,
      epochs: 30,
      progress: 6,
      metrics: { loss: 0.9, mAP50: 0.4 },
      message: 'epoch done',
    });
    expect(await screen.findByText('Epoch 2 / 30')).toBeInTheDocument();
    expect(screen.getByTestId('train-split')).toBeDisabled();
    expect(screen.getByTestId('training-chart')).toHaveAttribute('data-points', '1');
    expect(screen.getByTestId('ws-train-log')).toHaveTextContent('training');
    expect(screen.getByTestId('ws-train-log')).toHaveTextContent('epoch 2/30');
    expect(screen.getByTestId('ws-train-log')).toHaveTextContent('epoch done');
  });

  it('评估 Tab：选中模型显示指标卡/类别表/验证集画廊', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(await screen.findByTestId('ws-nav-eval'));

    expect(await screen.findByTestId('ws-eval-model-select')).toHaveValue('custom.pt');
    expect(screen.getByTestId('ws-eval')).toHaveTextContent('0.800');
    expect(screen.getByTestId('ws-eval')).toHaveTextContent('0.550');
    expect(screen.getByTestId('ws-eval')).toHaveTextContent('12.5 MB');
    expect(screen.getByTestId('ws-eval-classes')).toHaveTextContent('按钮');
    expect(screen.getByTestId('ws-eval-classes')).toHaveTextContent('血条');
    // 画廊只保留该模型类别的样本（按钮/血条），排除 rare
    expect(screen.getByTestId('dataset-samples')).toBeInTheDocument();
    expect(screen.getByTestId('dataset-sample-0')).toBeInTheDocument();
    expect(screen.queryByTestId('dataset-sample-1')).not.toBeInTheDocument();
    expect(screen.getByText(/混淆矩阵/)).toBeInTheDocument();
  });

  it('模型 Tab：设为当前调用 yolo.model.set，删除二次确认调用 model.remove', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(await screen.findByTestId('ws-nav-models'));

    expect(screen.getByTestId('ws-model-visual')).toHaveTextContent('视觉提示');
    await user.click(await screen.findByTestId('model-set-1')); // other.pt
    expect(yoloSetModel).toHaveBeenCalledWith('other.pt');

    await user.click(screen.getByTestId('model-remove-1'));
    await user.click(screen.getByTestId('model-remove-confirm-1'));
    expect(modelRemove).toHaveBeenCalledWith('other.pt');
    await waitFor(() => expect(screen.getByTestId('ws-models-note')).toHaveTextContent('已删除 other.pt'));
  });

  it('模型 Tab「训练新模型…」切到训练 Tab', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(await screen.findByTestId('ws-nav-models'));
    await user.click(screen.getByTestId('ws-new-train'));
    expect(await screen.findByTestId('ws-training')).toBeInTheDocument();
  });
});

