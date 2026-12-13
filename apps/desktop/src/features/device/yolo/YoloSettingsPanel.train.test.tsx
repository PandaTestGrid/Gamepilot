/**
 * AI 设置面板的工作台入口：只保留一个「工作台」按钮（数据集 / 训练 / 评估 / 模型都在里面）。
 *
 * 单独一个测试文件（不动已有的 YoloRecognizerDialog 用例），只守入口按钮与打开行为。
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YoloSettingsPanel, type YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { datasetPreview, onEngineMessage, yoloModels } from '@/lib/rpc';

vi.mock('@/lib/rpc', () => ({
  datasetPreview: vi.fn(),
  trainStart: vi.fn(),
  trainCurrent: vi.fn().mockResolvedValue(null),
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
    modelRegistered: true,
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

describe('AI 编辑器领域边界', () => {
  it('识别器只提供样本和检测，不提供标注或训练工作台', () => {
    render(<YoloSettingsPanel {...panelProps({ annotationMode: true })} />);
    expect(screen.queryByTestId('ai-workspace-open')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-train-start')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-panel-tab-labels')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-detect-toggle')).toBeInTheDocument();
  });
  it('数据集只提供标注工具，训练使用当前快照', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(PREVIEW);
    const user = userEvent.setup();
    const marks = [{ id: 'a', sample: false, label: '目标', enabled: true, color: '#f00', image: 'f.png', width: 10, height: 10, rect: [0, 0, 1, 1] as const }];
    render(<YoloSettingsPanel {...panelProps({ editorMode: 'dataset', annotationMode: true, marks })} />);
    expect(screen.queryByTestId('yolo-detect-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-current-model')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel', { name: '样本' })).not.toBeInTheDocument();
    // YOLOE 辅助标注入口在 AI 对话里，不占右栏类别。
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
    await user.click(screen.getByTestId('yolo-train-start'));
    expect(await screen.findByTestId('ai-workspace')).toBeInTheDocument();
    await waitFor(() => expect(datasetPreview).toHaveBeenCalledWith(expect.objectContaining({
      annotationSnapshot: {
        images: ['f.png'], annotations: [{ imageId: 0, label: '目标', rect: [0, 0, 1, 1], width: 10, height: 10 }],
      },
    })));
  });
  it('训练入口把录像来源作为与 images 等长的 imageSources 一起传给训练工作台', async () => {
    vi.mocked(datasetPreview).mockResolvedValue(PREVIEW);
    const user = userEvent.setup();
    const mark = { sample: false, label: '目标', enabled: true, color: '#f00', width: 10, height: 10, rect: [0, 0, 1, 1] as const };
    const marks = [
      { ...mark, id: 'a', image: 'f.png', recordingId: 'rec-1', frameIndex: 5 },
      { ...mark, id: 'b', image: 'g.png' },
    ];
    render(<YoloSettingsPanel {...panelProps({ editorMode: 'dataset', annotationMode: true, marks })} />);
    await user.click(screen.getByTestId('yolo-train-start'));
    await screen.findByTestId('ai-workspace');
    await waitFor(() => expect(datasetPreview).toHaveBeenCalledWith(expect.objectContaining({
      annotationSnapshot: {
        images: ['f.png', 'g.png'],
        annotations: [
          { imageId: 0, label: '目标', rect: [0, 0, 1, 1], width: 10, height: 10 },
          { imageId: 1, label: '目标', rect: [0, 0, 1, 1], width: 10, height: 10 },
        ],
      },
      imageSources: [{ recordingId: 'rec-1', frameIndex: 5 }, null],
    })));
  });
  it('空数据集不能训练', () => {
    render(<YoloSettingsPanel {...panelProps({ editorMode: 'dataset' })} />);
    expect(screen.getByTestId('yolo-train-start')).toBeDisabled();
  });
});

