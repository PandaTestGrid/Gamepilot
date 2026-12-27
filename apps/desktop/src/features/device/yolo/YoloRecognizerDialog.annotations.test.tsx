import { DEVICE, DatasetEditor, drawAnnotation, addMarkClass, drawSample, detail, transportRpcMock, detailMock, recordingFrameAtMock, yoloModelsMock, previewYoloMock, assistAnnotateMock } from './test-support/yolo-dialog-fixture';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YoloRecognizerDialog } from '@/features/device/yolo/YoloRecognizerDialog';
import { useSessionStore } from '@/stores/session.store';
import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';

describe('一图多类标注', () => {
  it('同一画面两个框分别设类别，保存时 examples 各带自己的 label', async () => {
    const create = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    // 类别 enemy：先加类别再画框
    addMarkClass('enemy');
    await drawSample(1);
    // 类别 hero：新画的框用当前类别
    addMarkClass('hero');
    await drawSample(2);
    expect(await screen.findByRole('option', { name: 'hero' })).toHaveAttribute('aria-selected', 'true');

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    const spec = create.mock.calls[0]?.[2] as
      { examples: { label: string }[]; splitByClass: boolean } | undefined;
    expect(spec?.examples.map((item) => item.label)).toEqual(['enemy', 'hero']);
    expect(spec?.splitByClass).toBeUndefined();
  });

  it('识别器改名只更新仍等于旧名的框，单独类别不被洗掉', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    await drawSample(1);
    addMarkClass('hero');
    await drawSample(2, { x: 500, y: 350 }, { x: 650, y: 450 });

    // 识别器名原来是默认名：改名后 m1 的类别跟着改，hero 类别的 m2 保留
    fireEvent.change(screen.getByTestId('yolo-label'), { target: { value: 'renamed' } });
    expect(screen.getByRole('option', { name: 'renamed' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开类别 renamed' }));
    expect(screen.getByTestId('yolo-mark-toggle-m1')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-mark-toggle-m2')).toBeInTheDocument();
  });
});

describe('参考样本与训练标注的独立保存', () => {
  it('持续样本与连续矩形分别通过识别器和数据集入口保存，互不混入', async () => {
    const create = vi.fn().mockResolvedValue(true);
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ createYoloRecognizer: create });
    const { unmount } = render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    const layer = await screen.findByTestId('yolo-draw-layer');
    const toggle = screen.getByTestId('yolo-sample-capture-toggle');
    fireEvent.click(toggle);
    for (const pointerId of [1, 2]) {
      fireEvent.pointerDown(layer, { clientX: 80 * pointerId, clientY: 60, pointerId, button: 0 });
      fireEvent.pointerMove(layer, { clientX: 80 * pointerId + 80, clientY: 120, pointerId });
      fireEvent.pointerUp(layer, { clientX: 80 * pointerId + 80, clientY: 120, pointerId });
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('yolo-mark-m' + pointerId)).toHaveClass('border-dashed');
    }
    expect(screen.queryByRole('button', { name: '拖动画面创建矩形标注' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect((create.mock.calls[0]?.[2] as { examples: unknown[] }).examples).toHaveLength(2);
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.save')).toBe(false);
    unmount();
    render(<DatasetEditor onSaveDataset={saveDataset} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByTestId('yolo-sample-capture-toggle')).not.toBeInTheDocument();
    await drawAnnotation(1);
    await drawAnnotation(2);
    for (const id of ['m1', 'm2']) {
      expect(screen.getByTestId('dataset-annotation-' + id)).toBeInTheDocument();
      expect(screen.getByTestId('yolo-mark-' + id)).not.toHaveClass('border-dashed');
    }
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    expect((saveDataset.mock.calls[0]?.[0] as ExampleMark[]).every(mark => mark.sample === false)).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('资源缩略图只在左侧，右侧当前帧列表可选中、改类别、隐藏和逐项删除标注', async () => {
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    render(<DatasetEditor onSaveDataset={saveDataset} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    for (const pointerId of [1, 2]) {
      fireEvent.pointerDown(layer, { clientX: 400, clientY: 300, pointerId, button: 0 });
      fireEvent.pointerMove(layer, { clientX: 560, clientY: 420, pointerId });
      fireEvent.pointerUp(layer, { clientX: 560, clientY: 420, pointerId });
    }
    const resources = screen.getByLabelText('资源库', { selector: 'aside' });
    const annotations = screen.getByRole('region', { name: '当前帧标注' });
    // 资源库默认是名称列表（图片预览要手动切换）；同一帧的框归成一组。
    expect(within(resources).getAllByRole('button', { name: /^(图片|帧) \d+$/, hidden: true })).toHaveLength(1);
    expect(resources.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByTestId('yolo-settings')).not.toContainElement(resources);
    expect(within(annotations).getAllByRole('listitem')).toHaveLength(2);
    expect(annotations.querySelector('img')).toBeNull();
    expect(screen.queryByTestId('yolo-annotation-image')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清空标注' })).not.toBeInTheDocument();

    // 选中行：画布框高亮 + 浮动编辑器
    fireEvent.click(screen.getByRole('button', { name: '选择并编辑已有标注框' }));
    fireEvent.click(screen.getByTestId('yolo-mark-m1'));
    const region = (): HTMLElement => screen.getByRole('region', { name: '当前帧标注' });
    expect(within(region()).getByRole('button', { name: '选择标注 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: '标注编辑器' })).toBeVisible();
    fireEvent.click(within(region()).getByRole('button', { name: '选择标注 2' }));
    expect(within(region()).getByRole('button', { name: '选择标注 2' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(region()).getByRole('button', { name: '隐藏标注 2' }));
    expect(within(region()).getByRole('button', { name: '显示标注 2' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('yolo-mark-m2')).not.toBeInTheDocument();
    expect(screen.getByTestId('dataset-annotation-m2')).toBeVisible();
    fireEvent.click(within(region()).getByRole('button', { name: '显示标注 2' }));
    expect(screen.getByTestId('yolo-mark-m2')).toBeVisible();

    fireEvent.click(within(region()).getByRole('button', { name: '删除标注 1' }));
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    expect(screen.getByTestId('dataset-annotation-m2')).toBeVisible();
    fireEvent.click(within(region()).getByRole('button', { name: '删除标注 1' }));
    // 最后一个框删掉后类别里没有内容，当前帧标注区随之消失。
    expect(screen.queryByRole('region', { name: '当前帧标注' })).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^yolo-mark-toggle-/)).toHaveLength(0);
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    expect(saveDataset.mock.calls[0]?.[0]).toEqual([]);
  });

  it('模型训练里本地 YOLOE 能对当前帧做一次检测', async () => {
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    const annotation: ExampleMark = {
      id: 'm-frame',
      rect: [0.1, 0.1, 0.2, 0.2],
      label: '按钮',
      enabled: true,
      color: '#4ade80',
      image: 'data:image/jpeg;base64,AAAA',
      width: 100,
      height: 100,
      sample: false,
      recordingId: 'rec-1',
      frameIndex: 10,
    };
    assistAnnotateMock.mockImplementation((payload: { targetId: string }) =>
      Promise.resolve({
        dets: [{ class: '按钮', conf: 0.9, bbox: [10, 10, 30, 30] }],
        ms: 3,
        inferMs: 2,
        queueMs: 0,
        device: 'cuda',
        width: 100,
        height: 100,
        targetId: payload.targetId,
      }),
    );
    render(<DatasetEditor initialDatasetMarks={[annotation]} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    // 等模型列表 RPC 回来，辅助模型才会被选中
    await waitFor(() => expect(yoloModelsMock).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    const detect = await screen.findByTestId('vision-yoloe-detect');
    expect(detect).toBeEnabled();
    fireEvent.click(detect);
    await waitFor(() =>
      expect(assistAnnotateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          assistModel: 'yoloe-11s-seg.pt',
          targetImage: 'data:image/jpeg;base64,AAAA',
        }),
      ),
    );
    // 数据标注的 YOLOE 检测不走运行时 recognizer.preview 通道
    expect(previewYoloMock).not.toHaveBeenCalled();
    // 检测完要有可见反馈：面板里的「N 个目标 · Xms」
    expect(await screen.findByText(/个目标 · \d+ms/)).toBeVisible();
  });

  it('没有模板时实时检测按钮直接禁用，不用点了才报错', async () => {
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const detect = await screen.findByTestId('vision-yoloe-detect');
    expect(detect).toBeDisabled();
    await waitFor(() => expect(detect).toHaveAttribute('title', '请启用样本类别或添加文字提示'));
    expect(screen.getByText('请启用样本类别或添加文字提示')).toBeVisible();
  });

  it('识别器不加载训练标注；训练 RPC 失败不阻止保存参考样本', async () => {
    detailMock.mockResolvedValue(detail({ textPrompts: [{ label: '按钮', text: '蓝色按钮' }] }));
    transportRpcMock.mockRejectedValue(new Error('标注加载失败，请重试'));
    const update = vi.fn().mockResolvedValue(true);
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);
    await screen.findByTestId('yolo-mark-toggle-e0');
    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.load' || call[0] === 'recognizer.annotations.save')).toBe(false);
  });

  it('数据集载入既有标注后继续编辑，保存完整数据而不请求识别器详情', async () => {
    const initialDatasetMarks: ExampleMark[] = [{
      id: 'existing', rect: [0.1, 0.1, 0.2, 0.2], label: '原有类别', enabled: true,
      color: '#4ade80', image: 'data:image/jpeg;base64,AAAA', width: 100, height: 100,
      sample: false,
    }];
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn().mockResolvedValue(true);
    const update = vi.fn().mockResolvedValue(true);
    useSessionStore.setState({ createYoloRecognizer: create, updateYoloRecognizer: update });
    render(<DatasetEditor initialDatasetMarks={initialDatasetMarks} onSaveDataset={saveDataset} />);
    expect(await screen.findByTestId('dataset-annotation-existing')).toBeInTheDocument();
    addMarkClass('追加类别');
    await drawAnnotation();
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    const saved = saveDataset.mock.calls[0]?.[0] as ExampleMark[];
    expect(saved.map(mark => mark.label)).toEqual(['原有类别', '追加类别']);
    expect(saved.every(mark => mark.sample === false)).toBe(true);
    expect(initialDatasetMarks).toHaveLength(1);
    expect(detailMock).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('数据集保存失败保留编辑内容并可重试，不创建或改名识别器', async () => {
    const saveDataset = vi.fn().mockRejectedValueOnce(new Error('训练标注写入失败')).mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue(true);
    const create = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    useSessionStore.setState({ updateYoloRecognizer: update, createYoloRecognizer: create });
    render(<DatasetEditor onSaveDataset={saveDataset} onClose={onClose} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation();
    fireEvent.click(screen.getByTestId('yolo-save'));
    await screen.findByText(/保存失败：训练标注写入失败/);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(2));
    expect(saveDataset.mock.calls[0]?.[0]).toEqual(saveDataset.mock.calls[1]?.[0]);
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('纯手动标注只保存训练数据，不创建识别器，也不要求参考样本', async () => {
    const create = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<DatasetEditor onClose={onClose} onSaveDataset={saveDataset} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    expect(await screen.findByTestId('dataset-annotation-m1')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '当前帧标注' })).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByLabelText('资源库', { selector: 'aside' })).getByRole('button', { name: '图片 1', hidden: true })).toBeInTheDocument();
    // 标注数据集页签只有「开始训练」和保存，没有检测入口
    expect(screen.queryByTestId('yolo-detect-toggle')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-train-start')).toBeEnabled();
    expect(screen.getByTestId('yolo-save')).toBeEnabled();
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    expect(create).not.toHaveBeenCalled();
    const saved = saveDataset.mock.calls[0]?.[0] as ExampleMark[];
    expect(saved).toHaveLength(1);
    expect(saved[0]?.sample).toBe(false);
    expect(saved[0]?.image).toMatch(/^data:image\//);
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.save')).toBe(false);
  });
});

describe('引擎决定检测参数放在 AI 标注对话框里，不塞进右栏类别', () => {
  const KEY = 'gamepilot.vision-batch.v1';
  afterEach(() => localStorage.removeItem(KEY));

  it('切到本地 YOLOE：对话框里能直接框模板、选类别、调参数，右栏类别不动', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.getByRole('tabpanel', { name: '标注数据集' })).toBeVisible();
    expect(screen.getByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const pane = await screen.findByTestId('vision-yoloe-pane');
    // 模板入口与类别文件夹
    expect(within(pane).getByTestId('vision-yoloe-sample-capture')).toBeInTheDocument();
    expect(within(pane).getByRole('listbox', { name: '模板类别' })).toBeInTheDocument();
    // 检测参数也在同一块
    expect(within(pane).getByRole('slider', { name: '置信度阈值' })).toBeVisible();
    // 右栏类别列表仍然在，且没有被替换
    expect(screen.getByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
  });

  it('本地 YOLOE：框选样本后画出的框是模板样本', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    const toggle = await screen.findByTestId('vision-yoloe-sample-capture');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    // 框选样本模式下直接拖框（不用再点「矩形」，点它会退出样本模式）
    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 3, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    const pane = screen.getByTestId('vision-yoloe-pane');
    // 结束框选后可看到模板数：样本进了模板区，训练标注列表里没有它
    fireEvent.click(within(pane).getByTestId('vision-yoloe-sample-capture'));
    expect(within(pane).getByText('1 个模板样本')).toBeVisible();
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
  });

  it('本地 YOLOE 预热：加载中显示状态并禁用开始标注，完成后消失', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    let finishWarm!: () => void;
    transportRpcMock.mockImplementation((method: string) => {
      if (method === 'yolo.assist.warmup') {
        return new Promise((resolve) => {
          finishWarm = () => resolve({ model: 'yoloe-11s-seg.pt', device: 'cuda' });
        });
      }
      return Promise.resolve(method === 'recognizer.annotations.load' ? { annotations: [] } : {});
    });
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const warm = await screen.findByTestId('vision-yoloe-warm');
    expect(warm).toHaveTextContent('正在加载 YOLOE 模型');
    expect(screen.getByTestId('vision-yoloe-start')).toBeDisabled();

    act(() => finishWarm());
    await waitFor(() => expect(screen.queryByTestId('vision-yoloe-warm')).not.toBeInTheDocument());
  });

  it('本地 YOLOE 预热失败：显示具体原因', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    transportRpcMock.mockImplementation((method: string) =>
      method === 'yolo.assist.warmup'
        ? Promise.reject(new Error('CUDA error: unknown error'))
        : Promise.resolve(method === 'recognizer.annotations.load' ? { annotations: [] } : {}),
    );
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const warm = await screen.findByTestId('vision-yoloe-warm');
    expect(warm).toHaveAttribute('role', 'alert');
    expect(warm).toHaveTextContent('模型加载失败：CUDA error: unknown error');
  });

  it('视觉模型：对话框里没有 YOLOE 模板区', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'vision' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    await screen.findByRole('textbox', { name: 'AI 标注要求' });
    expect(screen.queryByTestId('vision-yoloe-pane')).not.toBeInTheDocument();
  });

  it('切换录像帧后模板样本仍在模板区', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    const take: RecordingTake = {
      id: 'take-1',
      recordingId: 'rec-1',
      label: '录制 1',
      indices: [10, 20],
      createdAt: 1,
    };
    render(<DatasetEditor initialDatasetRecordings={[take]} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const pane = await screen.findByTestId('vision-yoloe-pane');
    fireEvent.click(within(pane).getByTestId('vision-yoloe-sample-capture'));
    const layer = screen.getByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 5, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 5 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 5 });
    fireEvent.click(within(pane).getByTestId('vision-yoloe-sample-capture'));
    expect(within(pane).getByText('1 个模板样本')).toBeVisible();
    fireEvent.click(screen.getByTestId('yolo-frame-next'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalled());
    expect(within(pane).getByText('1 个模板样本')).toBeVisible();
  });
});
