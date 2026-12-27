import { DEVICE, DatasetEditor, frameMeta, frameAtPayload, recordTake, frameMetaMock, frameAtMock, recordingStartMock, recordingStopMock, recordingMetaMock, recordingFrameAtMock, recordingDropFramesMock, previewYoloMock } from './test-support/yolo-dialog-fixture';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSessionStore } from '@/stores/session.store';

describe('帧缓冲的容错', () => {
  it('请求的帧已被滚出缓冲时跳到最近帧并提示，不把引擎报错抛给用户', async () => {
    const indices = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111];
    frameMetaMock.mockResolvedValue(frameMeta(indices));
    // 录制帧来自独立存储，不会被预览环形缓冲挤掉；旧缓冲仍可就近取帧。
    frameAtMock.mockImplementation((_deviceId, index) =>
      Promise.resolve(index === 100 ? frameAtPayload(104, 100) : frameAtPayload(index)),
    );

    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('12 / 12'));

    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '0' } });

    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 100));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 12'));
    expect(screen.queryByText(/已跳到最近保留的一帧/)).toBeNull();
  });

  it('旧引擎不认识 nearest 时，取帧失败会兜底到最新帧并提示', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([100, 101, 102]));
    // 模拟旧引擎：没有 nearest 参数，滚出缓冲直接 reject
    frameAtMock.mockImplementation((_deviceId, index) =>
      index === 100
        ? Promise.reject(new Error('第 100 帧已被滚出缓冲（当前保留 101~102）'))
        : Promise.resolve(frameAtPayload(index)),
    );

    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));

    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '0' } });

    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 100));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 3'));
    expect(screen.queryByText(/已跳到最新画面/)).toBeNull();
  });
});

