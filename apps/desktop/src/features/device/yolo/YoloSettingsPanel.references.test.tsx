import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  YoloSettingsPanel,
  type YoloSettingsMark,
  type YoloSettingsPanelProps,
} from '@/features/device/yolo/YoloSettingsPanel';

function props(patch: Partial<YoloSettingsPanelProps> = {}): YoloSettingsPanelProps {
  return {
    annotationMode: true,
    marks: [],
    enabledMarks: [],
    refsDirtyRef: { current: false },
    setMarks: vi.fn(),
    toggleMark: vi.fn(),
    removeMark: vi.fn(),
    isEditMode: false,
    label: '目标',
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
    switchModel: vi.fn(async () => {}),
    addModel: vi.fn(async () => {}),
    deviceChip: null,
    modelNote: null,
    modelUnavailable: false,
    ready: true,
    status: null,
    installFromFile: vi.fn(async () => {}),
    checkingComponent: false,
    installing: false,
    loading: false,
    progress: 0,
    stage: '',
    install: vi.fn(async () => {}),
    error: null,
    refresh: vi.fn(async () => {}),
    runtimeError: null,
    preview: null,
    previewDevice: '',
    toggleDetection: vi.fn(),
    modelType: 'prompt',
    modelRegistered: true,
    modelDetail: null,
    onRefreshModels: vi.fn(),
    assistModel: 'yoloe.pt',
    ...patch,
  };
}
const mark = (id: string, sample: boolean): YoloSettingsMark => ({
  id,
  sample,
  label: '目标',
  enabled: true,
  color: '#ff0000',
  image: 'frame.png',
  width: 100,
  height: 100,
  rect: [0, 0, 0.2, 0.2],
});

describe('样本和标注由绘制用途控制', () => {
  it('样本类别也能连同样本一起删', () => {
    const sample = mark('s', true);
    const other = { ...mark('o', true), label: '其他' };
    const p = props({ marks: [sample, other] });
    render(<YoloSettingsPanel {...p} />);
    fireEvent.click(screen.getByRole('button', { name: '删除类别 目标' }));
    expect(p.setMarks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认删除类别 目标' }));
    expect(p.setMarks).toHaveBeenCalled();
    const calls = (p.setMarks as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const updater = calls[0]?.[0] as (marks: YoloSettingsMark[]) => YoloSettingsMark[];
    expect(updater([sample, other])).toEqual([other]);
  });

  it('识别素材只有样本，旧标注不展示也不转换为参考样本', () => {
    const p = props({ marks: [mark('s', true), mark('a', false)] });
    render(<YoloSettingsPanel {...p} />);
    expect(screen.getByRole('tabpanel', { name: '样本' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: /标注数据集/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-annotation-box-a')).not.toBeInTheDocument();
    expect(p.setMarks).not.toHaveBeenCalled();
  });

  it('训练标注不使参考检测可用，有效文字样本可以独立检测', () => {
    const p = props({ marks: [mark('a', false)], enabledMarks: [mark('a', false)] });
    const { rerender } = render(<YoloSettingsPanel {...p} />);
    expect(screen.getByTestId('yolo-detect-toggle')).toBeDisabled();
    rerender(<YoloSettingsPanel {...p} textPrompts={[{ label: '目标', text: ' ' }]} />);
    expect(screen.getByTestId('yolo-detect-toggle')).toBeDisabled();
    rerender(<YoloSettingsPanel {...p} textPrompts={[{ label: '目标', text: '红色头盔' }]} />);
    expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled();
  });

  it('类别只来自样本：训练标注的类别名不会变成空类别文件夹', () => {
    const annotation = { ...mark('a', false), label: '样本' };
    const sample = { ...mark('s', true), label: '对话' };
    render(<YoloSettingsPanel {...props({ marks: [annotation, sample], label: '对话' })} />);
    const classes = screen.getByRole('listbox', { name: '标注类别' });
    expect(within(classes).getByRole('option', { name: '对话' })).toBeInTheDocument();
    expect(within(classes).queryByRole('option', { name: '样本' })).not.toBeInTheDocument();
  });

  it('识别器名本身不是类别：没有样本挂着它时不显示空文件夹', () => {
    const sample = { ...mark('s', true), label: '对话' };
    render(<YoloSettingsPanel {...props({ marks: [sample], label: '样本' })} />);
    const classes = screen.getByRole('listbox', { name: '标注类别' });
    expect(within(classes).getByRole('option', { name: '对话' })).toBeInTheDocument();
    expect(within(classes).queryByRole('option', { name: '样本' })).not.toBeInTheDocument();
    expect(within(classes).getAllByRole('option')).toHaveLength(1);
  });
});
