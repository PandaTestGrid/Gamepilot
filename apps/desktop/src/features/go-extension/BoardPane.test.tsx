import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BoardPane } from './BoardPane';
import { BoardStatus } from './BoardStatus';
import { emptyBoard, indexOf, type Cell, type Side } from './board';
import type { Autoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { GoController } from './use-go';

// 画面 800×900，显示在 800×900 的容器里：屏幕像素 = 画面像素。
const frame = { frameId: 'f', width: 800, height: 900, imageBase64: 'AAAA' };
const lattice = { x0: 40, y0: 100, dx: 30, dy: 30 };

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  SVGElement.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 900, right: 800, bottom: 900, x: 0, y: 0, toJSON: () => ({}) });
  SVGElement.prototype.setPointerCapture = vi.fn();
  SVGElement.prototype.releasePointerCapture = vi.fn();
  SVGElement.prototype.hasPointerCapture = () => true;
});

afterEach(() => vi.clearAllMocks());

function boardOf(size: number, ...stones: [number, number, Side][]): Cell[] {
  const board = emptyBoard(size);
  for (const [x, y, side] of stones) board[indexOf({ x, y }, size)] = side;
  return board;
}

function sync(over: Partial<DeviceSync>): DeviceSync {
  return {
    device: { id: 'dev', name: 'Phone' },
    frame,
    modelCalibration: null,
    activeCalibration: null,
    hasGridOverride: false,
    recognition: null,
    lastStone: null,
    busy: false,
    status: '',
    error: '',
    refresh: vi.fn(),
    watchFrame: vi.fn(),
    previewGrid: vi.fn(),
    commitGrid: vi.fn(),
    clearGrid: vi.fn(),
    chooseSize: vi.fn(),
    ...over,
  } as unknown as DeviceSync;
}

function controller(size = 19, over: Record<string, unknown> = {}): GoController {
  return {
    position: { board: boardOf(size, [3, 3, 'black'], [4, 4, 'white'], [5, 5, 'black']), side: 'white' },
    size,
    bestMove: null,
    analysis: { status: 'idle', result: null, error: '' },
    ...over,
  } as unknown as GoController;
}

const autoplay = { enabled: false, error: '', phase: 'idle', attempt: 1, steps: 0, thinking: false, myTurn: false, passed: false } as unknown as Autoplay;

function Harness({ state, go }: { state: DeviceSync; go: GoController }) {
  const [calibrating, setCalibrating] = useState(false);
  return (
    <>
      <BoardStatus sync={state} autoplay={autoplay} go={go} calibrating={calibrating} onCalibrating={setCalibrating} />
      <BoardPane sync={state} go={go} calibrating={calibrating} />
    </>
  );
}

function pane(state: DeviceSync, go = controller()) {
  return render(<Harness state={state} go={go} />);
}

function canvas(container: HTMLElement): SVGSVGElement {
  return container.querySelector('svg[aria-label="棋盘"]') as SVGSVGElement;
}

