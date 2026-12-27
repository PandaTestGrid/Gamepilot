import { DEVICE, DatasetEditor, drawAnnotation, openDetails, addMarkClass, drawSample, detail, frameMeta, frameAtPayload, recordTake, transportRpcMock, detailMock, frameMetaMock, recordingStartMock, recordingFrameAtMock, yoloSetModelMock, yoloModelsMock, yoloStatusMock, previewYoloMock, assistAnnotateMock } from './test-support/yolo-dialog-fixture';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { YoloRecognizerDialog } from '@/features/device/yolo/YoloRecognizerDialog';
import { useSessionStore } from '@/stores/session.store';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import type { FrameAtPayload, YoloPreviewPayload } from '@/lib/rpc';

describe('实时检测的停止与跟随', () => {
  it('检测中调整置信度不重启检测、不叠加并发请求，新阈值用于后续预览', async () => {
    const result = {
      dets: [{ class: '样本', conf: 0.9, bbox: [10, 10, 30, 30] }],
      ms: 12,
      inferMs: 8,
      queueMs: 0,
      device: 'cuda',
      width: 100,
      height: 100,
    };
    let release: (() => void) | undefined;
    previewYoloMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(result);
        }),
    );
    previewYoloMock.mockResolvedValue(result);
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample(1, { x: 200, y: 150 }, { x: 400, y: 300 });
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(screen.getByTestId('yolo-detect-toggle')).toHaveTextContent('停止检测'));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalledTimes(1));
    // 上一次预览还没回来：连续拖滑块不能再发新请求（引擎会排队直到超时）
    for (const value of ['0.25', '0.2', '0.14']) {
      fireEvent.change(screen.getByRole('slider', { name: '置信度阈值' }), { target: { value } });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(previewYoloMock).toHaveBeenCalledTimes(1);
    release?.();
    await waitFor(() =>
      expect(previewYoloMock).toHaveBeenLastCalledWith(DEVICE, expect.objectContaining({ conf: 0.14 })),
    );
    expect(screen.getByTestId('yolo-detect-toggle')).toHaveTextContent('停止检测');
  });

  it('停止检测保留上次结果，重启检测清理统计并使用当前设备帧', async () => {
    previewYoloMock.mockResolvedValue({ dets: [{ class: '目标', conf: 0.9, bbox: [10, 10, 30, 30] }],
      ms: 12, inferMs: 8, queueMs: 0, device: 'cuda', width: 100, height: 100 });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample();
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(screen.getByText('1 个目标')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(screen.getByText('1 个目标')).toHaveAttribute('title', expect.stringContaining('上次检测')));
    previewYoloMock.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    expect(screen.queryByText('1 个目标')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-frame-live')).not.toBeInTheDocument();
  });
});

