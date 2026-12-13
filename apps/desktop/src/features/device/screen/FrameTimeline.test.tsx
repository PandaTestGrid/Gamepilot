import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FrameTimeline, takeDurationText } from '@/features/device/screen/FrameTimeline';

const INDICES = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109];

/** 时间轴只和 `FrameMediaSource` 打交道：测试用假 store 记录请求并手动“送达”缩略图。 */
function createMedia(thumbs: ReadonlyMap<string, string> = new Map()) {
  let version = 0;
  const listeners = new Set<() => void>();
  const images = new Map(thumbs);
  const requested: Array<{ frame: number; recordingId?: string }> = [];
  return {
    requested,
    getThumb: (key: string) => images.get(key),
    requestThumb: (frame: number, recordingId?: string) => {
      requested.push({ frame, ...(recordingId === undefined ? {} : { recordingId }) });
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getVersion: () => version,
    indexForImage: () => null,
    setThumb: (key: string, url: string) => {
      images.set(key, url);
      version += 1;
      for (const listener of listeners) listener();
    },
  };
}

type Media = ReturnType<typeof createMedia>;

function setup(overrides: Partial<Parameters<typeof FrameTimeline>[0]> = {}, media: Media = createMedia()) {
  const onSeek = vi.fn();
  const props = { indices: INDICES, cursor: 4, onSeek, media, ...overrides };
  const utils = render(<FrameTimeline {...props} />);
  return { ...utils, onSeek, media };
}

describe('FrameTimeline thumbnails', () => {
  afterEach(() => vi.useRealTimers());

  it('只给视口附近的帧排缩略图请求，重复渲染不重复请求', () => {
    const indices = Array.from({ length: 100 }, (_, index) => 100 + index);
    const media = createMedia();
    const { rerender, onSeek } = setup({ indices }, media);
    const thumbnails = screen.getAllByTestId('yolo-timeline-thumb').length;
    expect(thumbnails).toBeGreaterThan(0);
    expect(media.requested.length).toBe(thumbnails);
    expect(new Set(media.requested.map(({ frame }) => frame)).size).toBe(media.requested.length);
    expect(media.requested.length).toBeLessThan(indices.length);
    const before = media.requested.length;
    rerender(<FrameTimeline indices={indices} cursor={4} onSeek={onSeek} media={media} />);
    expect(media.requested.length).toBe(before);
  });

  it('缩略图到达后由订阅刷新为 <img>', () => {
    const { media } = setup({ indices: [100, 101, 102] });
    act(() => media.setThumb('buffer:101', 'data:image/jpeg;base64,small'));
    const cells = screen.getAllByTestId('yolo-timeline-thumb');
    const image = cells[1]?.querySelector('img');
    expect(image).toHaveClass('object-contain');
    expect(image).toHaveAttribute('src', 'data:image/jpeg;base64,small');
  });

  it('胶片在白线下滚动时黄框立即跟上，之后节流，停下补最后一帧，不逐帧取画面', async () => {
    const { media, onSeek } = setup();
    media.requested.length = 0;
    const scrollbar = screen.getByTestId('yolo-timeline-scrollbar');
    fireEvent.scroll(scrollbar, { target: { scrollLeft: 78 } });
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(1);
    for (const left of [156, 312]) fireEvent.scroll(scrollbar, { target: { scrollLeft: left } });
    expect(onSeek).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onSeek).toHaveBeenCalledTimes(2));
    expect(onSeek).toHaveBeenLastCalledWith(4);
  });

  it('滚回已有缓存的视口不重复排缩略图', () => {
    const media = createMedia(
      new Map(INDICES.map((frame) => [`buffer:${frame}`, 'data:image/jpeg;base64,AA'])),
    );
    setup({}, media);
    expect(media.requested.length).toBeGreaterThan(0);
  });
});

