import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TrainDialog } from '@/components/training/TrainDialog';
import {
  datasetPreview,
  onEngineMessage,
  trainCancel,
  trainCurrent,
  trainStart,
  trainStatus,
  yoloModels,
  yoloSetModel,
  type DatasetPreview,
  type TrainStatus,
} from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  datasetPreview: vi.fn(),
  trainStart: vi.fn(),
  trainStatus: vi.fn(),
  trainCurrent: vi.fn().mockResolvedValue(null),
  trainCancel: vi.fn(),
  yoloModels: vi.fn(),
  yoloSetModel: vi.fn(),
  onEngineMessage: vi.fn(),
}));

type ProgressHandler = (method: string, params: Record<string, unknown>) => void;
let progressHandler: ProgressHandler | null = null;

const SAMPLE_IMAGE = 'data:image/png;base64,iVBORw0KGgo=';

function preview(patch: Partial<DatasetPreview> = {}): DatasetPreview {
  return {
    root: 'D:/ws/甲',
    workflows: [
      { name: '斗技', path: 'D:/ws/甲/斗技', yoloRecognizers: 2, examples: 4 },
      { name: '御魂', path: 'D:/ws/甲/御魂', yoloRecognizers: 1, examples: 2 },
    ],
    classes: [
      { label: '按钮', images: 2, boxes: 3, workflowCount: 2, notes: ['分布在 2 个工作流'] },
      { label: '血条', images: 1, boxes: 2, workflowCount: 1, notes: ['只出现在一个工作流'] },
      { label: 'rare', images: 1, boxes: 1, workflowCount: 1, notes: ['样本偏少'] },
    ],
    samples: [
      {
        label: '按钮',
        image: SAMPLE_IMAGE,
        width: 320,
        height: 180,
        rect: [0.1, 0.2, 0.3, 0.4],
        source: 'D:/ws/甲/斗技/frames/1.jpg',
        boxes: 3,
        boxList: [
          { label: '按钮', rect: [0.1, 0.2, 0.3, 0.4] },
          { label: '血条', rect: [0.5, 0.1, 0.4, 0.1] },
        ],
      },
      {
        label: '按钮',
        image: SAMPLE_IMAGE,
        width: 320,
        height: 180,
        rect: [0.2, 0.2, 0.2, 0.2],
        source: 'D:/ws/甲/斗技/frames/2.jpg',
        boxes: 2,
      },
      {
        label: '血条',
        image: SAMPLE_IMAGE,
        width: 320,
        height: 180,
        rect: [0.5, 0.1, 0.4, 0.1],
        source: 'D:/ws/甲/御魂/frames/1.jpg',
        boxes: 1,
      },
    ],
    sources: [
      { workflow: '斗技', path: 'D:/ws/甲/斗技', examples: 4, classes: ['按钮', '血条'] },
      { workflow: '御魂', path: 'D:/ws/甲/御魂', examples: 2, classes: ['rare'] },
    ],
    totalImages: 3,
    totalBoxes: 6,
    orphanImages: 2,
    warnings: ['有 1 个识别器没有任何示例'],
    blockers: ['类别「rare」只有 1 张图（至少 5 张）'],
    ready: false,
    ...patch,
  };
}

const readyPreview = (): DatasetPreview => preview({ blockers: [], warnings: [], ready: true });

function status(jobId = 'job-1', patch: Partial<TrainStatus> = {}): TrainStatus {
  return {
    jobId,
    state: 'preparing',
    epoch: 0,
    epochs: 30,
    progress: 0,
    history: [],
    dataset: { images: 3, classes: 3 },
    ...patch,
  };
}

function startStatus(jobId = 'job-1', patch: Partial<TrainStatus> = {}): void {
  vi.mocked(trainStatus).mockResolvedValue(status(jobId, patch));
}

async function pushProgress(payload: Record<string, unknown>): Promise<void> {
  await waitFor(() => expect(progressHandler).not.toBeNull());
  act(() => {
    progressHandler?.('model.train.progress', payload);
  });
}