function pointer(element: Element, type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number, extra = {}): void {
  fireEvent[type](element, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerUp' ? 0 : 1, pointerId: 1, ...extra });
}

function calibrate(): void {
  fireEvent.click(screen.getByRole('button', { name: '校准棋盘' }));
}

describe('虚拟棋盘（默认）', () => {
  it('透明全息棋盘：星位按路数画，棋子来自当前局面', () => {
    for (const [size, stars] of [
      [19, 9],
      [13, 5],
      [9, 5],
    ] as const) {
      const { container, unmount } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }), controller(size));
      expect(container.querySelector('.go-backdrop')).not.toBeNull();
      expect(container.querySelectorAll('.go-star')).toHaveLength(stars);
      expect(container.querySelectorAll('.go-stone')).toHaveLength(3);
      expect(container.querySelectorAll('.go-stone.is-black')).toHaveLength(2);
      expect(container.querySelectorAll('.go-stone.is-white')).toHaveLength(1);
      expect(screen.queryByAltText('设备画面')).toBeNull();
      unmount();
    }
  });

  it('视口 = 网格范围外扩 1.15 格；没连设备也能显示（默认网格），「校准棋盘」不可点', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    const viewBox = canvas(container).getAttribute('viewBox')!.split(' ').map(Number);
    expect(viewBox[0]).toBeCloseTo(40 - 30 * 1.15);
    expect(viewBox[2]).toBeCloseTo(18 * 30 + 2 * 30 * 1.15);
    container.remove();
    const none = pane(sync({ device: null, frame: null }));
    expect(none.container.querySelector('.go-backdrop')).not.toBeNull();
    expect(screen.getByRole('button', { name: '校准棋盘' })).toBeDisabled();
  });

  it('最后一手加一个小标记', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, lastStone: { x: 4, y: 4 } }));
    const last = container.querySelectorAll('.go-last');
    expect(last).toHaveLength(1);
    expect(last[0]!.closest('[data-point]')).toHaveAttribute('data-point', '4,4');
  });

  it('推荐落点：有推荐才画，第 1 候选是大环；虚着和重复的点不画', () => {
    const none = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(none.container.querySelector('.go-candidates')).toBeNull();
    none.unmount();
    const lines = [
      { multipv: 1, move: { x: 6, y: 6 }, visits: 80, winrate: 0.5, scoreLead: 1, pv: [] },
      { multipv: 2, move: 'pass', visits: 20, winrate: 0.5, scoreLead: 0, pv: [] },
      { multipv: 3, move: { x: 6, y: 6 }, visits: 10, winrate: 0.5, scoreLead: 0, pv: [] },
      { multipv: 4, move: { x: 10, y: 10 }, visits: 10, winrate: 0.5, scoreLead: 0, pv: [] },
    ];
    const advice = controller(19, { bestMove: { x: 6, y: 6 }, analysis: { status: 'done', result: { lines }, error: '' } });
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }), advice);
    expect(container.querySelectorAll('.go-candidate')).toHaveLength(2);
    expect(container.querySelector('.go-candidate.is-best')).toHaveAttribute('data-rank', '1');
  });
});

describe('校准：没识别到棋盘或比例异常时手动调整', () => {
  it('点「校准棋盘」叠上设备画面、按路数的交叉点和四个角的手柄；点「完成」回到虚拟棋盘', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    calibrate();
    expect(screen.getByAltText('设备画面')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('拖动网格对齐棋盘');
    expect(container.querySelectorAll('.go-dot')).toHaveLength(361);
    expect(container.querySelectorAll('.go-grid-handle')).toHaveLength(4);
    expect(container.querySelector('.go-backdrop')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.queryByAltText('设备画面')).toBeNull();
    expect(container.querySelector('.go-backdrop')).not.toBeNull();
  });

  it('9 路棋盘的交叉点是 81 个；校准时可以选路数（当前路数高亮）', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state, controller(9));
    calibrate();
    expect(container.querySelectorAll('.go-dot')).toHaveLength(81);
    expect(screen.getByRole('button', { name: '9路' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '19路' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: '13路' }));
    expect(state.chooseSize).toHaveBeenCalledWith(13);
  });

  it('连上设备但还没有网格：自动进入校准，「完成」要等拉出网格后才能点', () => {
    pane(sync({}));
    expect(screen.getByAltText('设备画面')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('拖出棋盘范围得到网格');
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled();
  });

  it('在空白处拖出矩形：格距按路数算，边拖边预览，松手后生效；只是点一下不创建', () => {
    const state = sync({});
    const { container } = pane(state);
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 100, 100);
    pointer(svg, 'pointerUp', 100, 100);
    expect(state.commitGrid).not.toHaveBeenCalled();
    pointer(svg, 'pointerDown', 40, 100);
    pointer(svg, 'pointerMove', 300, 300);
    pointer(svg, 'pointerMove', 580, 640);
    pointer(svg, 'pointerUp', 580, 640);
    expect(state.previewGrid).toHaveBeenCalled();
    expect(state.commitGrid).toHaveBeenCalledTimes(1);
    expect(state.commitGrid).toHaveBeenCalledWith(expect.objectContaining({ x0: 40, y0: 100, dx: 30, dy: 30 }));
  });

  it('拖网格中间整体移动；拖角自由缩放，按住 Shift 锁定横纵比例', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    calibrate();
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 300, 300);
    pointer(svg, 'pointerMove', 330, 280);
    pointer(svg, 'pointerUp', 330, 280);
    const [moved] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof lattice];
    expect(moved.x0).toBeCloseTo(70);
    expect(moved.y0).toBeCloseTo(80);
    pointer(svg, 'pointerDown', 580, 640);
    pointer(svg, 'pointerMove', 760, 700);
    pointer(svg, 'pointerUp', 760, 700);
    const [free] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[1] as [typeof lattice];
    expect(free.dx).toBeCloseTo((760 - 40) / 18);
    expect(free.dy).toBeCloseTo((700 - 100) / 18);

    pointer(svg, 'pointerDown', 580, 640);
    pointer(svg, 'pointerMove', 760, 700, { shiftKey: true });
    pointer(svg, 'pointerUp', 760, 700, { shiftKey: true });
    const [locked] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[2] as [typeof lattice];
    expect(locked.dy / locked.dx).toBeCloseTo(1);
  });

  it('轻轻一点或手抖一下（滑动不到 6 像素）不改网格；鼠标没按着时移动更不会改', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    calibrate();
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 300, 300);
    pointer(svg, 'pointerMove', 303, 302);
    pointer(svg, 'pointerUp', 303, 302);
    expect(state.previewGrid).not.toHaveBeenCalled();
    expect(state.commitGrid).not.toHaveBeenCalled();
    pointer(svg, 'pointerDown', 300, 300);
    pointer(svg, 'pointerMove', 350, 320, { buttons: 0 });
    pointer(svg, 'pointerMove', 390, 350, { buttons: 0 });
    expect(state.previewGrid).not.toHaveBeenCalled();
  });

  it('手动校准过后，校准时出现「恢复自动」；虚拟棋盘上拖动不会改网格', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice, hasGridOverride: true });
    const { container } = pane(state);
    pointer(canvas(container), 'pointerDown', 300, 300);
    pointer(canvas(container), 'pointerMove', 330, 280);
    pointer(canvas(container), 'pointerUp', 330, 280);
    expect(state.commitGrid).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '恢复自动' })).toBeNull();
    calibrate();
    fireEvent.click(screen.getByRole('button', { name: '恢复自动' }));
    expect(state.clearGrid).toHaveBeenCalled();
  });

  it('校准时通知设备同步开始带回画面；完成后停止', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    pane(state);
    expect(state.watchFrame).toHaveBeenLastCalledWith(false);
    calibrate();
    expect(state.watchFrame).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(state.watchFrame).toHaveBeenLastCalledWith(false);
  });
});