describe('YoloRecognizerDialog 手动 ROI', () => {
  /** 在 ROI 模式下拖一个框：不做成示例，只当搜索区域。 */
  async function drawRoi(): Promise<void> {
    openDetails('检测参数');
    openDetails('高级参数');
    fireEvent.click(await screen.findByTestId('yolo-roi-mark'));
    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 7 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 7 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 7 });
  }

  it('标注画面不再叠加教学提示，侧栏说明改为悬停', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByText('拖动框住目标 → 生成示例')).toBeNull();
    expect(screen.queryByText('每个框可单独设类别；同图可多类')).toBeNull();
    expect(screen.getByText('高级参数', { selector: 'summary' })).toBeInTheDocument();
    // 检测参数与高级参数默认展开
    expect(screen.getByText('高级参数').closest('details')).toHaveAttribute('open');
    expect(screen.getByText('检测参数', { selector: 'summary' }).closest('details')).toHaveAttribute('open');
    expect(screen.getAllByText('类别')[0]).toBeEnabled();
  });

  it('ROI 模式下拖框只设搜索区域，不会生成示例框', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    await drawRoi();

    // 示例仍然是 0 个；ROI 已经出现（面板给出「已设置 ROI」+ 清除入口）
    expect(screen.queryAllByTestId(/^yolo-mark-toggle-/)).toHaveLength(0);
    expect(await screen.findByTestId('yolo-roi-area')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-roi-clear')).toBeInTheDocument();
    // 框完自动回标注模式（否则按钮会一直停在“在画面上拖框…”）
    expect(screen.getByTestId('yolo-roi-mark')).toHaveAttribute('aria-pressed', 'false');
  });

  it('设置面板里有「标记 ROI」按钮，点了切到 ROI 模式；设好后显示矢量示意', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    openDetails('检测参数');
    openDetails('高级参数');
    // 未设置：空态示意 + 按钮文案是「标记 ROI」
    expect(screen.getByTestId('yolo-roi-preview')).toBeInTheDocument();
    expect(screen.queryByTestId('yolo-roi-area')).toBeNull();
    const mark = screen.getByTestId('yolo-roi-mark');
    expect(mark).toHaveTextContent('标记 ROI');
    fireEvent.click(mark);
    expect(screen.getByTestId('yolo-roi-mark')).toHaveAttribute('aria-pressed', 'true');

    // 拖完：示意里出现蓝块，按钮改成「重画 ROI」
    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 3 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    const area = await screen.findByTestId('yolo-roi-area');
    expect(area.style.left).toBe('25%');
    expect(area.style.top).toBe('25%');
    expect(area.style.width).toBe('25%');
    expect(area.style.height).toBe('25%');
    expect(screen.getByTestId('yolo-roi-mark')).toHaveTextContent('重画 ROI');
  });

  it('新建时保存把 ROI 写进 spec（归一化 [x,y,w,h]）', async () => {
    const create = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    // 先标一个示例（保存的前提），再切到 ROI 模式拖搜索区域
    await screen.findByTestId('yolo-draw-layer');
    await drawSample(1, { x: 40, y: 40 }, { x: 120, y: 120 });
    await drawRoi();

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    const spec = create.mock.calls[0]?.[2] as { roi?: number[] } | undefined;
    // 800x600 的画面从 (200,150) 拖到 (400,300) → x/y/w/h 都是 0.25
    expect(spec?.roi?.[0]).toBeCloseTo(0.25);
    expect(spec?.roi?.[1]).toBeCloseTo(0.25);
    expect(spec?.roi?.[2]).toBeCloseTo(0.25);
    expect(spec?.roi?.[3]).toBeCloseTo(0.25);
  });

  it('编辑模式载入已有 ROI，点清除后保存传 null（引擎据此删掉旧区域）', async () => {
    detailMock.mockResolvedValue(detail({ roi: [0.1, 0.2, 0.3, 0.4] }));
    const update = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>, newLabel?: string) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);

    // 识别器原本是全屏搜索：ROI 不再显示为可用区域；先切回默认区域才管理 ROI。
    expect(await screen.findByText('全屏搜索')).toBeInTheDocument();
    expect(screen.queryByTestId('yolo-roi-clear')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-roi-use'));
    fireEvent.click(screen.getByTestId('yolo-roi-clear'));
    expect(screen.queryByText(/已设置 ROI/)).not.toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    const spec = update.mock.calls[0]?.[2] as { roi?: unknown } | undefined;
    expect(spec?.roi).toBeNull();
  });
});