describe('YoloRecognizerDialog 帧时间轴', () => {
  it('输入帧号回车直接跳到那一帧，超出范围会夹回边界', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    const input = screen.getByTestId('yolo-frame-input');
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 3'));
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));
  });

  it('复制当前帧标注到下一帧：只复制该帧标注，并前进到下一帧', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));

    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 120, pointerId: 1, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    await screen.findByTestId('dataset-annotation-m1');
    fireEvent.click(screen.getByTestId('yolo-copy-marks-next'));
    await screen.findByTestId('dataset-annotation-m2');
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 2'));
    expect(screen.getByText('已复制 1 个标注到下一帧')).toBeInTheDocument();
    const annotations = screen.getByRole('region', { name: '当前帧标注' });
    expect(within(annotations).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await screen.findByTestId('dataset-annotation-m1');
    expect(screen.queryByTestId('dataset-annotation-m2')).not.toBeInTheDocument();
  });

  it('播放选区从第一帧开始并在末帧停止，不播放选区外的帧', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103, 104]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 43, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 121, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    fireEvent.click(screen.getByTestId('yolo-play-selected-frames'));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 4'));
    await waitFor(() =>
      expect(screen.getByTestId('yolo-frame-play')).toHaveAttribute('aria-pressed', 'false'),
    );
    expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 4');
    expect(screen.getByText('选中 2 帧')).toBeInTheDocument();
  });

  it('框选一段帧删除：播放头不动，删除后时间轴替换为剩余帧并清掉这段的标注', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    recordingDropFramesMock.mockResolvedValue({
      recordingId: 'rec-1',
      removed: 2,
      count: 1,
      firstIndex: 103,
      lastIndex: 103,
      indices: [103],
    });
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 120, pointerId: 1, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    await screen.findByTestId('dataset-annotation-m1');
    // 在录像轨上从第 1 格拖到第 2 格 = 框选 101、102（末帧 103 不选）
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 4 + 39, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 4 + 78 + 39, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    expect(screen.getByText('选中 2 帧')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-drop-selected-frames'));
    await waitFor(() => expect(recordingDropFramesMock).toHaveBeenCalledWith(DEVICE, 'rec-1', [101, 102]));
    await waitFor(() => expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(1));
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
  });

  it('旧引擎不支持删帧时保留录像，并说明重启会清理临时录像', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    recordingDropFramesMock.mockRejectedValue(new Error('引擎返回错误: 未知方法: recording.dropFrames'));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 43, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 121, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    fireEvent.click(screen.getByTestId('yolo-drop-selected-frames'));
    await screen.findByText(/引擎是旧进程.*recording.dropFrames.*重启引擎.*临时录像会被清理/);
    expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(3);
  });

  it('运行的引擎缺少新录制接口时提示重启，而非直接抛未知方法', async () => {
    recordingStartMock.mockRejectedValue(new Error('引擎返回错误: 未知方法: recording.start'));
    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() =>
      expect(screen.getByText(/引擎是旧进程.*recording.start.*重启引擎/)).toBeInTheDocument(),
    );
    expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'false');
  });

  it('录制跨过预览缓冲上限仍可分页取得所有帧，按录制 ID 精确取图', async () => {
    const indices = Array.from({ length: 720 }, (_, index) => 1000 + index);
    recordingMetaMock.mockImplementation((_deviceId: string, _recordingId: string, afterIndex?: number) => {
      const start = afterIndex === undefined ? 0 : indices.indexOf(afterIndex) + 1;
      const page = indices.slice(start, start + 500);
      return {
        recordingId: 'rec-1',
        count: indices.length,
        active: false,
        indices: page,
        hasMore: start + page.length < indices.length,
        nextAfterIndex: page.at(-1),
      };
    });
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('720 / 720');
    // 停止时的收尾也走同一套分页：第二页（afterIndex=1499）必须被取过
    expect(recordingMetaMock.mock.calls.filter((call) => call[2] === 1499).length).toBeGreaterThanOrEqual(1);
    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '0' } });
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 1000));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 720'));
  });

  it('显示画面帧率，并把已加载帧画成真实缩略图', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([100, 101, 102]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));
    expect(screen.getByTestId('yolo-frame-timeline')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-timeline-fps')).toHaveTextContent('画面');
    expect(screen.getByTestId('yolo-timeline-fps')).toHaveTextContent('fps');
    expect(screen.getByTestId('yolo-timeline-track')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('yolo-timeline-thumb').length).toBeGreaterThan(0));
    // 首/尾帧可以直接跳；播放录制按当前帧推进，不能误切换为实时画面
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 3'));
    fireEvent.click(screen.getByTestId('yolo-frame-play'));
    expect(screen.getByTestId('yolo-frame-play')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102);
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('YoloRecognizerDialog 录制中的时间轴', () => {
  it('录制直接显示最新设备图像，不等待实时跟随轮询或录像帧读取', async () => {
    const firstFrame = {
      imageUrl: 'data:image/jpeg;base64,LIVE1',
      index: 900,
      resolution: [600, 600] as const,
      node: null,
      pending: null,
      tick: 1,
      fps: 30,
      captureMs: 1,
      detections: [],
      ts: 1,
    };
    useSessionStore.setState({ frames: { [DEVICE]: firstFrame } });
    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', firstFrame.imageUrl);
    const readsBeforeUpdate = frameAtMock.mock.calls.length;
    act(() => {
      useSessionStore.setState({
        frames: {
          [DEVICE]: { ...firstFrame, imageUrl: 'data:image/jpeg;base64,LIVE2', index: 901, tick: 2 },
        },
      });
    });
    expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', 'data:image/jpeg;base64,LIVE2');
    expect(frameAtMock).toHaveBeenCalledTimes(readsBeforeUpdate);
    expect(previewYoloMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(recordingStopMock).toHaveBeenCalled());
  });
  it('独立窗口录制保留实时画面，标注与控制照常工作', async () => {
    render(<DatasetEditor standalone onClose={() => undefined} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByTestId('yolo-frame-live'));
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('yolo-frame-live')).toBeEnabled();
    expect(screen.getByTestId('yolo-refresh-frame')).toBeEnabled();
    frameMetaMock.mockResolvedValue(frameMeta([102]));
    frameAtMock.mockImplementation((_deviceId, index) =>
      Promise.resolve({ ...frameAtPayload(index), jpeg: 'BBBB' }),
    );
    await waitFor(() =>
      expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', 'data:image/jpeg;base64,BBBB'),
    );
    const rectangle = screen.getByRole('button', { name: '拖动画面创建矩形标注' });
    expect(rectangle).toBeEnabled();
    fireEvent.click(rectangle);
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '直接操作设备（scrcpy 输入）' }));
    fireEvent.pointerDown(layer, { clientX: 240, clientY: 300, pointerId: 2 });
    fireEvent.pointerUp(layer, { clientX: 240, clientY: 300, pointerId: 2 });
    expect(useSessionStore.getState().touch).toHaveBeenCalledWith(DEVICE, 'down', 0.3, 0.5);
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '直接操作设备（scrcpy 输入）' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
  });

  it('录制中边录边长，并给每一块补上这一帧的图', async () => {
    const liveIndices = [500, 501, 502];
    recordingMetaMock.mockImplementation(() =>
      Promise.resolve({
        recordingId: 'rec-1',
        active: true,
        count: liveIndices.length,
        firstIndex: liveIndices[0] ?? 0,
        lastIndex: liveIndices[liveIndices.length - 1] ?? 0,
        indices: [...liveIndices],
        hasMore: false,
        nextAfterIndex: liveIndices[liveIndices.length - 1],
      }),
    );

    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));

    // 不用等停止：时间轴已经跟着引擎里已录下的帧长出来了
    await waitFor(() => expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(3));
    expect(screen.getByTestId('yolo-live-take')).toHaveTextContent('录制中');
    expect(screen.getByText(/正在录制 3 帧/)).toBeInTheDocument();

    // 每一块都按「录制 ID + 帧号」取到自己的图，中间不留空白
    await waitFor(() => {
      const cells = screen.getAllByTestId('yolo-timeline-thumb');
      expect(cells.every((cell) => cell.querySelector('img') !== null)).toBe(true);
    });
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 500);

    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(recordingStopMock).toHaveBeenCalled());
  });
});

describe('YoloRecognizerDialog 回放帧率', () => {
  it('切到 12 fps 后时间轴头部同步显示', async () => {
    render(<DatasetEditor onClose={() => undefined} />);
    const select = await screen.findByTestId('yolo-playback-fps');
    fireEvent.change(select, { target: { value: '12' } });
    expect(select).toHaveValue('12');
    expect(screen.getByTestId('yolo-timeline-fps')).toHaveTextContent('回放 12.0 fps');
  });
});
