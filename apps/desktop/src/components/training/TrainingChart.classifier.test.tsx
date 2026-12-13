import { act, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { onEngineMessage, trainStatus, type TrainStatus } from '@/lib/rpc';

import { TrainProgressPanel } from './TrainProgress';
import { TrainResultPanel } from './TrainResultPanel';
import { TrainingChart } from './TrainingChart';
import { reportFixture } from './classifier-report.fixture';
import { useTrainJob } from './use-train-job';

vi.mock('@/lib/rpc', () => ({ onEngineMessage: vi.fn(), trainStatus: vi.fn() }));

describe('TrainingChart', () => {
  const history = [
    { epoch: 1, loss: 1.2, valLoss: 1.4, accuracy: 0.5, valAccuracy: 0.45 },
    { epoch: 2, loss: 0.8, valLoss: 1.0, accuracy: 0.7, valAccuracy: 0.62 },
    { epoch: 3, loss: 0.5, valLoss: 0.9, accuracy: 0.85, valAccuracy: 0.7 },
  ];

  it('分类器：loss / valLoss / accuracy / valAccuracy 四条曲线 + 图例 + 当前值', () => {
    render(<TrainingChart history={history} method="classifier" />);
    for (const id of ['chart-loss', 'chart-val-loss', 'chart-accuracy', 'chart-val-accuracy']) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('chart-map50')).not.toBeInTheDocument();
    expect(screen.getByRole('img')).toHaveAccessibleName('训练曲线：loss 与 accuracy 随 epoch 变化');
    expect(screen.getByTestId('chart-current')).toHaveTextContent('当前 loss 0.500 · val loss 0.900 · acc 0.850 · val acc 0.700');
    expect(screen.getByTestId('training-chart')).toHaveTextContent('val acc');
    // accuracy 在右轴 0~1：0.85 比 loss 0.5/1.2 画得更高（y 更小）
    const lastPoint = (id: string): number => Number(screen.getByTestId(id).getAttribute('points')?.split(' ').at(-1)?.split(',')[1]);
    expect(lastPoint('chart-accuracy')).toBeLessThan(lastPoint('chart-loss'));
  });

  it('分类器：只有部分指标时只画有数据的系列；单点不画线', () => {
    render(<TrainingChart history={[{ epoch: 1, loss: 1 }, { epoch: 2, loss: 0.5 }]} method="classifier" />);
    expect(screen.getByTestId('chart-loss')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-accuracy')).not.toBeInTheDocument();
    expect(screen.getByTestId('chart-current')).toHaveTextContent('acc -');
  });

  it('默认（yolo）仍是 loss + mAP50 两条线，行为不变', () => {
    render(<TrainingChart history={[{ epoch: 1, loss: 1, mAP50: 0.1 }, { epoch: 2, loss: 0.5, mAP50: 0.3 }]} />);
    expect(screen.getByTestId('chart-loss')).toBeInTheDocument();
    expect(screen.getByTestId('chart-map50')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-accuracy')).not.toBeInTheDocument();
    expect(screen.getByTestId('chart-current')).toHaveTextContent('当前 loss 0.500 · mAP50 0.300');
  });

  it('空历史显示空态', () => {
    render(<TrainingChart history={[]} method="classifier" />);
    expect(screen.getByTestId('training-chart-empty')).toBeInTheDocument();
  });
});

describe('TrainProgressPanel 分类器指标', () => {
  const snapshot: TrainStatus = {
    jobId: 'j', state: 'training', epoch: 2, epochs: 30, progress: 6, history: [],
    metrics: { loss: 0.8, accuracy: 0.7, valAccuracy: 0.62 }, dataset: { images: 2, classes: 2 },
  };
  it('classifier 显示 val acc / acc，yolo 显示 mAP50', () => {
    const { rerender } = render(<TrainProgressPanel phase="training" snapshot={snapshot} busy cancelling={false} onCancel={vi.fn()} method="classifier" />);
    expect(screen.getByTestId('train-metrics')).toHaveTextContent('当前 loss 0.800 · val acc 0.620 · acc 0.700');
    rerender(<TrainProgressPanel phase="training" snapshot={snapshot} busy cancelling={false} onCancel={vi.fn()} />);
    expect(screen.getByTestId('train-metrics')).toHaveTextContent('mAP50 -');
  });
});

describe('TrainResultPanel：定位器 / 分类器没有「保存并切换」', () => {
  const props = {
    done: true, failed: false, cancelled: false, modelName: 'cls-1', starting: false, canTrain: true, saving: false,
    saveError: null, switchedTo: null, onSave: vi.fn(), onRetry: vi.fn(),
  };
  it('canSwitch=false：只有结果与「完成」', () => {
    const onFinish = vi.fn();
    render(<TrainResultPanel {...props} canSwitch={false} onFinish={onFinish} />);
    expect(screen.queryByTestId('train-save')).not.toBeInTheDocument();
    expect(screen.queryByText('保存并切换')).not.toBeInTheDocument();
    expect(screen.getByText(/训练完成 · cls-1/)).toBeInTheDocument();
    screen.getByTestId('train-finish').click();
    expect(onFinish).toHaveBeenCalledTimes(1);
  });
  it('默认仍显示「保存并切换」且没有「完成」', () => {
    render(<TrainResultPanel {...props} />);
    expect(screen.getByTestId('train-save')).toBeInTheDocument();
    expect(screen.queryByTestId('train-finish')).not.toBeInTheDocument();
  });
  it('失败终态不受 canSwitch 影响', () => {
    render(<TrainResultPanel {...props} done={false} failed error="boom" canSwitch={false} />);
    expect(screen.getByText(/训练失败：boom/)).toBeInTheDocument();
    expect(screen.getByTestId('train-retry')).toBeInTheDocument();
  });
});

describe('useTrainJob 保留 method / report', () => {
  let handlers: Array<(method: string, params: Record<string, unknown>) => void> = [];
  beforeEach(() => {
    handlers = [];
    vi.mocked(onEngineMessage).mockReset();
    vi.mocked(onEngineMessage).mockImplementation((handler) => {
      handlers.push(handler);
      return Promise.resolve(() => undefined);
    });
    vi.mocked(trainStatus).mockReset();
    vi.mocked(trainStatus).mockResolvedValue({
      jobId: 'j1', state: 'training', epoch: 0, epochs: 30, progress: 0, history: [], dataset: { images: 2, classes: 2 },
    });
  });
  const push = (payload: Record<string, unknown>): void => {
    act(() => { for (const handler of handlers) handler('model.train.progress', payload); });
  };

  it('done 事件带的 report 保留，之后缺省 report 的事件不抹掉；分类器指标进入 history', async () => {
    const { result } = renderHook(() => useTrainJob('j1'));
    await act(async () => { await Promise.resolve(); });
    push({ jobId: 'j1', state: 'training', epoch: 1, epochs: 30, progress: 3, method: 'classifier', metrics: { loss: 1, valLoss: 1.2, accuracy: 0.5, valAccuracy: 0.4 } });
    expect(result.current?.method).toBe('classifier');
    expect(result.current?.history).toEqual([{ epoch: 1, loss: 1, valLoss: 1.2, accuracy: 0.5, valAccuracy: 0.4 }]);
    expect(result.current?.report).toBeUndefined();
    const report = reportFixture();
    push({ jobId: 'j1', state: 'done', epoch: 30, epochs: 30, progress: 100, method: 'classifier', model: 'cls-1', report });
    expect(result.current?.report).toBe(report);
    push({ jobId: 'j1', state: 'done', epoch: 30, epochs: 30, progress: 100, model: 'cls-1' });
    expect(result.current?.report).toBe(report);
    expect(result.current?.method).toBe('classifier');
  });

  it('status 兜底快照带 report 也被接收；其他 job 的事件被忽略', async () => {
    const report = reportFixture();
    vi.mocked(trainStatus).mockResolvedValue({
      jobId: 'j1', state: 'done', epoch: 30, epochs: 30, progress: 100, method: 'classifier', report, history: [],
      dataset: { images: 2, classes: 2, boxes: 40, groups: 3 },
    });
    const { result } = renderHook(() => useTrainJob('j1'));
    await act(async () => { await Promise.resolve(); });
    expect(result.current?.report).toBe(report);
    expect(result.current?.dataset.groups).toBe(3);
    push({ jobId: 'other', state: 'failed', epoch: 0, epochs: 1, progress: 0 });
    expect(result.current?.state).toBe('done');
  });
});