describe('detect（训练模型）模式', () => {
  it('识别器不能录制训练录像；视频检测在没有录像时不可用', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample();
    expect(screen.queryByTestId('yolo-record')).not.toBeInTheDocument();
    const video = screen.queryByRole('button', { name: '录像播放' });
    if (video) expect(video).toBeDisabled();
    expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled();
    expect(recordingFrameAtMock).not.toHaveBeenCalled();
    expect(recordingStartMock).not.toHaveBeenCalled();
  });

  it('训练模型识别无需参考样本，使用模型类别且不切换运行模型', async () => {
    yoloStatusMock.mockResolvedValue({ component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true } });
    yoloModelsMock.mockResolvedValue({ models: ['custom.pt', 'yoloe-11s-seg.pt'], model: 'custom.pt', dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮', '血条'] },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      } });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled());
    expect(screen.queryByRole('button', { name: '添加类别' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-sample-capture-toggle')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalled());
    const payload = previewYoloMock.mock.calls[0]?.[1] as YoloPreviewPayload;
    expect(payload).not.toHaveProperty('targetImage');
    expect(payload.examples ?? []).toHaveLength(0);
    expect(payload.classes).toEqual(['按钮', '血条']);
    expect(payload.freeze).toBe(false);
    expect(recordingFrameAtMock).not.toHaveBeenCalled();
    expect(yoloSetModelMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
  });
  it('固定类别识别器可自定义名称，并把勾选的多个类别一起保存', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt'],
      model: 'custom.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮', '血条', '骑马'] },
      },
    });
    const create = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);

    await waitFor(() => expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled());
    // 名字不再只能是类别名：可以改成「动物」这种目标名
    fireEvent.change(screen.getByTestId('yolo-label'), { target: { value: '动物' } });
    // 取消一个类别：只保存剩下的两个
    fireEvent.click(screen.getByRole('checkbox', { name: '骑马' }));

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[1]).toBe('动物');
    const spec = create.mock.calls[0]?.[2] as { classes: string[]; examples: unknown[] };
    expect(spec.classes).toEqual(['按钮', '血条']);
    expect(spec.examples).toEqual([]);
  });

  it('编辑固定类别识别器时恢复它保存的类别勾选', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt'],
      model: 'custom.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮', '血条', '骑马'] },
      },
    });
    detailMock.mockResolvedValue(detail({ classes: ['血条'] }));
    const update = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>, newLabel?: string) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: '血条' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '按钮' })).not.toBeChecked();

    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const spec = update.mock.calls[0]?.[2] as { classes: string[] } | undefined;
    expect(spec?.classes).toEqual(['血条']);
  });

  it('标注ai_2时不混入全局固定模型骑马类，预览仅显示当前样本类别', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'prompt', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt', 'yoloe-11s-seg.pt'],
      model: 'yoloe-11s-seg.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['骑马'] },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      },
    });
    previewYoloMock.mockResolvedValue({
      dets: [
        { class: '骑马', conf: 0.99, bbox: [10, 10, 30, 30] },
        { class: 'ai_2', conf: 0.9, bbox: [50, 50, 90, 90] },
      ],
      ms: 12,
      inferMs: 8,
      queueMs: 0,
      device: 'cuda',
      width: 100,
      height: 100,
    });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    addMarkClass('ai_2');
    await drawSample(1, { x: 200, y: 150 }, { x: 400, y: 300 });
    await screen.findByTestId('yolo-mark-toggle-m1');
    fireEvent.click(screen.getByRole('button', { name: '开始检测' }));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalled());
    const payload = previewYoloMock.mock.calls[0]?.[1] as YoloPreviewPayload;
    expect(payload).toEqual(
      expect.objectContaining({
        assistModel: 'yoloe-11s-seg.pt',
        freeze: false,
        examples: [
          expect.objectContaining({
            label: 'ai_2',
            image: expect.stringMatching(/^data:image\//) as unknown,
          }),
        ],
      }),
    );
    expect(payload.classes ?? []).not.toContain('骑马');
    expect(payload).not.toHaveProperty('targetImage');
    expect(yoloSetModelMock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByText(/1 个目标/).length).toBeGreaterThan(0));
    expect(screen.queryByText('骑马')).not.toBeInTheDocument();
    expect(screen.queryByText(/2 个目标/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '停止检测' }));
  });
  it('录像标注开始后可停止，晚到的当前帧响应不继续处理后续帧', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    const first = { ...frameAtPayload(101), jpeg: 'FIRST' };
    let resolveFrame!: (value: FrameAtPayload) => void;
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation(1, { x: 200, y: 120 }, { x: 300, y: 220 });
    await screen.findByTestId('dataset-annotation-m1');
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    recordingFrameAtMock.mockClear();
    recordingFrameAtMock.mockImplementationOnce(
      () =>
        new Promise<FrameAtPayload>((resolve) => {
          resolveFrame = resolve;
        }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    fireEvent.click(screen.getByRole('button', { name: '开始标注' }));
    await screen.findByRole('button', { name: '停止标注' });
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    fireEvent.click(screen.getByRole('button', { name: '停止标注' }));
    expect(screen.getByRole('button', { name: '开始标注' })).toBeEnabled();
    resolveFrame(first);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    expect(recordingFrameAtMock).toHaveBeenCalledTimes(1);
    expect(previewYoloMock).not.toHaveBeenCalled();
  });
  it('独立YOLOE逐帧标注录像，自动下一个直接采纳每帧图像与类别，不切运行模型', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102]));
    recordingFrameAtMock.mockImplementation((_device: string, _recording: string, index: number) =>
      Promise.resolve({ ...frameAtPayload(index), jpeg: `REC${index}` }),
    );
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn().mockResolvedValue(true);
    useSessionStore.setState({ createYoloRecognizer: create });
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt', 'yoloe-11s-seg.pt'],
      model: 'custom.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮'] },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      },
    });
    assistAnnotateMock.mockImplementation((payload: { targetId: string }) =>
      Promise.resolve({
        dets: [{ class: '按钮', conf: 0.9, bbox: [50, 50, 90, 90] }],
        ms: 3,
        inferMs: 2,
        queueMs: 0,
        device: 'cuda',
        width: 100,
        height: 100,
        targetId: payload.targetId,
      }),
    );
    render(<DatasetEditor onSaveDataset={saveDataset} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-class-select')).not.toBeInTheDocument();
    expect(screen.queryByText('样本归属识别器')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '按钮' })).not.toBeInTheDocument();
    // YOLOE 辅助标注入口只在 AI 对话里，不占右栏类别。
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    // 批量标到末帧需要显式勾选「自动下一个」。
    fireEvent.click(screen.getByRole('checkbox', { name: '自动下一个' }));
    expect(screen.getByRole('button', { name: '开始标注' })).toBeInTheDocument();
    // 面板关掉再改类别：两处类别列表同时展开会有两个「添加类别」。
    fireEvent.click(screen.getByRole('button', { name: '关闭 AI 标注对话' }));
    expect(screen.queryByText('检测参数', { selector: 'summary' })).not.toBeInTheDocument();
    expect(screen.queryByText('模型与环境', { selector: 'summary' })).not.toBeInTheDocument();
    await recordTake();
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102));

    addMarkClass('按钮');
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation(1, { x: 200, y: 120 }, { x: 300, y: 220 });
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '开始标注' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() =>
      expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', 'data:image/jpeg;base64,REC101'),
    );
    assistAnnotateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '开始标注' }));
    await waitFor(() =>
      expect(assistAnnotateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          assistModel: 'yoloe-11s-seg.pt',
          targetImage: expect.any(String) as unknown,
          targetId: expect.any(String) as unknown,
        }),
      ),
    );
    expect(yoloSetModelMock).not.toHaveBeenCalled();
    // 勾了「自动下一个」：逐帧直接采纳为标注，不再产生待审核候选。
    await waitFor(() => expect(assistAnnotateMock).toHaveBeenCalledTimes(2));
    expect(previewYoloMock).not.toHaveBeenCalled();
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101);
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102);
    const targets = assistAnnotateMock.mock.calls.map((call) => (call[0] as { targetImage: string }).targetImage);
    expect(targets).toEqual(['data:image/jpeg;base64,REC101', 'data:image/jpeg;base64,REC102']);
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    // 直接采纳的标注落在各自那一帧上，切回第一帧可见
    expect(await screen.findByTestId('dataset-annotation-m2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /采纳全部/ })).not.toBeInTheDocument();

    expect(screen.getByTestId('dataset-annotation-m2')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '突出已标注帧' })).toBeChecked();
    expect(screen.queryByTestId('yolo-timeline-annotations')).not.toBeInTheDocument();
    await screen.findByTestId('yolo-timeline-annotation-m2');
    expect(screen.getByTestId('yolo-timeline-annotation-m2')).toHaveAttribute('data-position', '0');
    expect(screen.getByTestId('yolo-timeline-annotation-m2')).toHaveAccessibleName(/按钮/);
    const frameCount = screen.getAllByTestId('yolo-timeline-thumb').length;
    fireEvent.click(screen.getByRole('checkbox', { name: '突出已标注帧' }));
    expect(screen.queryByTestId('yolo-timeline-annotation-m2')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(frameCount);
    expect(screen.getByRole('button', { name: '保存数据集' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '保存数据集' }));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    const saved = saveDataset.mock.calls[0]?.[0] as ExampleMark[];
    expect(saved).toHaveLength(3);
    expect(saved.every(mark => mark.sample === false && mark.label === '按钮')).toBe(true);
    expect(saved.slice(1).map(mark => mark.image)).toEqual(['data:image/jpeg;base64,REC101', 'data:image/jpeg;base64,REC102']);
    expect(create).not.toHaveBeenCalled();
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.save')).toBe(false);
  });
});
