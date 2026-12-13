import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { RecordingHud } from '@/layout/recording/RecordingHud';
import { useDemoRecorderStore } from '@/stores/demoRecorder.store';
import { useDemoReplayStore } from '@/stores/demoReplay.store';
import { useDemoReviewStore } from '@/stores/demoReview.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

beforeEach(() => {
  useDemoRecorderStore.setState({
    running: false,
    paused: false,
    resetting: false,
    count: 0,
    trail: [],
    lastAction: '',
    dir: null,
    error: null,
  });
  useDemoReplayStore.setState({ replaying: false, paused: false, error: null, trail: [], playedSamples: 0 });
  useDemoReviewStore.setState({ open: false });
  useKeyboardMapStore.setState({ pressedKeys: [], vector: { dx: 0, dy: 0 } });
});

it('没在录制时不显示', () => {
  render(<RecordingHud />);
  expect(screen.queryByTestId('recording-hud')).toBeNull();
});

it('录制中显示轨迹和当前按键', () => {
  useDemoRecorderStore.setState({
    running: true,
    count: 3,
    trail: [
      { dx: 0, dy: -1, yaw: 0 },
      { dx: 0, dy: -1, yaw: 0 },
    ],
  });
  useKeyboardMapStore.setState({ pressedKeys: ['j'], vector: { dx: 0, dy: -1 } });
  render(<RecordingHud />);
  expect(screen.getByTestId('recording-hud')).toBeTruthy();
  expect(screen.getByText('录制 3')).toBeTruthy();
  expect(screen.getByText('摇杆')).toBeTruthy();
  expect(screen.getByText('j')).toBeTruthy();
});

it('没有任何输入时提示无按键', () => {
  useDemoRecorderStore.setState({ running: true, count: 0 });
  render(<RecordingHud />);
  expect(screen.getByText('无按键')).toBeTruthy();
});

it('显示重置、回放及停止，回放与暂停仍共用按钮', () => {
  useDemoRecorderStore.setState({ running: true, count: 1, paused: false });
  render(<RecordingHud />);
  expect(screen.getByRole('button', { name: '重置' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '回放' })).toBeInTheDocument();
  expect(screen.getByTestId('recording-hud-stop')).toHaveTextContent('停止');
  expect(screen.queryByTestId('recording-hud-pause')).toBeNull();
});

it('录制中禁用重置和回放，停止后两者恢复可用且重置不删除录制', () => {
  useDemoRecorderStore.setState({ running: true, count: 3, trail: [{ dx: 1, dy: 0 }] });
  const resetRecording = vi.spyOn(useDemoRecorderStore.getState(), 'reset');
  const resetReplay = vi.spyOn(useDemoReplayStore.getState(), 'resetReplay');
  render(<RecordingHud />);
  expect(screen.getByRole('button', { name: '重置' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '回放' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '停止' }));
  expect(screen.getByRole('button', { name: '重置' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '回放' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '重置' }));
  expect(resetReplay).toHaveBeenCalledOnce();
  expect(resetRecording).not.toHaveBeenCalled();
  expect(useDemoRecorderStore.getState().count).toBe(3);
  expect(screen.getByRole('button', { name: '回放' })).toBeEnabled();
  resetRecording.mockRestore();
  resetReplay.mockRestore();
});

it('最小化收起内容，关闭即停止录制', () => {
  useDemoRecorderStore.setState({ running: true, count: 2 });
  render(<RecordingHud />);
  expect(screen.getByTestId('recording-hud-reset')).toBeTruthy();
  fireEvent.click(screen.getByTestId('recording-hud-collapse'));
  expect(screen.queryByTestId('recording-hud-reset')).toBeNull();
  expect(screen.getByTestId('recording-hud-expand')).toBeTruthy();
  fireEvent.click(screen.getByTestId('recording-hud-close'));
  expect(screen.queryByTestId('recording-hud')).toBeNull();
});

