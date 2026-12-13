/** AI 工作台：训练方法（检测 / 定位器 / 分类器）、分类器报告、模型 Tab 的分类器与定位器标记。 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportFixture } from '@/components/training/classifier-report.fixture';
import { AiWorkspace } from '@/layout/ai-workspace/AiWorkspace';
import {
  classifierModels,
  classifierRemove,
  datasetPreview,
  onEngineMessage,
  trainStart,
  trainStatus,
  yoloModels,
  yoloSetModel,
  type ClassifierDetail,
  type DatasetPreview,
} from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  datasetPreview: vi.fn(),
  observeDatasetPreview: vi.fn().mockResolvedValue(() => undefined),
  yoloModels: vi.fn(),
  yoloSetModel: vi.fn(),
  modelRemove: vi.fn(),
  classifierModels: vi.fn(),
  classifierRemove: vi.fn(),
  trainStart: vi.fn(),
  trainStatus: vi.fn(),
  trainCurrent: vi.fn().mockResolvedValue(null),
  trainCancel: vi.fn(),
  onEngineMessage: vi.fn(),
}));

type Handler = (method: string, params: Record<string, unknown>) => void;
let handlers: Handler[] = [];

const SNAPSHOT = {
  images: ['img-a', 'img-b'],
  annotations: [
    { imageId: 0, label: 'A', rect: [0.1, 0.1, 0.2, 0.2] as const, width: 100, height: 100 },
    { imageId: 1, label: 'K', rect: [0.1, 0.1, 0.2, 0.2] as const, width: 100, height: 100 },
  ],
};
const SOURCES = [{ recordingId: 'rec-1', frameIndex: 3 }, null] as const;

const PREVIEW: DatasetPreview = {
  root: '当前标注', workflows: [],
  classes: [
    { label: 'A', images: 1, boxes: 30, workflowCount: 1, notes: [] },
    { label: 'K', images: 1, boxes: 30, workflowCount: 1, notes: [] },
    { label: 'Q', images: 1, boxes: 30, workflowCount: 1, notes: [] },
  ],
  sources: [{ workflow: '当前标注', path: '当前标注', examples: 3, classes: ['A', 'K', 'Q'] }],
  samples: [], totalImages: 3, totalBoxes: 90, orphanImages: 0, warnings: [], blockers: [], ready: true,
};
const GROUPS = [{ id: 'rec:rec-1', images: 2, boxes: 60 }, { id: 'rec:rec-2', images: 1, boxes: 30 }];

const MODELS = {
  models: ['det.pt', 'loc.pt'], model: 'loc.pt', dir: 'd',
  details: {
    'det.pt': { registered: true, modelType: 'fixed' as const, classes: ['A', 'K'], metrics: { mAP50: 0.8 } },
    'loc.pt': { registered: true, modelType: 'fixed' as const, classes: ['目标'], role: 'locator' as const },
  },
};
const CLASSIFIER: ClassifierDetail = {
  name: 'cls-1', classes: ['A', 'K', 'Q'], inputSize: [32, 96], color: 'rgb', pad: 0.05, metrics: { valAccuracy: 0.9 },
};

function renderWorkspace(): ReturnType<typeof render> {
  return render(<AiWorkspace open initialTab="training" annotationSnapshot={SNAPSHOT} imageSources={SOURCES} onClose={() => undefined} />);
}

const push = (payload: Record<string, unknown>): void => {
  act(() => { for (const handler of handlers) handler('model.train.progress', payload); });
};

beforeEach(() => {
  handlers = [];
  vi.mocked(datasetPreview).mockReset();
  vi.mocked(datasetPreview).mockImplementation((scope) =>
    Promise.resolve(scope?.method === 'classifier' ? { ...PREVIEW, groups: GROUPS } : PREVIEW));
  vi.mocked(yoloModels).mockReset();
  vi.mocked(yoloModels).mockResolvedValue(MODELS);
  vi.mocked(yoloSetModel).mockReset();
  vi.mocked(classifierModels).mockReset();
  vi.mocked(classifierModels).mockResolvedValue({ models: [CLASSIFIER], dir: 'c' });
  vi.mocked(classifierRemove).mockReset();
  vi.mocked(classifierRemove).mockResolvedValue({ removed: true, models: [] });
  vi.mocked(trainStart).mockReset();
  vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'cls-auto', method: 'classifier' });
  vi.mocked(trainStatus).mockReset();
  vi.mocked(trainStatus).mockResolvedValue({
    jobId: 'job-1', state: 'preparing', epoch: 0, epochs: 30, progress: 0, history: [], dataset: { images: 3, classes: 3 },
  });
  vi.mocked(onEngineMessage).mockImplementation((handler) => {
    handlers.push(handler);
    return Promise.resolve(() => undefined);
  });
});

async function chooseClassifier(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await screen.findByTestId('train-method-classifier');
  await user.click(screen.getByRole('radio', { name: '分类器' }));
}

describe('训练方法', () => {
  it('默认检测：有基座表单与图像尺寸；检测基座列表不含定位器；请求不带 method', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    expect(await screen.findByRole('radio', { name: '检测 YOLO' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('train-base-form')).toBeInTheDocument();
    expect(screen.getByTestId('train-imgsz')).toHaveValue('640');
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-base-mode-incremental'));
    const list = await screen.findByTestId('train-base-models');
    expect(within(list).getByText('det.pt')).toBeInTheDocument();
    expect(within(list).queryByText('loc.pt')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('train-start'));
    const options = vi.mocked(trainStart).mock.calls[0]![0];
    expect(options).toMatchObject({ baseModel: 'det.pt', imgsz: 640, imageSources: SOURCES });
    expect('method' in options).toBe(false);
    expect('mergeClasses' in options).toBe(false);
  });

  it('定位器：默认 imgsz 960、全选类别、基座只列定位器；请求 method yolo + mergeClasses', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await screen.findByTestId('train-method-locator');
    await user.click(screen.getByTestId('train-class-Q'));
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByRole('radio', { name: '定位器' }));
    expect(screen.getByTestId('train-imgsz')).toHaveValue('960');
    expect(screen.getByTestId('train-class-Q')).toBeChecked();
    expect(screen.queryByTestId('train-method-partial')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('train-base-mode-incremental'));
    const list = await screen.findByTestId('train-base-models');
    expect(within(list).getByText('loc.pt')).toBeInTheDocument();
    expect(within(list).queryByText('det.pt')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('train-base-mode-scratch'));
    await user.click(screen.getByTestId('train-class-Q'));
    expect(await screen.findByTestId('train-method-partial')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-start'));
    expect(trainStart).toHaveBeenCalledWith(expect.objectContaining({
      method: 'yolo', mergeClasses: true, imgsz: 960, classes: ['A', 'K'], baseModel: 'yolo11n',
    }));
  });

  it('分类器：隐藏基座与图像尺寸，显示来源分组；预览带 method 与 imageSources；请求为 classifier 形状', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await chooseClassifier(user);
    expect(screen.queryByTestId('train-base-form')).not.toBeInTheDocument();
    expect(screen.queryByTestId('train-imgsz')).not.toBeInTheDocument();
    expect(await screen.findByTestId('clf-groups-count')).toHaveTextContent('2 个来源');
    expect(datasetPreview).toHaveBeenCalledWith(expect.objectContaining({
      method: 'classifier', imageSources: SOURCES, annotationSnapshot: SNAPSHOT,
    }));
    await user.selectOptions(screen.getByTestId('train-clf-size'), '32x96');
    await user.selectOptions(screen.getByTestId('train-clf-augment'), 'light');
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-start'));
    const options = vi.mocked(trainStart).mock.calls[0]![0];
    expect(options).toMatchObject({
      method: 'classifier', splitBy: 'group', imageSources: SOURCES, classes: ['A', 'K', 'Q'],
      classifier: { inputSize: [32, 96], color: 'rgb', pad: 0.05, augment: 'light' },
    });
    for (const key of ['imgsz', 'baseModel', 'base', 'mergeClasses']) expect(key in options).toBe(false);
  });

  it('分类器：单一来源显示警告；类别覆盖不足（ready:false）显示 blocker 并禁止训练', async () => {
    const user = userEvent.setup();
    vi.mocked(datasetPreview).mockImplementation((scope) => Promise.resolve(scope?.method === 'classifier'
      ? { ...PREVIEW, groups: [GROUPS[0]!], ready: false, blockers: ['类别 Q 只有 3 个框（至少 5）'] } : PREVIEW));
    renderWorkspace();
    await chooseClassifier(user);
    expect(await screen.findByTestId('clf-single-source')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('类别 Q 只有 3 个框');
    expect(screen.getByTestId('train-start')).toBeDisabled();
  });

  it('分类器：软提示（ready:true 但有 blockers）仍可训练', async () => {
    const user = userEvent.setup();
    vi.mocked(datasetPreview).mockImplementation((scope) => Promise.resolve(scope?.method === 'classifier'
      ? { ...PREVIEW, groups: GROUPS, ready: true, blockers: ['类别 Q 少于 20 个框'] } : PREVIEW));
    renderWorkspace();
    await chooseClassifier(user);
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    expect(screen.queryByTestId('clf-blockers')).not.toBeInTheDocument();
  });

  it('分类器至少两个类别', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await chooseClassifier(user);
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-class-K'));
    await user.click(screen.getByTestId('train-class-Q'));
    await waitFor(() => expect(datasetPreview).toHaveBeenLastCalledWith(expect.objectContaining({ classes: ['A'] })));
    expect(screen.getByTestId('train-start')).toBeDisabled();
  });

  it('切换对象会清掉增量选择并回到预训练基座', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await screen.findByTestId('train-method-locator');
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-base-mode-incremental'));
    await user.click(screen.getByRole('radio', { name: '定位器' }));
    expect(screen.getByTestId('train-base-mode-scratch')).toBeChecked();
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
  });
});

describe('分类器训练过程与报告', () => {
  async function startClassifier(): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    renderWorkspace();
    await chooseClassifier(user);
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-start'));
    return user;
  }

  it('训练中图表显示 loss/accuracy 曲线，方法选择被锁定', async () => {
    await startClassifier();
    push({ jobId: 'job-1', state: 'training', epoch: 1, epochs: 30, progress: 3, method: 'classifier', metrics: { loss: 1.1, valLoss: 1.2, accuracy: 0.4, valAccuracy: 0.35 } });
    push({ jobId: 'job-1', state: 'training', epoch: 2, epochs: 30, progress: 6, method: 'classifier', metrics: { loss: 0.9, valLoss: 1.1, accuracy: 0.6, valAccuracy: 0.5 } });
    expect(await screen.findByTestId('chart-accuracy')).toBeInTheDocument();
    expect(screen.getByTestId('chart-val-loss')).toBeInTheDocument();
    expect(screen.getByTestId('chart-current')).toHaveTextContent('val acc 0.500');
    expect(screen.getByRole('radio', { name: '检测 YOLO' })).toBeDisabled();
    expect(screen.queryByTestId('clf-report')).not.toBeInTheDocument();
  });

  it('完成后显示报告面板，没有「保存并切换」；「完成」回到设置并刷新模型', async () => {
    const user = await startClassifier();
    const calls = vi.mocked(classifierModels).mock.calls.length;
    push({ jobId: 'job-1', state: 'done', epoch: 30, epochs: 30, progress: 100, method: 'classifier', model: 'cls-auto', report: reportFixture() });
    expect(await screen.findByTestId('clf-report')).toBeInTheDocument();
    expect(screen.getByTestId('clf-accuracy')).toHaveTextContent('98.1%');
    expect(screen.getByRole('table', { name: '混淆矩阵' })).toBeInTheDocument();
    expect(screen.queryByTestId('train-save')).not.toBeInTheDocument();
    expect(yoloSetModel).not.toHaveBeenCalled();
    await waitFor(() => expect(vi.mocked(classifierModels).mock.calls.length).toBeGreaterThan(calls));
    await user.click(screen.getByTestId('train-finish'));
    expect(screen.queryByTestId('clf-report')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('训练进度')).not.toBeInTheDocument();
  });

  it('定位器完成：同样没有「保存并切换」，也没有分类器报告', async () => {
    const user = userEvent.setup();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'loc-auto', method: 'yolo' });
    renderWorkspace();
    await screen.findByTestId('train-method-locator');
    await user.click(screen.getByRole('radio', { name: '定位器' }));
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-start'));
    push({ jobId: 'job-1', state: 'done', epoch: 30, epochs: 30, progress: 100, model: 'loc-auto.pt' });
    expect(await screen.findByTestId('train-finish')).toBeInTheDocument();
    expect(screen.queryByTestId('train-save')).not.toBeInTheDocument();
    expect(screen.queryByTestId('clf-report')).not.toBeInTheDocument();
  });

  it('检测完成仍保留「保存并切换」', async () => {
    const user = userEvent.setup();
    vi.mocked(trainStart).mockResolvedValue({ jobId: 'job-1', name: 'det-auto' });
    renderWorkspace();
    await screen.findByTestId('train-method-detect');
    await waitFor(() => expect(screen.getByTestId('train-start')).toBeEnabled());
    await user.click(screen.getByTestId('train-start'));
    push({ jobId: 'job-1', state: 'done', epoch: 30, epochs: 30, progress: 100, model: 'det-auto.pt' });
    expect(await screen.findByTestId('train-save')).toBeInTheDocument();
    expect(screen.queryByTestId('train-finish')).not.toBeInTheDocument();
  });
});

describe('模型 Tab', () => {
  async function openModels(): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    render(<AiWorkspace open onClose={() => undefined} />);
    await user.click(await screen.findByTestId('ws-nav-models'));
    return user;
  }

  it('列出分类器（kind 徽标）与定位器标记；分类器没有「设为当前」', async () => {
    await openModels();
    const section = await screen.findByTestId('ws-classifiers');
    expect(within(section).getByTestId('clf-model-kind-0')).toHaveTextContent('分类器');
    expect(within(section).getByText('cls-1')).toBeInTheDocument();
    expect(within(section).queryByText('设为当前')).not.toBeInTheDocument();
    expect(screen.getByTestId('model-role-1')).toHaveTextContent('定位器');
    expect(screen.queryByTestId('model-role-0')).not.toBeInTheDocument();
  });

  it('删除分类器需二次确认，调用 classifier.remove 并刷新列表', async () => {
    const user = await openModels();
    await user.click(await screen.findByRole('button', { name: '删除分类器 cls-1' }));
    expect(classifierRemove).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('clf-model-remove-confirm-0'));
    expect(classifierRemove).toHaveBeenCalledWith('cls-1');
    await waitFor(() => expect(screen.getByTestId('ws-models-note')).toHaveTextContent('已删除 cls-1'));
  });

  it('取消确认不删除；删除失败显示错误', async () => {
    const user = await openModels();
    await user.click(await screen.findByRole('button', { name: '删除分类器 cls-1' }));
    await user.click(screen.getByTestId('clf-model-remove-cancel-0'));
    expect(classifierRemove).not.toHaveBeenCalled();
    vi.mocked(classifierRemove).mockRejectedValueOnce(new Error('分类器不存在'));
    await user.click(screen.getByRole('button', { name: '删除分类器 cls-1' }));
    await user.click(screen.getByTestId('clf-model-remove-confirm-0'));
    await waitFor(() => expect(screen.getByTestId('ws-models-note')).toHaveTextContent('分类器不存在'));
  });

  it('没有分类器：不显示分类器分区；旧引擎没有 classifier.models 也不影响模型页', async () => {
    vi.mocked(classifierModels).mockRejectedValue(new Error('unknown method'));
    await openModels();
    expect(await screen.findByTestId('ws-models')).toBeInTheDocument();
    expect(screen.queryByTestId('ws-classifiers')).not.toBeInTheDocument();
  });

  it('当前模型是定位器时 chip 显示「定位器」', async () => {
    render(<AiWorkspace open onClose={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId('ws-model-chip')).toHaveTextContent('定位器 loc.pt'));
  });
});
