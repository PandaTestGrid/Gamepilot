/**
 * 「模型与环境」里的训练模型入口：点开按需加载的 TrainDialog。
 *
 * 单独一个测试文件（不动已有的 YoloRecognizerDialog 用例），只守入口按钮与打开行为。
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YoloSettingsPanel, type YoloSettingsPanelProps } from '@/features/device/YoloSettingsPanel';
import { datasetPreview, onEngineMessage, yoloModels } from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  datasetPreview: vi.fn(),
  trainStart: vi.fn(),
  trainStatus: vi.fn(),
  trainCancel: vi.fn(),
  yoloModels: vi.fn(),
  yoloSetModel: vi.fn(),
  onEngineMessage: vi.fn(),
}));

const PREVIEW = {
  root: 'D:/ws/甲',
  workflows: [],
  classes: [],
  totalImages: 0,
  totalBoxes: 0,
  orphanImages: 0,
  warnings: [],
  blockers: ['还没有 AI 识别器示例'],
  ready: false,
};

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
    ready: false,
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
  vi.mocked(datasetPreview).mockReset();
  vi.mocked(onEngineMessage).mockReset();
  vi.mocked(onEngineMessage).mockResolvedValue(() => undefined);
  vi.mocked(yoloModels).mockReset();
  vi.mocked(yoloModels).mockResolvedValue({ models: [], model: '', dir: '', details: {} });
});

describe('AI 设置面板的工作台/训练入口', () => {
  it('「训练模型…」打开 AI 工作台的训练 Tab', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(PREVIEW);
    const user = userEvent.setup();
    render(<YoloSettingsPanel {...panelProps()} />);

    const openButton = screen.getByTestId('yolo-train-open');
    expect(openButton).not.toBeDisabled();
    expect(openButton).toHaveTextContent('训练模型…');

    await user.click(openButton);
    expect(await screen.findByTestId('ai-workspace')).toBeInTheDocument();
    expect(await screen.findByTestId('ws-training')).toBeInTheDocument();
  });

  it('「AI 工作台…」打开工作台的数据集 Tab，可关闭', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(PREVIEW);
    const user = userEvent.setup();
    render(<YoloSettingsPanel {...panelProps()} />);

    await user.click(screen.getByTestId('ai-workspace-open'));
    expect(await screen.findByTestId('ai-workspace')).toBeInTheDocument();
    expect(await screen.findByTestId('ws-dataset')).toBeInTheDocument();
    await user.click(screen.getByTestId('ai-workspace-close'));
    expect(screen.queryByTestId('ai-workspace')).not.toBeInTheDocument();
  });

  it('检测运行中入口禁用（避免训练时抢占引擎）', () => {
    render(<YoloSettingsPanel {...panelProps({ running: true })} />);
    expect(screen.getByTestId('yolo-train-open')).toBeDisabled();
    expect(screen.getByTestId('ai-workspace-open')).toBeDisabled();
  });
});