describe('状态条', () => {
  it('识别成功绿色；找不到棋盘或比例异常橙色并提醒校准；没有状态显示「等待识别」', () => {
    const ok = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '已识别 3 子' }));
    expect(screen.getByRole('status')).toHaveClass('is-ok');
    expect(screen.queryByTestId('calibrate-attention')).toBeNull();
    ok.unmount();
    const missing = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '画面里没有找到棋盘' }));
    expect(screen.getByRole('status')).toHaveClass('is-warn');
    expect(screen.getByTestId('calibrate-attention')).toHaveTextContent('校准棋盘');
    missing.unmount();
    const squashed = { x0: 40, y0: 100, dx: 30, dy: 15 };
    const abnormal = pane(sync({ modelCalibration: squashed, activeCalibration: squashed }));
    expect(screen.getByRole('status')).toHaveTextContent('棋盘比例异常');
    abnormal.unmount();
    pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(screen.getByRole('status')).toHaveTextContent('等待识别');
  });

  it('自动落子的状态：校验中（重试）、建议虚着，并带已下步数', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const busy = { ...autoplay, enabled: true, phase: 'verifying', attempt: 2, steps: 3 } as unknown as Autoplay;
    const first = render(<BoardStatus sync={state} autoplay={busy} go={controller()} calibrating={false} onCalibrating={() => undefined} />);
    expect(first.container.querySelector('[role="status"]')).toHaveTextContent('自动落子：校验中（重试 1） · 已下 3 步');
    first.unmount();
    const passing: Autoplay = { ...autoplay, enabled: true, myTurn: true, passed: true };
    const second = render(<BoardStatus sync={state} autoplay={passing} go={controller()} calibrating={false} onCalibrating={() => undefined} />);
    expect(second.container.querySelector('[role="status"]')).toHaveTextContent('建议虚着，请手动处理');
  });
});