beforeEach(() => {
  progressHandler = null;
  vi.mocked(datasetPreview).mockReset();
  vi.mocked(trainStart).mockReset();
  vi.mocked(trainStatus).mockReset();
  vi.mocked(trainCurrent).mockReset();
  vi.mocked(trainCurrent).mockResolvedValue(null);
  vi.mocked(trainCancel).mockReset();
  vi.mocked(yoloSetModel).mockReset();
  vi.mocked(yoloModels).mockReset();
  vi.mocked(yoloModels).mockResolvedValue({
    models: ['yoloe-11s-seg.pt'],
    model: 'yoloe-11s-seg.pt',
    dir: '',
    details: { 'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] } },
  });
  vi.mocked(onEngineMessage).mockImplementation((handler) => {
    progressHandler = handler;
    return Promise.resolve(() => undefined);
  });
});

describe('训练模型弹窗', () => {
  it('渲染范围摘要 chips/紧凑选择/样本框/参数，未勾选出可训练数据时禁用开始训练', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(
      preview({
        totalImages: 1,
        sources: [
          { workflow: '斗技', path: 'D:/ws/甲/斗技', examples: 1, classes: ['按钮', '血条'] },
          { workflow: '御魂', path: 'D:/ws/甲/御魂', examples: 0, classes: ['rare'] },
        ],
      }),
    );
    render(<TrainDialog open onClose={() => {}} />);

    // 顶部唯一统计 + 默认全选
    expect(await screen.findByTestId('train-scope')).toBeInTheDocument();
    expect(screen.getByTestId('train-scope-chips')).toHaveTextContent(
      '2 工作流 · 3 类别 · 1 图 · 6 框',
    );
    expect(screen.getByLabelText('只训练勾选范围；调试数据请取消勾选')).toBeInTheDocument();
    expect(screen.getByTestId('train-source-0')).toBeChecked();
    expect(screen.getByTestId('train-source-1')).toBeChecked();
    expect(screen.getByTestId('train-class-按钮')).toBeChecked();

    // 样本预览：缩略图叠加该画面的所有框（boxList），多类别角标 first+「+n」
    expect(screen.getByTestId('dataset-samples')).toBeInTheDocument();
    expect(screen.getByTestId('sample-box-0-0')).toBeInTheDocument();
    expect(screen.getByTestId('sample-box-0-1')).toBeInTheDocument();
    expect(screen.getByTestId('dataset-sample-0')).toHaveTextContent('按钮 +1');

    // 问题默认折叠；展开后才看到 blocker/warning
    expect(screen.getByTestId('dataset-issues-toggle')).toHaveTextContent('问题 (2)');
    expect(screen.queryByText('类别「rare」只有 1 张图（至少 5 张）')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dataset-issues-toggle'));
    expect(screen.getByText('类别「rare」只有 1 张图（至少 5 张）')).toBeInTheDocument();
    expect(screen.getByText('有 1 个识别器没有任何示例')).toBeInTheDocument();

    expect(screen.getByTestId('train-base')).toHaveValue('yolo11n');
    expect(screen.getByTestId('train-epochs')).toHaveValue(30);
    expect(screen.getByTestId('train-imgsz')).toHaveValue('640');
    expect(screen.getByTestId('train-device')).toHaveValue('auto');
    expect(screen.getByTestId('train-name')).toHaveValue('');
    expect(screen.getByTestId('train-start')).toBeDisabled();
  });

  it('灯箱显示框叠加、每个框的类别列表与来源/尺寸', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(preview());
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('dataset-sample-0'));
    expect(screen.getByTestId('sample-preview')).toBeInTheDocument();
    expect(screen.getByTestId('preview-box-0')).toBeInTheDocument();
    expect(screen.getByTestId('preview-box-1')).toBeInTheDocument();
    expect(screen.getByTestId('sample-preview-labels')).toHaveTextContent('按钮');
    expect(screen.getByTestId('sample-preview-labels')).toHaveTextContent('血条');
    expect(screen.getByTestId('sample-preview-source')).toHaveTextContent(
      'D:/ws/甲/斗技/frames/1.jpg',
    );
    expect(screen.getByText('本图 2 个框')).toBeInTheDocument();
    expect(screen.getByText('320×180')).toBeInTheDocument();

    await user.click(screen.getByTestId('sample-preview-close'));
    expect(screen.queryByTestId('sample-preview')).not.toBeInTheDocument();
  });

  it('有阻断项但样本足够时仍允许训练（问题折叠里可查看）', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(preview());
    render(<TrainDialog open onClose={() => {}} />);

    expect(await screen.findByTestId('train-start')).toBeEnabled();
    fireEvent.click(screen.getByTestId('dataset-issues-toggle'));
    expect(screen.getByText('类别「rare」只有 1 张图（至少 5 张）')).toBeInTheDocument();
    expect(screen.getByText('样本较少：可以训练，但指标仅供参考（每类 ≥20 张效果更稳）。')).toBeInTheDocument();
  });

  it('重开弹窗时恢复正在跑的训练任务，而不是只剩一句「已有训练任务在运行」', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    vi.mocked(trainCurrent).mockResolvedValue({
      jobId: 'job-running',
      state: 'training',
      epoch: 4,
      epochs: 30,
      progress: 13,
      history: [{ epoch: 4, mAP50: 0.4 }],
      dataset: { images: 20, classes: 3 },
    });
    vi.mocked(trainStatus).mockResolvedValue({
      jobId: 'job-running',
      state: 'training',
      epoch: 4,
      epochs: 30,
      progress: 13,
      history: [{ epoch: 4, mAP50: 0.4 }],
      dataset: { images: 20, classes: 3 },
    });
    render(<TrainDialog open onClose={() => {}} />);

    // 直接进「进度」视图：看得到跑到哪一轮，也能取消，不用知道 jobId
    expect(await screen.findByText('Epoch 4 / 30')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消训练' })).toBeEnabled();
    expect(screen.queryByTestId('train-start')).not.toBeInTheDocument();
  });

  it('开始训练把参数原样传给 trainStart（含模型名）', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'my-model' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await screen.findByTestId('train-start');
    expect(screen.getByTestId('train-split')).toHaveValue('20');
    await user.selectOptions(screen.getByTestId('train-split'), '25');
    await user.selectOptions(screen.getByTestId('train-base'), 'yolo11s');
    fireEvent.change(screen.getByTestId('train-epochs'), { target: { value: '50' } });
    await user.selectOptions(screen.getByTestId('train-imgsz'), '960');
    await user.selectOptions(screen.getByTestId('train-device'), 'cuda');
    await user.type(screen.getByTestId('train-name'), 'my-model');
    await user.click(screen.getByTestId('train-start'));

    expect(trainStart).toHaveBeenCalledWith({
      base: 'yolo11s',
      baseModel: 'yolo11s',
      epochs: 50,
      valRatio: 0.25,
      imgsz: 960,
      device: 'cuda',
      name: 'my-model',
      classes: ['按钮', '血条', 'rare'],
      sources: ['斗技', '御魂'],
    });
    await pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 3,
      epochs: 50,
      progress: 45,
      metrics: { mAP50: 0.5, mAP50_95: 0.31, precision: 0.6, recall: 0.4, loss: 0.812 },
    });
    expect(await screen.findByText('Epoch 3 / 50')).toBeInTheDocument();
    expect(screen.getByText('训练中')).toBeInTheDocument();
    expect(screen.getByText('45%')).toBeInTheDocument();
    expect(screen.getByTestId('train-metrics')).toHaveTextContent('当前 loss 0.812');
    expect(screen.getByTestId('train-metrics')).toHaveTextContent('mAP50 0.500');
    // 训练中切换到「进度 + 曲线 + 结果」主视图，不再显示数据选择区
    expect(screen.queryByTestId('train-start')).not.toBeInTheDocument();
    expect(screen.queryByTestId('train-scope')).not.toBeInTheDocument();
  });

  it('训练进度事件驱动进度条与取消按钮', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    vi.mocked(trainCancel).mockResolvedValue({ cancelled: true });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 5,
      epochs: 30,
      progress: 20,
    });
    expect(await screen.findByText('20%')).toBeInTheDocument();
    await user.click(screen.getByTestId('train-cancel'));
    expect(trainCancel).toHaveBeenCalledWith('job-1');
  });

  it('实时曲线：progress 按 epoch 追加点，同 epoch 覆盖不重复', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await waitFor(() => expect(screen.getByTestId('training-chart')).toHaveAttribute('data-points', '0'));
    await pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 1,
      epochs: 30,
      progress: 3,
      metrics: { loss: 1.2, mAP50: 0.1 },
    });
    await pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 2,
      epochs: 30,
      progress: 6,
      metrics: { loss: 0.9, mAP50: 0.35 },
    });
    expect(screen.getByTestId('training-chart')).toHaveAttribute('data-points', '2');
    expect(screen.getByTestId('chart-current')).toHaveTextContent('当前 loss 0.900');
    // 同一 epoch 的重复事件只覆盖旧值，不重复画点
    await pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 2,
      epochs: 30,
      progress: 7,
      metrics: { loss: 0.75, mAP50: 0.4 },
    });
    expect(screen.getByTestId('training-chart')).toHaveAttribute('data-points', '2');
    expect(screen.getByTestId('chart-current')).toHaveTextContent('当前 loss 0.750');
  });

  it('用 trainStatus().history 恢复曲线（重开/错过事件）', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus('job-1', {
      state: 'training',
      epoch: 2,
      progress: 7,
      history: [
        { epoch: 1, loss: 1.4, mAP50: 0.12 },
        { epoch: 2, loss: 1.1, mAP50: 0.33 },
      ],
    });
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await waitFor(() =>
      expect(screen.getByTestId('training-chart')).toHaveAttribute('data-points', '2'),
    );
    expect(screen.getByTestId('chart-current')).toHaveTextContent('当前 loss 1.100');
  });

  it('训练完成显示 metrics 与模型名，保存并切换调用 yoloSetModel', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    vi.mocked(yoloSetModel).mockResolvedValue({
      dir: 'models',
      models: ['best.pt'],
      model: 'best.pt',
      reloading: true,
      workerReady: false,
    });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await pushProgress({
      jobId: 'job-1',
      state: 'done',
      epoch: 30,
      epochs: 30,
      progress: 100,
      metrics: { mAP50: 0.82, mAP50_95: 0.55, precision: 0.8, recall: 0.7, loss: 0.31 },
      model: 'runs/detect/train/weights/best.pt',
    });
    expect(await screen.findByText(/训练完成 · runs\/detect\/train\/weights\/best\.pt/)).toBeInTheDocument();
    expect(screen.getByTestId('train-metrics')).toHaveTextContent('mAP50 0.820');

    await user.click(screen.getByTestId('train-save'));
    expect(yoloSetModel).toHaveBeenCalledWith('runs/detect/train/weights/best.pt');
    expect(await screen.findByTestId('train-switched')).toHaveTextContent(
      '已切换到 runs/detect/train/weights/best.pt',
    );
  });

  it('训练失败显示错误并可重试', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart)
      .mockResolvedValueOnce({ jobId: 'job-1', name: 'auto-1' })
      .mockResolvedValueOnce({ jobId: 'job-2', name: 'auto-2' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await pushProgress({
      jobId: 'job-1',
      state: 'failed',
      epoch: 4,
      epochs: 30,
      progress: 13,
      error: 'CUDA out of memory',
    });
    expect(await screen.findByText(/训练失败.*CUDA out of memory/)).toBeInTheDocument();
    // 失败保留已画出的曲线（这里没有 metrics，但图表仍在）
    expect(screen.getByTestId('training-chart')).toBeInTheDocument();

    await user.click(screen.getByTestId('train-retry'));
    expect(trainStart).toHaveBeenCalledTimes(2);
  });

  it('取消后文案说明未保存模型，并保留曲线', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await pushProgress({
      jobId: 'job-1',
      state: 'training',
      epoch: 2,
      epochs: 30,
      progress: 6,
      metrics: { loss: 0.9, mAP50: 0.3 },
    });
    await pushProgress({
      jobId: 'job-1',
      state: 'cancelled',
      epoch: 2,
      epochs: 30,
      progress: 6,
      metrics: { loss: 0.9, mAP50: 0.3 },
    });
    expect(await screen.findByText('训练已取消（未保存模型）')).toBeInTheDocument();
    expect(screen.getByTestId('training-chart')).toHaveAttribute('data-points', '1');
  });

  it('取消勾选来源/类别后，只有勾选的数据进入 trainStart', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await screen.findByTestId('train-start');
    await user.click(screen.getByTestId('train-source-1')); // 取消「御魂」
    await user.click(screen.getByTestId('train-class-rare')); // 取消类别 rare
    expect(screen.getByTestId('train-scope-chips')).toHaveTextContent(
      '1 工作流 · 2 类别 · 4 图 · 5 框',
    );
    await user.click(screen.getByTestId('train-start'));

    expect(trainStart).toHaveBeenCalledWith({
      base: 'yolo11n',
      baseModel: 'yolo11n',
      epochs: 30,
      valRatio: 0.2,
      imgsz: 640,
      device: 'auto',
      classes: ['按钮', '血条'],
      sources: ['斗技'],
    });
  });

  it('来源与类别全不选时禁用开始训练并说明原因，重新全选后恢复', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await screen.findByTestId('train-start');
    await user.click(screen.getByTestId('train-classes-none'));
    expect(screen.getByTestId('train-scope-hint')).toHaveTextContent('至少勾选一个训练类别');
    expect(screen.getByTestId('train-start')).toBeDisabled();

    await user.click(screen.getByTestId('train-sources-none'));
    expect(screen.getByTestId('train-scope-hint')).toHaveTextContent('至少勾选一个工作流来源');
    expect(screen.getByTestId('train-start')).toBeDisabled();

    await user.click(screen.getByTestId('train-sources-all'));
    await user.click(screen.getByTestId('train-classes-all'));
    expect(screen.getByTestId('train-start')).toBeEnabled();
  });

  it('增量训练：选中已有 fixed 模型后 baseModel=<该模型名>，不带 base', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    vi.mocked(yoloModels).mockResolvedValue({
      models: ['custom.pt', 'yoloe-11s-seg.pt'],
      model: 'yoloe-11s-seg.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮'], metrics: { mAP50: 0.8 } },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      },
    });
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await screen.findByTestId('train-start');
    await user.click(screen.getByTestId('train-base-mode-incremental'));
    expect(await screen.findByTestId('train-base-models')).toHaveTextContent('custom.pt');
    await user.click(screen.getByTestId('train-base-model-0'));
    await user.click(screen.getByTestId('train-start'));

    const args = vi.mocked(trainStart).mock.calls[0]?.[0];
    expect(args?.baseModel).toBe('custom.pt');
    expect(args?.base).toBeUndefined();
    expect(args?.classes).toEqual(['按钮', '血条', 'rare']);
    expect(args?.sources).toEqual(['斗技', '御魂']);
  });

  it('增量训练结果展示「基于 <parent> 继续训练」', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(readyPreview());
    startStatus();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'auto-1' });
    const user = userEvent.setup();
    render(<TrainDialog open onClose={() => {}} />);

    await user.click(await screen.findByTestId('train-start'));
    await pushProgress({
      jobId: 'job-1',
      state: 'done',
      epoch: 10,
      epochs: 10,
      progress: 100,
      metrics: { mAP50: 0.9 },
      model: 'new.pt',
      parent: 'custom.pt',
    });
    expect(
      await screen.findByText('训练完成 · new.pt（基于 custom.pt 继续训练）'),
    ).toBeInTheDocument();
  });
});


