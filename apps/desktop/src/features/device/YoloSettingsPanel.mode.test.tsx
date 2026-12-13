/**
 * 模式化 AI 设置面板：detect（训练模型，类别固定）与 yoloe（视觉提示，靠示例）两套交互。
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YoloSettingsPanel, type YoloSettingsPanelProps } from '@/features/device/YoloSettingsPanel';
import { yoloModels } from '@/lib/rpc';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    yoloModels: vi.fn(),
    yoloSetModel: vi.fn(),
    modelRemove: vi.fn(),
    datasetPreview: vi.fn(),
    trainStart: vi.fn(),
    trainStatus: vi.fn(),
    trainCancel: vi.fn(),
    onEngineMessage: vi.fn(),
  };
});

function panelProps(patch: Partial<YoloSettingsPanelProps> = {}): YoloSettingsPanelProps {
  return {
    marks: [],
    enabledMarks: [],
    refsDirtyRef: { current: false },
    setMarks: vi.fn(),
    toggleMark: vi.fn(),
    removeMark: vi.fn(),
    isEditMode: false,
    label: 'target',
    setLabelOverride: vi.fn(),
    markLabel: '',
    setMarkLabel: vi.fn(),
    setMarkClass: vi.fn(),
    adoptDets: vi.fn(),
    adoptableCount: 0,
    autoAdopt: false,
    setAutoAdopt: vi.fn(),
    conf: 0.25,
    setConf: vi.fn(),
    iou: 0.45,
    setIou: vi.fn(),
    imgsz: 640,
    setImgsz: vi.fn(),
    tile: false,
    setTile: vi.fn(),
    tileSize: 640,
    setTileSize: vi.fn(),
    search: 'region',
    setSearch: vi.fn(),
    roi: null,
    setRoi: vi.fn(),
    onStartRoi: vi.fn(),
    roiModeActive: false,
    modelInfo: null,
    modelBusy: false,
    running: false,
    modelType: '',
    modelDetail: null,
    onRefreshModels: vi.fn(),
    switchModel: vi.fn(() => Promise.resolve()),
    addModel: vi.fn(() => Promise.resolve()),
    deviceChip: null,
    modelNote: null,
    modelUnavailable: false,
    ready: true,
    status: null,
    installFromFile: vi.fn(() => Promise.resolve()),
    checkingComponent: false,
    installing: false,
    loading: false,
    progress: 0,
    stage: '',
    install: vi.fn(() => Promise.resolve()),
    error: null,
    refresh: vi.fn(() => Promise.resolve()),
    runtimeError: null,
    preview: null,
    previewDevice: '',
    toggleDetection: vi.fn(),
    ...patch,
  };
}

beforeEach(() => {
  vi.mocked(yoloModels).mockReset();
  vi.mocked(yoloModels).mockResolvedValue({
    models: ['yoloe-11s-seg.pt'],
    model: 'yoloe-11s-seg.pt',
    dir: 'D:/models',
    details: { 'yoloe-11s-seg.pt': { modelType: 'yoloe' } },
  });
});

describe('模式化 AI 设置面板', () => {
  it('detect 模式：隐藏示例区，显示固定类别模型卡（类别 chips + mAP），实时检测不依赖示例', () => {
    render(
      <YoloSettingsPanel
        {...panelProps({
          modelType: 'detect',
          modelInfo: { models: ['custom.pt'], model: 'custom.pt' },
          modelDetail: {
            modelType: 'detect',
            classes: ['按钮', '血条'],
            metrics: { mAP50: 0.82, mAP50_95: 0.55 },
          },
        })}
      />,
    );

    expect(screen.getByTestId('yolo-mode-chip')).toHaveTextContent('训练模型（detect）');
    expect(screen.queryByText('示例')).not.toBeInTheDocument();
    const card = screen.getByTestId('yolo-fixed-model-card');
    expect(card).toHaveTextContent('固定类别模型');
    expect(card).toHaveTextContent('custom.pt');
    expect(screen.getByTestId('yolo-fixed-classes')).toHaveTextContent('按钮');
    expect(screen.getByTestId('yolo-fixed-classes')).toHaveTextContent('血条');
    expect(screen.getByTestId('yolo-fixed-metrics')).toHaveTextContent('mAP50 0.820');
    expect(screen.getByText(/类别已固定在权重里，示例不参与/)).toBeInTheDocument();
    // 没有示例也能开始实时检测（训练模型不用示例）
    expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled();
  });

  it('yoloe 模式：保留示例区，模型卡是视觉提示（免训练）', () => {
    render(<YoloSettingsPanel {...panelProps({ modelType: 'yoloe' })} />);

    expect(screen.getByTestId('yolo-mode-chip')).toHaveTextContent('视觉提示（yoloe）');
    expect(screen.getByText('示例')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-visual-model')).toHaveTextContent('靠示例定义类别');
    // 视觉提示模式没有示例时不能开始检测
    expect(screen.getByTestId('yolo-detect-toggle')).toBeDisabled();
    expect(screen.queryByTestId('yolo-fixed-model-card')).not.toBeInTheDocument();
  });

  it('点「切换模型…」打开模型管理弹窗', async () => {
    const user = userEvent.setup();
    render(<YoloSettingsPanel {...panelProps({ modelType: 'yoloe' })} />);

    await user.click(screen.getByTestId('yolo-model-switch'));
    expect(await screen.findByTestId('model-selector-dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('model-selector-visual')).toBeInTheDocument();
  });
});