function renderBoundedHud() {
  useDemoRecorderStore.setState({ running: true, count: 1 });
  render(
    <div data-testid="host">
      <RecordingHud />
    </div>,
  );
  const hud = screen.getByTestId('recording-hud');
  const host = screen.getByTestId('host');
  Object.defineProperties(host, {
    clientWidth: { configurable: true, value: 500 },
    clientHeight: { configurable: true, value: 400 },
  });
  Object.defineProperties(hud, {
    offsetWidth: { configurable: true, value: 144 },
    offsetHeight: { configurable: true, value: 160 },
  });
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 100, 500, 400));
  vi.spyOn(hud, 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 150, 144, 160));
  return { hud, host };
}

it('拖动用画面区域局部坐标，开始拖动不跳位置', () => {
  const { hud } = renderBoundedHud();
  fireEvent.pointerDown(hud, { pointerId: 1, clientX: 410, clientY: 160 });
  expect(hud).toHaveStyle({ left: '100px', top: '50px' });
  fireEvent.pointerMove(hud, { pointerId: 1, clientX: 490, clientY: 210 });
  expect(hud).toHaveStyle({ left: '180px', top: '100px' });
  fireEvent.pointerUp(hud, { pointerId: 1 });
  fireEvent.pointerMove(hud, { pointerId: 1, clientX: 800, clientY: 500 });
  expect(hud).toHaveStyle({ left: '180px', top: '100px' });
});

it('向四边拖动不会越出画面容器，不使用整个应用窗口边界', () => {
  const { hud } = renderBoundedHud();
  fireEvent.pointerDown(hud, { pointerId: 1, clientX: 410, clientY: 160 });
  fireEvent.pointerMove(hud, { pointerId: 1, clientX: 2000, clientY: 1500 });
  expect(hud).toHaveStyle({ left: '356px', top: '240px' });
  fireEvent.pointerMove(hud, { pointerId: 1, clientX: -500, clientY: -500 });
  expect(hud).toHaveStyle({ left: '0px', top: '0px' });
});

it('画面区域缩小时把已拖动的小窗收回边界', () => {
  let resize: ResizeObserverCallback = () => undefined;
  const OriginalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      resize = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  try {
    const { hud, host } = renderBoundedHud();
    fireEvent.pointerDown(hud, { pointerId: 1, clientX: 410, clientY: 160 });
    fireEvent.pointerMove(hud, { pointerId: 1, clientX: 2000, clientY: 1500 });
    Object.defineProperties(host, {
      clientWidth: { value: 250 },
      clientHeight: { value: 200 },
    });
    act(() => resize([], {} as ResizeObserver));
    expect(hud).toHaveStyle({ left: '106px', top: '40px' });
  } finally {
    globalThis.ResizeObserver = OriginalObserver;
  }
});

it('靠边拖动不采用随剩余空间收缩的自动宽度，标题与按钮不折行', () => {
  const { hud } = renderBoundedHud();
  expect(hud).toHaveClass('w-[156px]', 'shrink-0');
  expect(screen.getByText('录制 1').parentElement).toHaveClass('whitespace-nowrap');
  fireEvent.click(screen.getByTestId('recording-hud-collapse'));
  expect(hud).toHaveClass('w-[108px]');
  expect(screen.getByTestId('recording-hud-expand')).toHaveClass('shrink-0');
  expect(screen.getByTestId('recording-hud-close')).toHaveClass('shrink-0');
});

it('收起后拖到右下角再展开，在绘制前收回画面内', () => {
  const { hud } = renderBoundedHud();
  fireEvent.click(screen.getByTestId('recording-hud-collapse'));
  Object.defineProperties(hud, {
    offsetWidth: { configurable: true, value: 108 },
    offsetHeight: { configurable: true, value: 28 },
  });
  fireEvent.pointerDown(hud, { pointerId: 1, clientX: 410, clientY: 160 });
  fireEvent.pointerMove(hud, { pointerId: 1, clientX: 2000, clientY: 1500 });
  fireEvent.pointerUp(hud, { pointerId: 1 });
  expect(hud).toHaveStyle({ left: '392px', top: '372px' });
  Object.defineProperties(hud, {
    offsetWidth: { configurable: true, value: 156 },
    offsetHeight: { configurable: true, value: 160 },
  });
  fireEvent.click(screen.getByTestId('recording-hud-expand'));
  expect(hud).toHaveStyle({ left: '344px', top: '240px' });
});

