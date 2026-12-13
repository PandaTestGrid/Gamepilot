/**
 * 模式化 AI 设置面板：fixed（训练模型，类别固定）与 prompt（视觉提示，靠示例）两套交互。
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YoloSettingsPanel, type YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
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
    trainCurrent: vi.fn().mockResolvedValue(null),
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
    modelRegistered: true,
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
    details: { 'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] } },
  });
});

describe('模式化 AI 设置面板', () => {
  it('fixed 模式：类别来自模型权重，不用示例也能开始实时检测', () => {
    render(
      <YoloSettingsPanel
        {...panelProps({
          modelType: 'fixed',
          modelInfo: { models: ['custom.pt'], model: 'custom.pt' },
          modelDetail: {
            registered: true,
            modelType: 'fixed',
            classes: ['按钮', '血条'],
            metrics: { mAP50: 0.82, mAP50_95: 0.55 },
          },
        })}
      />,
    );

    expect(screen.getByTestId('yolo-current-model')).toHaveTextContent('custom.pt');
    expect(screen.getByTestId('yolo-class-select')).toHaveTextContent('按钮');
    expect(screen.getByTestId('yolo-class-select')).toHaveTextContent('血条');
    // 训练模型的类别固定在权重里：没有示例也能开始实时检测
    expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled();
  });

  it('单帧入口不要求录像，空类别禁止检测', async () => {
    const change = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<YoloSettingsPanel {...panelProps({ modelType: 'fixed', detectionSource: 'video', videoDetectionAvailable: true, onDetectionSourceChange: change, detectionClasses: ['按钮'] })} />);
    expect(screen.queryByRole('button', { name: '录像播放' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '单帧检测' }));
    expect(change).toHaveBeenCalledWith('video');
    expect(screen.getByRole('button', { name: '检测当前帧' })).toBeEnabled();
    rerender(<YoloSettingsPanel {...panelProps({ modelType: 'fixed', detectionSource: 'video', videoDetectionAvailable: true, detectionClasses: [] })} />);
    expect(screen.getByRole('button', { name: '检测当前帧' })).toBeDisabled();
  });

  it('prompt 模式：靠示例定义类别，没有示例不能开始检测', () => {
    render(
      <YoloSettingsPanel
        {...panelProps({
          modelType: 'prompt',
          modelInfo: { models: ['yoloe-11s-seg.pt'], model: 'yoloe-11s-seg.pt' },
        })}
      />,
    );

    expect(screen.getByTestId('yolo-current-model')).toHaveTextContent('yoloe-11s-seg.pt');
    expect(screen.queryByTestId('yolo-class-select')).not.toBeInTheDocument();
    expect(screen.getByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
    expect(screen.getByTestId('yolo-detect-toggle')).toBeDisabled();
  });

  it('未登记模型：显示未登记状态，检测禁用且不退化成视觉提示 UI', () => {
    render(
      <YoloSettingsPanel
        {...panelProps({
          modelType: '',
          modelRegistered: false,
          modelInfo: { models: ['unknown.pt'], model: 'unknown.pt' },
        })}
      />,
    );

    expect(screen.getByTestId('yolo-model-unregistered')).toHaveTextContent('未登记');
    expect(screen.getByTestId('yolo-model-unregistered-panel')).toHaveTextContent('模型未登记');
    expect(screen.getByTestId('yolo-detect-toggle')).toBeDisabled();
    expect(screen.getByTestId('yolo-detect-toggle')).toHaveAttribute('title', '模型未登记');
    expect(screen.queryByTestId('yolo-label')).not.toBeInTheDocument();
    expect(screen.queryByRole('listbox', { name: '标注类别' })).not.toBeInTheDocument();
  });

  it('点「切换模型…」打开模型管理弹窗', async () => {
    const user = userEvent.setup();
    render(<YoloSettingsPanel {...panelProps({ modelType: 'prompt' })} />);

    await user.click(screen.getByTestId('yolo-model-switch'));
    expect(await screen.findByTestId('model-selector-dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('model-selector-visual')).toBeInTheDocument();
  });
});