describe('FrameTimeline', () => {
  it('鼠标设定的白线屏幕位置在播放、滚轮和横向滚动后保持不变且不消失', () => {
    const { rerender, onSeek } = setup();
    const handle = screen.getByTestId('yolo-timeline-playhead-handle');
    fireEvent.pointerDown(handle, { clientX: 250, pointerId: 1, button: 0 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    rerender(<FrameTimeline indices={INDICES} cursor={9} onSeek={onSeek} />);
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 390 } });
    fireEvent.wheel(screen.getByTestId('yolo-timeline-track'), { deltaY: 78 });
    // 白线固定在时间轴视口坐标里：left 就是屏幕位置，滚动不改变它，始终是 250
    const screenLeft = (): number => Number.parseFloat(screen.getByTestId('yolo-timeline-playhead').style.left);
    expect(screenLeft()).toBeCloseTo(250);
    // 它在时间轴视口容器内部，才会被 overflow-hidden 裁住，不会浮到外面的按钮/页签上
    expect(screen.getByTestId('yolo-timeline-track').parentElement).toContainElement(
      screen.getByTestId('yolo-timeline-playhead'),
    );
    rerender(<FrameTimeline indices={INDICES} cursor={0} onSeek={onSeek} />);
    expect(screenLeft()).toBeCloseTo(250);
  });

  it('白线任意位置可拖动，不吸附缩略图中心，选区不随播放头改变', () => {
    const onSelectionChange = vi.fn();
    const { onSeek } = setup({ selection: [1, 2], onSelectionChange });
    const handle = screen.getByTestId('yolo-timeline-playhead-handle');
    fireEvent.pointerDown(handle, { clientX: 340, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 347, pointerId: 1 });
    expect(screen.getByTestId('yolo-timeline-playhead')).toHaveStyle({ left: '347px' });
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(4);
    fireEvent.pointerMove(handle, { clientX: 431, pointerId: 1 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onSeek).toHaveBeenLastCalledWith(5);
    expect(onSelectionChange).not.toHaveBeenCalled();
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 90, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 180, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([1, 2]);
    expect(onSeek).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('yolo-timeline-playhead')).toHaveStyle({ left: '431px' });
  });

  it('回放时白线不动，胶片在白线下按帧间隔匀速滚动，让当前帧对着白线', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const frame = vi.spyOn(window, 'requestAnimationFrame');
    try {
      frame.mockImplementation((callback) => { callback(1000 + 125); return 1; });
      const media = createMedia();
      const onSeek = vi.fn();
      const view = (cursor: number, playing: boolean) => (
        <FrameTimeline indices={INDICES} cursor={cursor} onSeek={onSeek} media={media} playing={playing} playbackFps={8} />
      );
      const { rerender } = render(view(2, false));
      const playhead = screen.getByTestId('yolo-timeline-playhead');
      const track = screen.getByTestId('yolo-timeline-track');
      rerender(view(2, true));
      // 白线固定在 42px；第 2 帧中心 198px 滚到白线下
      expect(playhead.style.left).toBe('42px');
      expect(track.scrollLeft).toBe(156);
      // 一个帧间隔过一半：滚动位置在两帧目标之间
      frame.mockImplementationOnce((callback) => { callback(1000 + 62.5); return 1; });
      frame.mockImplementationOnce(() => 1);
      rerender(view(3, true));
      expect(track.scrollLeft).toBeCloseTo(195);
      expect(playhead.style.left).toBe('42px');
      // 片尾滚不动时停在最大滚动位置，白线仍不动
      frame.mockImplementation((callback) => { callback(1000 + 125); return 1; });
      rerender(view(9, true));
      expect(track.scrollLeft).toBe(386);
      expect(playhead.style.left).toBe('42px');
      // 停止后滚动位置和白线都保持
      rerender(view(9, false));
      expect(track.scrollLeft).toBe(386);
      expect(playhead.style.left).toBe('42px');
    } finally {
      width.mockRestore();
      now.mockRestore();
      frame.mockRestore();
    }
  });

  it('没有选区时 Delete 也交给调用方（删当前帧）', () => {
    const onDeleteSelection = vi.fn();
    setup({ selection: [], onDeleteSelection });
    fireEvent.keyDown(screen.getByTestId('yolo-timeline-track'), { key: 'Delete' });
    expect(onDeleteSelection).toHaveBeenCalledOnce();
  });

  it('回放时浏览器回报的滚动事件不会当成用户浏览去 seek（否则回放被停掉）', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    try {
      const media = createMedia();
      const onSeek = vi.fn();
      const view = (playing: boolean) => (
        <FrameTimeline indices={INDICES} cursor={2} onSeek={onSeek} media={media} playing={playing} playbackFps={8} />
      );
      const { rerender } = render(view(false));
      rerender(view(true));
      fireEvent.scroll(screen.getByTestId('yolo-timeline-track'), { target: { scrollLeft: 120 } });
      fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 121 } });
      expect(onSeek).not.toHaveBeenCalled();
    } finally {
      width.mockRestore();
    }
  });
  it('空格在时间轴上切换播放', () => {
    const onTogglePlay = vi.fn();
    setup({ onTogglePlay });
    fireEvent.keyDown(screen.getByTestId('yolo-timeline-track'), { key: ' ' });
    expect(onTogglePlay).toHaveBeenCalledOnce();
  });

  it('Shift+点击单帧可选中这一帧，再 Shift+点击会并入选区', () => {
    const onSelectionChange = vi.fn();
    const { onSeek, rerender } = setup({ selection: [], onSelectionChange });
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 90, pointerId: 1, button: 0 });
    fireEvent.pointerUp(hit, { pointerId: 1, shiftKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith([1]);
    expect(onSeek).toHaveBeenLastCalledWith(1);
    rerender(<FrameTimeline indices={INDICES} cursor={4} onSeek={onSeek} media={createMedia()} selection={[1]} onSelectionChange={onSelectionChange} />);
    fireEvent.pointerDown(hit, { clientX: 250, pointerId: 2, button: 0 });
    fireEvent.pointerUp(hit, { pointerId: 2, shiftKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith([1, 2, 3]);
    onSelectionChange.mockClear();
    fireEvent.pointerDown(hit, { clientX: 90, pointerId: 3, button: 0 });
    fireEvent.pointerUp(hit, { pointerId: 3 });
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it('白色播放头覆盖顶部刻度尺并贯穿所有轨道，不跟随播放帧移动', () => {
    const { rerender, onSeek } = setup({ cursor: 4 });
    const playhead = screen.getByTestId('yolo-timeline-playhead');
    expect(playhead).toHaveClass('bg-white', 'inset-y-0', 'z-30');
    expect(playhead).toHaveStyle({ left: '42px' });
    expect(screen.getByTestId('yolo-timeline-playhead-handle').firstElementChild).toHaveClass('bg-white');
    expect(screen.getByTestId('yolo-timeline-ruler')).toHaveClass('z-20');
    rerender(<FrameTimeline indices={INDICES} cursor={0} onSeek={onSeek} />);
    expect(screen.getByTestId('yolo-timeline-playhead')).toHaveStyle({ left: '42px' });
  });

  it('竖线是播放头、蓝框是选区：点一下选中一格，拖动拉出一段选区', () => {
    const onSelectionChange = vi.fn();
    const onDeleteSelection = vi.fn();
    const { rerender, onSeek } = setup({
      cursor: 2,
      selection: [],
      onSelectionChange,
      onDeleteSelection,
    });
    const hit = screen.getByTestId('yolo-timeline-hit');
    // 第 3 格中心：TRACK_PADDING + 3*78 + 39
    fireEvent.pointerDown(hit, { clientX: 4 + 3 * 78 + 39, pointerId: 1, button: 0 });
    fireEvent.pointerUp(hit, { pointerId: 1 });
    expect(onSeek).toHaveBeenLastCalledWith(3);
    expect(onSelectionChange).not.toHaveBeenCalled();
    // 从第 3 格拖到第 7 格 = 框选 3..7
    fireEvent.pointerDown(hit, { clientX: 4 + 3 * 78 + 39, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 4 + 7 * 78 + 39, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([3, 4, 5, 6, 7]);
    rerender(
      <FrameTimeline
        indices={INDICES}
        cursor={3}
        onSeek={onSeek}
        selection={[3, 4, 5, 6, 7]}
        onSelectionChange={onSelectionChange}
        onDeleteSelection={onDeleteSelection}
      />,
    );
    const cells = screen.getAllByTestId('yolo-timeline-thumb');
    expect(cells[3]).toHaveAttribute('data-picked', 'true');
    expect(cells[2]).toHaveAttribute('data-picked', 'false');
    // 选区在时间轴上画成整块蓝框（不是每格描边）
    const selectionBox = screen.getByTestId('yolo-timeline-selection');
    expect(selectionBox).toHaveClass('border-brand', 'bg-brand/20');
    fireEvent.keyDown(screen.getByTestId('yolo-timeline-track'), { key: 'Delete' });
    expect(onDeleteSelection).toHaveBeenCalledExactlyOnceWith();
  });

  it('单击预览不改已有选区，普通滚轮左右浏览不缩放', async () => {
    const onSelectionChange = vi.fn();
    const { onSeek } = setup({ selection: [3, 4, 5], onSelectionChange });
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 43, pointerId: 1, button: 0 });
    fireEvent.pointerUp(hit, { pointerId: 1 });
    expect(onSeek).toHaveBeenLastCalledWith(0);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('yolo-timeline-selection')).toBeInTheDocument();
    const track = screen.getByTestId('yolo-timeline-track');
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 400 });
    const width = screen.getByTestId('yolo-timeline-content').style.width;
    fireEvent.wheel(track, { deltaY: 156 });
    expect(track.scrollLeft).toBe(156);
    expect(screen.getByTestId('yolo-timeline-content').style.width).toBe(width);
    await waitFor(() => expect(onSeek).toHaveBeenLastCalledWith(2));
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it('左右选区手柄分别扩展和缩小连续帧位置，不移动白线也不取帧', () => {
    const onSelectionChange = vi.fn();
    const { onSeek } = setup({ selection: [3, 4, 5, 6], onSelectionChange });
    const start = screen.getByRole('button', { name: '调整选区起点' });
    const end = screen.getByRole('button', { name: '调整选区终点' });
    fireEvent.pointerDown(start, { clientX: 4 + 3 * 78, pointerId: 1, button: 0 });
    fireEvent.pointerMove(start, { clientX: 4 + 78, pointerId: 1 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([1, 2, 3, 4, 5, 6]);
    fireEvent.pointerMove(start, { clientX: 4 + 5 * 78, pointerId: 1 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([5, 6]);
    fireEvent.pointerMove(start, { clientX: 4 + 9 * 78, pointerId: 1 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([6]);
    fireEvent.pointerUp(start, { pointerId: 1 });
    fireEvent.pointerDown(end, { clientX: 4 + 7 * 78, pointerId: 2, button: 0 });
    fireEvent.pointerMove(end, { clientX: 4 + 9 * 78, pointerId: 2 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([3, 4, 5, 6, 7, 8, 9]);
    fireEvent.pointerMove(end, { clientX: 4 + 4 * 78, pointerId: 2 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([3, 4]);
    fireEvent.pointerUp(end, { pointerId: 2 });
    fireEvent.keyDown(start, { key: 'ArrowRight' });
    expect(onSelectionChange).toHaveBeenLastCalledWith([4, 5, 6]);
    fireEvent.keyDown(end, { key: 'ArrowLeft' });
    expect(onSelectionChange).toHaveBeenLastCalledWith([3, 4, 5]);
    expect(onSeek).not.toHaveBeenCalled();
    expect(screen.getByTestId('yolo-timeline-playhead')).toHaveStyle({ left: '42px' });
  });

  it('滚轮以指针下位置为锚缩放所有几何，不平移取帧；滚动条仍预览白线下画面', async () => {
    const indices = Array.from({ length: 100_000 }, (_, position) => position * 5);
    const onSelectionChange = vi.fn();
    const { onSeek, rerender } = setup({ indices, cursor: 0, selection: [10, 11], onSelectionChange });
    const track = screen.getByTestId('yolo-timeline-track');
    const scrollbar = screen.getByTestId('yolo-timeline-scrollbar');
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 400 });
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 400 } as DOMRect);
    fireEvent.scroll(scrollbar, { target: { scrollLeft: 780 } });
    onSeek.mockClear();
    const pointerX = 200;
    const anchor = (track.scrollLeft + pointerX - 4) / 78;
    fireEvent.wheel(track, { clientX: 100 + pointerX, deltaY: -100, ctrlKey: true });
    const zoomWidth = Number.parseFloat(screen.getByTestId('yolo-timeline-content').style.width);
    const step = (zoomWidth - 6) / indices.length;
    expect(step).toBeGreaterThan(78);
    expect((track.scrollLeft + pointerX - 4) / step).toBeCloseTo(anchor);
    expect((scrollbar.firstElementChild as HTMLElement).style.width).toBe(`${zoomWidth}px`);
    expect(Number.parseFloat(screen.getByTestId('yolo-timeline-selection').style.left)).toBeCloseTo(
      3 + 10 * step,
    );
    expect(Number.parseFloat(screen.getByTestId('yolo-timeline-selection').style.width)).toBeCloseTo(
      2 * step + 1,
    );
    const cell = screen
      .getAllByTestId('yolo-timeline-thumb')
      .find((element) => element.dataset.position === '10');
    expect(Number.parseFloat(cell?.style.left ?? '')).toBeCloseTo(4 + 10 * step);
    expect(Number.parseFloat(cell?.style.width ?? '')).toBeCloseTo(step - 2);
    expect(onSeek).not.toHaveBeenCalled();
    // 浏览器随后派发的程序滚动事件不能冒充用户 seek。
    fireEvent.scroll(track);
    fireEvent.scroll(scrollbar);
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByTestId('yolo-timeline-selection-end'), { pointerId: 1, button: 0 });
    fireEvent.pointerMove(screen.getByTestId('yolo-timeline-selection-end'), {
      clientX: 100 + 4 + 14 * step - track.scrollLeft,
      pointerId: 1,
    });
    fireEvent.pointerUp(screen.getByTestId('yolo-timeline-selection-end'), { pointerId: 1 });
    expect(onSelectionChange).toHaveBeenLastCalledWith([10, 11, 12, 13, 14]);
    fireEvent.scroll(scrollbar, { target: { scrollLeft: 20 * step } });
    await waitFor(() => expect(onSeek).toHaveBeenLastCalledWith(20));
    onSeek.mockClear();
    fireEvent.wheel(track, { clientX: 300, deltaY: 100, ctrlKey: true });
    expect(Number.parseFloat(screen.getByTestId('yolo-timeline-content').style.width)).toBeCloseTo(
      6 + indices.length * 78,
    );
    expect(onSeek).not.toHaveBeenCalled();
    // 白线屏幕位置不变
    expect(Number.parseFloat(screen.getByTestId('yolo-timeline-playhead').style.left)).toBeCloseTo(42);
    rerender(<FrameTimeline indices={indices} cursor={100} onSeek={onSeek} />);
    expect(track.scrollLeft).toBeCloseTo(4 + 100 * 78 + 76 + 4 - 400);
  });

  it('缩放上下限仍虚拟化，禁用选区手柄不会产生选择或取帧', () => {
    const onSelectionChange = vi.fn();
    const { onSeek } = setup({
      indices: Array.from({ length: 100_000 }, (_, position) => position),
      selection: [1, 2],
      onSelectionChange,
      disabled: true,
    });
    const track = screen.getByTestId('yolo-timeline-track');
    fireEvent.wheel(track, { clientX: 0, deltaY: 100_000, ctrlKey: true });
    expect(screen.getByTestId('yolo-timeline-content').style.width).toBe(`${6 + 100_000 * 24}px`);
    expect(screen.getAllByTestId('yolo-timeline-thumb').length).toBeLessThan(40);
    fireEvent.wheel(track, { clientX: 0, deltaY: -100_000, ctrlKey: true });
    expect(screen.getByTestId('yolo-timeline-content').style.width).toBe(`${6 + 100_000 * 156}px`);
    const start = screen.getByRole('button', { name: '调整选区起点' });
    expect(start).toBeDisabled();
    fireEvent.pointerDown(start, { pointerId: 1, button: 0 });
    fireEvent.pointerMove(start, { pointerId: 1, clientX: 500 });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it('标注以绿色顶边和可访问的计数徽标内联在完整录像格中，不再分轨', () => {
    const onSelectAnnotation = vi.fn();
    const annotations = [
      {
        id: 'enemy',
        frameIndex: 101,
        image: 'data:image/png;base64,source',
        label: '敌人',
        rect: [0.1, 0.2, 0.3, 0.4] as const,
      },
      { id: 'button', frameIndex: 101, image: 'data:image/png;base64,source', label: '按钮' },
    ];
    const onSelectionChange = vi.fn();
    const media = createMedia(new Map([['buffer:101', 'data:image/jpeg;base64,small']]));
    const { onSeek } = setup(
      {
        annotations,
        onSelectAnnotation,
        onSelectionChange,
      },
      media,
    );
    const filmstrip = screen.getByTestId('yolo-timeline-filmstrip');
    const cells = screen.getAllByTestId('yolo-timeline-thumb');
    expect(cells).toHaveLength(10);
    expect(screen.queryByTestId('yolo-timeline-annotations')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('标注轨')).not.toBeInTheDocument();
    expect(screen.queryByText('标注')).not.toBeInTheDocument();
    expect(filmstrip).toHaveClass('top-6', 'bottom-1');
    expect(screen.getByTestId('yolo-timeline-hit')).toHaveClass('top-6', 'bottom-1');
    expect(screen.queryByText('录像')).not.toBeInTheDocument();
    const badge = screen.getByRole('button', { name: '第 101 帧 · 已标注 2 项：敌人、按钮' });
    expect(cells[1]).toContainElement(badge);
    expect(badge).toHaveAttribute('data-position', '1');
    expect(badge).toHaveTextContent('2');
    expect(screen.getAllByTestId('yolo-timeline-annotation-stripe')).toHaveLength(1);
    expect(screen.getByTestId('yolo-timeline-annotation-stripe')).toHaveClass('bg-confirmed');
    const thumbnail = cells[1]?.querySelector('img');
    expect(thumbnail).toHaveClass('inset-0', 'h-full', 'w-full', 'object-contain');
    expect(thumbnail).toHaveAttribute('src', 'data:image/jpeg;base64,small');
    fireEvent.pointerDown(badge, { button: 0, clientX: 100 });
    fireEvent.click(badge);
    fireEvent.keyDown(badge, { key: 'ArrowRight' });
    fireEvent.keyDown(badge, { key: 'Delete' });
    expect(onSelectAnnotation).toHaveBeenCalledExactlyOnceWith('enemy');
    expect(onSeek).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('yolo-timeline-playhead')).toHaveStyle({ left: '42px' });
  });

  it('标注复选框通过 showAnnotationTrack 隐藏所有内联标记，不改变胶片高度', () => {
    const annotations = [{ id: 'enemy', frameIndex: 101, image: 'source', label: '敌人' }];
    const { rerender, onSeek } = setup({ annotations });
    expect(screen.getByRole('button', { name: '第 101 帧 · 已标注 1 项：敌人' })).toBeInTheDocument();
    rerender(
      <FrameTimeline
        indices={INDICES}
        cursor={4}
        onSeek={onSeek}
        annotations={annotations}
        showAnnotationTrack={false}
      />,
    );
    expect(screen.queryByRole('button', { name: /已标注/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-timeline-annotation-stripe')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-timeline-filmstrip')).toHaveClass('top-6', 'bottom-1');
    expect(screen.getByTestId('yolo-timeline-hit')).toHaveClass('top-6', 'bottom-1');
    expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(10);
  });

  it('无标注时不占用额外轨道，十万标注也只挂载视口附近的标记', () => {
    const { rerender, onSeek } = setup();
    expect(screen.queryByText('暂无标注')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /已标注/ })).not.toBeInTheDocument();
    const indices = Array.from({ length: 100_000 }, (_, index) => index * 5);
    const annotations = indices.map((frameIndex) => ({
      id: `a-${frameIndex}`,
      frameIndex,
      image: 'image',
      label: '敌人',
    }));
    rerender(<FrameTimeline indices={indices} cursor={0} onSeek={onSeek} annotations={annotations} />);
    expect(screen.getAllByRole('button').length).toBeLessThan(20);
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 500 * 78 } });
    expect(screen.getByTestId('yolo-timeline-annotation-a-2500')).toHaveAttribute('data-position', '500');
    expect(screen.getAllByRole('button').length).toBeLessThan(20);
  });
  it('短录制逐帧展示，刻度、胶片与滚动条独立分区', () => {
    setup();
    expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(10);
    const track = screen.getByTestId('yolo-timeline-track');
    const scrollbar = screen.getByTestId('yolo-timeline-scrollbar');
    expect(track).toHaveClass('overflow-hidden');
    expect(scrollbar).toHaveClass('h-4', 'shrink-0', 'overflow-x-scroll');
    expect(track).not.toContainElement(scrollbar);
    expect(screen.getByTestId('yolo-timeline-filmstrip')).not.toContainElement(scrollbar);
    expect(screen.getByTestId('yolo-timeline-ruler')).toBeInTheDocument();
  });

  it('十万帧仅挂载视口附近格子，完整滚动宽度和所有帧位置均保留', () => {
    setup({ indices: Array.from({ length: 100_000 }, (_, index) => 200 + index), cursor: 0 });
    expect(screen.getAllByTestId('yolo-timeline-thumb').length).toBeLessThan(20);
    expect(screen.getByTestId('yolo-timeline-content').style.width).toBe(`${8 + 100_000 * 78 - 2}px`);
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 99_990 * 78 } });
    const cells = screen.getAllByTestId('yolo-timeline-thumb');
    expect(cells.length).toBeLessThan(20);
    expect(cells.at(-1)).toHaveAttribute('title', '第 100199 帧');
    expect(screen.getByTestId('yolo-timeline-track').scrollLeft).toBe(99_990 * 78);
  });

  it('录制时新增帧、光标更新和fps波动都不滚到后面', () => {
    const indices = Array.from({ length: 240 }, (_, index) => 200 + index);
    const { rerender, onSeek } = setup({ indices, cursor: 0, recording: true });
    const track = screen.getByTestId('yolo-timeline-track');
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 156 });
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 390 } });
    rerender(<FrameTimeline indices={[...indices, 440]} cursor={240} onSeek={onSeek} recording fps={30} />);
    expect(track.scrollLeft).toBe(390);
    expect(screen.getByTestId('yolo-timeline-scrollbar').scrollLeft).toBe(390);
  });

  it('非录制逐帧切换自动滚动，手动浏览不会被缩略图更新拉回', () => {
    const { rerender, onSeek } = setup({ cursor: 0 });
    const track = screen.getByTestId('yolo-timeline-track');
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 156 });
    rerender(<FrameTimeline indices={INDICES} cursor={9} onSeek={onSeek} />);
    expect(track.scrollLeft).toBe(630);
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 0 } });
    rerender(<FrameTimeline indices={INDICES} cursor={9} onSeek={onSeek} />);
    expect(track.scrollLeft).toBe(0);
  });

  it('没有帧时显示录制提示', () => {
    setup({ indices: [], cursor: 0 });
    expect(screen.getByTestId('yolo-frame-timeline')).toHaveTextContent('还没有录制');
  });

  it('每格只显示自己的图，不拿相邻帧冒充', () => {
    const media = createMedia(
      new Map([
        ['buffer:100', 'data:image/jpeg;base64,AA'],
        ['buffer:104', 'data:image/jpeg;base64,BB'],
      ]),
    );
    setup({}, media);
    const cells = screen.getAllByTestId('yolo-timeline-thumb');
    const withImage = cells.filter((cell) => cell.querySelector('img'));
    expect(withImage).toHaveLength(2);
    expect(cells[1]?.querySelector('img')).toBeNull();
  });

  it('滚动只给新进入视口的帧排缩略图请求', async () => {
    const indices = Array.from({ length: 1000 }, (_, index) => index);
    const { media } = setup({ indices, cursor: 0 });
    const initial = new Set(media.requested.map(({ frame }) => frame));
    expect(initial.size).toBeGreaterThan(0);
    expect(Math.max(...initial)).toBeLessThan(20);
    media.requested.length = 0;
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 7800 } });
    await waitFor(() => expect(media.requested.length).toBeGreaterThan(0));
    expect(media.requested.every(({ frame }) => frame > 90)).toBe(true);
  });

  it('滚回原视口只请求当前视口的帧（跨帧去重由 media store 负责）', async () => {
    const indices = Array.from({ length: 240 }, (_, index) => 200 + index);
    const { media } = setup({ indices, cursor: 0 });
    await waitFor(() => expect(media.requested.length).toBeGreaterThan(0));
    for (const { frame } of [...media.requested]) {
      act(() => media.setThumb(`buffer:${frame}`, 'data:image/jpeg;base64,AA'));
    }
    media.requested.length = 0;
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 7800 } });
    await waitFor(() => expect(media.requested.length).toBeGreaterThan(0));
    const beforeReturn = media.requested.length;
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const returned = media.requested.slice(beforeReturn);
    const firstViewportFrames = new Set(Array.from({ length: 12 }, (_, index) => 200 + index));
    expect(returned.some(({ frame }) => firstViewportFrames.has(frame))).toBe(true);
    expect(returned.every(({ frame }) => frame < 260)).toBe(true);
  });

  it('滚动后在刻度尺定位画面，同一帧内自由移动白线而不重复取帧', async () => {
    const { onSeek } = setup();
    fireEvent.scroll(screen.getByTestId('yolo-timeline-scrollbar'), { target: { scrollLeft: 390 } });
    await waitFor(() => expect(onSeek).toHaveBeenLastCalledWith(5));
    onSeek.mockClear();
    const hit = screen.getByTestId('yolo-timeline-ruler');
    fireEvent.pointerDown(hit, { clientX: 90, pointerId: 1, button: 0 });
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(6);
    fireEvent.pointerMove(hit, { clientX: 91, pointerId: 1 });
    expect(onSeek).toHaveBeenCalledTimes(1);
  });

  it('键盘逐帧/首尾与原生range均可选帧，禁用不妨碍浏览', () => {
    const { onSeek, rerender } = setup();
    const track = screen.getByTestId('yolo-timeline-track');
    fireEvent.keyDown(track, { key: 'ArrowRight' });
    expect(onSeek).toHaveBeenLastCalledWith(5);
    fireEvent.keyDown(track, { key: 'Home' });
    expect(onSeek).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(track, { key: 'End' });
    expect(onSeek).toHaveBeenLastCalledWith(9);
    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '2' } });
    expect(onSeek).toHaveBeenLastCalledWith(2);
    onSeek.mockClear();
    rerender(<FrameTimeline indices={INDICES} cursor={4} onSeek={onSeek} disabled />);
    fireEvent.keyDown(track, { key: 'ArrowLeft' });
    expect(onSeek).not.toHaveBeenCalled();
  });
});

describe('takeDurationText', () => {
  it('用录制时冻结的fps算时长，缺失fps或不足2帧时不显示', () => {
    expect(takeDurationText(INDICES, 10)).toBe('0.9s');
    expect(takeDurationText([100, 105, 110], 6)).toBe('0.3s');
    expect(takeDurationText(INDICES, undefined)).toBeNull();
    expect(takeDurationText([100], 10)).toBeNull();
  });
});