it('取消指针后不再跟随鼠标移动', () => {
  const { hud } = renderBoundedHud();
  fireEvent.pointerDown(hud, { pointerId: 1, clientX: 410, clientY: 160 });
  fireEvent.pointerCancel(hud, { pointerId: 1 });
  fireEvent.pointerMove(hud, { pointerId: 1, clientX: 490, clientY: 210 });
  expect(hud).toHaveStyle({ left: '100px', top: '50px' });
});

it('停止后回放直接执行，不打开示范查看弹框', () => {
  const replay = vi.spyOn(useDemoReplayStore.getState(), 'replayDirect').mockResolvedValue();
  useDemoRecorderStore.setState({ running: true });
  render(<RecordingHud />);
  fireEvent.click(screen.getByTestId('recording-hud-stop'));
  fireEvent.click(screen.getByTestId('recording-hud-review'));
  expect(replay).toHaveBeenCalledOnce();
  expect(useDemoReviewStore.getState().open).toBe(false);
  replay.mockRestore();
});

it('回放显示按进度推进的路线，不显示整段录制的终点', () => {
  useDemoRecorderStore.setState({ running: true, trail: [{ dx: -1, dy: 0 }] });
  useDemoReplayStore.setState({
    replaying: true,
    trail: [
      { dx: 1, dy: 0 },
      { dx: 0, dy: 1 },
    ],
    playedSamples: 0,
  });
  render(<RecordingHud />);
  expect(screen.getByTestId('demo-trail-original')).toHaveAttribute('stroke', 'white');
  expect(screen.getByTestId('demo-trail-progress').getAttribute('points')?.split(' ')).toHaveLength(1);
  expect(screen.getByText('回放 0 / 2')).toBeInTheDocument();
  act(() => useDemoReplayStore.setState({ playedSamples: 1 }));
  expect(screen.getByTestId('demo-trail-progress').getAttribute('points')?.split(' ')).toHaveLength(2);
  expect(screen.getByText('回放 1 / 2')).toBeInTheDocument();
});

it('已停止录制后回放已保存示范也显示小地图', () => {
  useDemoReplayStore.setState({ replaying: true, trail: [{ dx: 1, dy: 0 }], playedSamples: 1 });
  render(<RecordingHud />);
  expect(screen.getByTestId('demo-trail-position')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument();
});

it('回放与暂停复用同一按钮，暂停后回放从当前位置继续', () => {
  useDemoRecorderStore.setState({ running: true, paused: true });
  useDemoReplayStore.setState({ replaying: true });
  const pause = vi.spyOn(useDemoReplayStore.getState(), 'pauseReplay').mockImplementation(() => {
    useDemoReplayStore.setState({ replaying: true, paused: true });
  });
  const resume = vi.spyOn(useDemoReplayStore.getState(), 'resumeReplay').mockImplementation(() => {
    useDemoReplayStore.setState({ replaying: true, paused: false });
    return Promise.resolve();
  });
  render(<RecordingHud />);
  const button = screen.getByRole('button', { name: '暂停' });
  fireEvent.click(button);
  expect(pause).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '回放' })).toBe(button);
  expect(screen.getByText('回放 0 / 0')).toBeInTheDocument();
  expect(screen.getByTestId('demo-trail-position')).toBeInTheDocument();
  fireEvent.click(button);
  expect(resume).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '暂停' })).toBe(button);
  pause.mockRestore();
  resume.mockRestore();
});

it('重置先停止回放，再清空录制重新录', () => {
  useDemoRecorderStore.setState({ running: true, paused: true, count: 8 });
  useDemoReplayStore.setState({ replaying: true, trail: [{ dx: 1, dy: 0 }], playedSamples: 1 });
  const stop = vi.spyOn(useDemoReplayStore.getState(), 'stopReplay');
  const reset = vi.spyOn(useDemoRecorderStore.getState(), 'reset').mockResolvedValue();
  render(<RecordingHud />);
  fireEvent.click(screen.getByRole('button', { name: '重置' }));
  expect(stop).toHaveBeenCalledOnce();
  expect(reset).toHaveBeenCalledOnce();
  expect(useDemoReplayStore.getState()).toMatchObject({ trail: [], playedSamples: 0 });
  stop.mockRestore();
  reset.mockRestore();
});

it('只回放已保存示范时重置回起点，仍能再次回放', () => {
  useDemoReplayStore.setState({ replaying: true, trail: [{ dx: 1, dy: 0 }], playedSamples: 1 });
  render(<RecordingHud />);
  fireEvent.click(screen.getByRole('button', { name: '重置' }));
  expect(useDemoReplayStore.getState()).toMatchObject({ paused: true, replaying: false, playedSamples: 0 });
  expect(screen.getByRole('button', { name: '回放' })).toBeInTheDocument();
  expect(screen.getByTestId('demo-trail-position')).toBeInTheDocument();
});

it.each(['recording-hud-close', 'recording-hud-stop'])('%s 同时停止回放和录制', (testId) => {
  useDemoRecorderStore.setState({ running: true });
  useDemoReplayStore.setState({ replaying: true });
  const stop = vi.spyOn(useDemoReplayStore.getState(), 'stopReplay');
  render(<RecordingHud />);
  fireEvent.click(screen.getByTestId(testId));
  expect(stop).toHaveBeenCalledOnce();
  expect(useDemoRecorderStore.getState().running).toBe(false);
  if (testId === 'recording-hud-close') {
    expect(screen.queryByTestId('recording-hud')).toBeNull();
  } else {
    expect(screen.getByTestId('recording-hud')).toBeInTheDocument();
    expect(screen.getByText('已停止')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停止' })).toBeDisabled();
    fireEvent.click(screen.getByTestId('recording-hud-close'));
    expect(screen.queryByTestId('recording-hud')).toBeNull();
  }
  stop.mockRestore();
});

it('停止回放保留白色原路线和红点，仍可再次回放', () => {
  useDemoReplayStore.setState({ replaying: true, trail: [{ dx: 1, dy: 0 }], playedSamples: 1 });
  const replay = vi.spyOn(useDemoReplayStore.getState(), 'replayDirect').mockResolvedValue();
  render(<RecordingHud />);
  const original = screen.getByTestId('demo-trail-original').getAttribute('points');
  const position = screen.getByTestId('demo-trail-position').outerHTML;
  fireEvent.click(screen.getByRole('button', { name: '停止' }));
  expect(screen.getByText('已停止')).toBeInTheDocument();
  expect(screen.getByTestId('demo-trail-original')).toHaveAttribute('points', original);
  expect(screen.getByTestId('demo-trail-position').outerHTML).toBe(position);
  fireEvent.click(screen.getByRole('button', { name: '回放' }));
  expect(replay).toHaveBeenCalledOnce();
  replay.mockRestore();
});

it('重置失败在小窗内显示错误，不隐藏失败原因', () => {
  useDemoRecorderStore.setState({ running: true, paused: true, error: '重置失败：清理失败' });
  render(<RecordingHud />);
  expect(screen.getByRole('alert')).toHaveTextContent('重置失败：清理失败');
});

it('重置进行中禁用重复重置与回放', () => {
  useDemoRecorderStore.setState({ running: true, resetting: true });
  render(<RecordingHud />);
  expect(screen.getByRole('button', { name: '重置中' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '回放' })).toBeDisabled();
});
