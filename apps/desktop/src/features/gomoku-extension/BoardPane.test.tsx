import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BoardPane } from './BoardPane';
import { BoardStatus } from './BoardStatus';
import { emptyBoard, indexOf, type Cell, type Side } from './board';
import type { Autoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { GomokuController } from './use-gomoku';

// 画面 400×800，显示在 400×800 的容器里：屏幕像素 = 画面像素。
const frame = { frameId: 'f', width: 400, height: 800, imageBase64: 'AAAA' };
const lattice = { x0: 40, y0: 100, dx: 30, dy: 30 };

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  SVGElement.prototype.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 400, height: 800, right: 400, bottom: 800, x: 0, y: 0, toJSON: () => ({}) });
  SVGElement.prototype.setPointerCapture = vi.fn();
  SVGElement.prototype.releasePointerCapture = vi.fn();
  SVGElement.prototype.hasPointerCapture = () => true;
});

afterEach(() => vi.clearAllMocks());

function boardOf(...stones: [number, number, Side][]): Cell[] {
  const board = emptyBoard();
  for (const [x, y, side] of stones) board[indexOf({ x, y })] = side;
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
    ...over,
  } as unknown as DeviceSync;
}

function controller(over: Record<string, unknown> = {}): GomokuController {
  return {
    position: { board: boardOf([7, 7, 'black'], [8, 8, 'white'], [9, 9, 'black']), side: 'white' },
    bestMove: null,
    analysis: { status: 'idle', result: null, error: '' },
    ...over,
  } as unknown as GomokuController;
}

const autoplay = { enabled: false, error: '', phase: 'idle', attempt: 1, steps: 0, thinking: false, myTurn: false } as unknown as Autoplay;

function Harness({ state, gomoku }: { state: DeviceSync; gomoku: GomokuController }) {
  const [calibrating, setCalibrating] = useState(false);
  return (
    <>
      <BoardStatus sync={state} autoplay={autoplay} calibrating={calibrating} onCalibrating={setCalibrating} />
      <BoardPane sync={state} gomoku={gomoku} calibrating={calibrating} />
    </>
  );
}

function pane(state: DeviceSync, gomoku = controller()) {
  return render(<Harness state={state} gomoku={gomoku} />);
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
  it('透明全息棋盘：15×15 的线、星位、坐标，棋子来自当前局面；视口裁到棋盘范围', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(container.querySelector('.gomoku-backdrop')).not.toBeNull();
    expect(container.querySelectorAll('.gomoku-star')).toHaveLength(5);
    expect(container.querySelectorAll('.gomoku-stone')).toHaveLength(3);
    expect(container.querySelectorAll('.gomoku-stone.is-black')).toHaveLength(2);
    expect(container.querySelectorAll('.gomoku-stone.is-white')).toHaveLength(1);
    expect(screen.queryByAltText('设备画面')).toBeNull();
    // 视口 = 网格范围外扩 1.15 格，不是整张画面。
    const viewBox = canvas(container).getAttribute('viewBox')!.split(' ').map(Number);
    expect(viewBox[0]).toBeCloseTo(40 - 30 * 1.15);
    expect(viewBox[2]).toBeCloseTo(14 * 30 + 2 * 30 * 1.15);
  });

  it('没连设备也能显示：用默认网格画出当前局面；「校准棋盘」不可点', () => {
    const { container } = pane(sync({ device: null, frame: null }));
    expect(container.querySelector('.gomoku-backdrop')).not.toBeNull();
    expect(container.querySelectorAll('.gomoku-stone')).toHaveLength(3);
    expect(screen.getByRole('button', { name: '校准棋盘' })).toBeDisabled();
  });

  it('最后一手加一个小标记', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, lastStone: { x: 8, y: 8 } }));
    const last = container.querySelectorAll('.gomoku-last');
    expect(last).toHaveLength(1);
    expect(last[0]!.closest('[data-point]')).toHaveAttribute('data-point', '8,8');
  });

  it('推荐落点：有推荐才画，第 1 候选是大环，其余候选带序号', () => {
    const none = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(none.container.querySelector('.gomoku-candidates')).toBeNull();
    none.unmount();
    const lines = [
      { multipv: 1, depth: 12, score: { type: 'cp', value: 100 }, pv: [{ x: 6, y: 6 }] },
      { multipv: 2, depth: 12, score: { type: 'cp', value: 50 }, pv: [{ x: 10, y: 10 }] },
      { multipv: 3, depth: 12, score: { type: 'cp', value: 20 }, pv: [{ x: 6, y: 6 }] },
    ];
    const advice = controller({ bestMove: { x: 6, y: 6 }, analysis: { status: 'done', result: { lines }, error: '' } });
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }), advice);
    // 第 3 候选和第 1 候选是同一个点，只画一次。
    expect(container.querySelectorAll('.gomoku-candidate')).toHaveLength(2);
    expect(container.querySelector('.gomoku-candidate.is-best')).toHaveAttribute('data-rank', '1');
  });
});

describe('校准：没识别到棋盘或比例异常时手动调整', () => {
  it('点「校准棋盘」叠上设备画面、15×15 个交叉点和四个角的手柄；点「完成」回到虚拟棋盘', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(container.querySelectorAll('.gomoku-dot')).toHaveLength(0);
    calibrate();
    expect(screen.getByAltText('设备画面')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('拖动网格对齐棋盘');
    expect(container.querySelectorAll('.gomoku-dot')).toHaveLength(225);
    expect(container.querySelectorAll('.gomoku-grid-handle')).toHaveLength(4);
    expect(container.querySelector('.gomoku-backdrop')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.queryByAltText('设备画面')).toBeNull();
    expect(container.querySelector('.gomoku-backdrop')).not.toBeNull();
  });

  it('连上设备但还没有网格：自动进入校准，「完成」要等拉出网格后才能点', () => {
    pane(sync({}));
    expect(screen.getByAltText('设备画面')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('拖出棋盘范围得到网格');
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled();
  });

  it('在空白处拖出矩形：边拖边预览，松手后生效；只是点一下不创建', () => {
    const state = sync({});
    const { container } = pane(state);
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 100, 100);
    pointer(svg, 'pointerUp', 100, 100);
    expect(state.commitGrid).not.toHaveBeenCalled();
    pointer(svg, 'pointerDown', 40, 100);
    pointer(svg, 'pointerMove', 200, 300);
    pointer(svg, 'pointerMove', 460, 520);
    pointer(svg, 'pointerUp', 460, 520);
    expect(state.previewGrid).toHaveBeenCalled();
    expect(state.commitGrid).toHaveBeenCalledTimes(1);
    const [made] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof lattice];
    expect(made.x0).toBeCloseTo(40);
    expect(made.y0).toBeCloseTo(100);
    expect(made.dx).toBeCloseTo(30);
    expect(made.dy).toBeCloseTo(30);
  });

  it('拖网格中间整体移动；拖角自由缩放，按住 Shift 锁定横纵比例', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    calibrate();
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 250, 310);
    pointer(svg, 'pointerMove', 280, 290);
    pointer(svg, 'pointerUp', 280, 290);
    const [moved] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof lattice];
    expect(moved.x0).toBeCloseTo(70);
    expect(moved.y0).toBeCloseTo(80);
    expect(moved.dx).toBe(30);

    pointer(svg, 'pointerDown', 460, 520);
    pointer(svg, 'pointerMove', 600, 540);
    pointer(svg, 'pointerUp', 600, 540);
    const [free] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[1] as [typeof lattice];
    expect(free.dx).toBeCloseTo((600 - 40) / 14);
    expect(free.dy).toBeCloseTo((540 - 100) / 14);

    pointer(svg, 'pointerDown', 460, 520);
    pointer(svg, 'pointerMove', 600, 540, { shiftKey: true });
    pointer(svg, 'pointerUp', 600, 540, { shiftKey: true });
    const [locked] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[2] as [typeof lattice];
    expect(locked.dy / locked.dx).toBeCloseTo(1);
  });

  it('轻轻一点或手抖一下（滑动不到 6 像素）不改网格；鼠标没按着时移动更不会改', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    calibrate();
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 250, 310);
    pointer(svg, 'pointerMove', 253, 312);
    pointer(svg, 'pointerUp', 253, 312);
    expect(state.previewGrid).not.toHaveBeenCalled();
    expect(state.commitGrid).not.toHaveBeenCalled();
    // 松开事件丢了：之后没按着鼠标的移动不能让网格跟着动。
    pointer(svg, 'pointerDown', 250, 310);
    pointer(svg, 'pointerMove', 300, 330, { buttons: 0 });
    pointer(svg, 'pointerMove', 340, 360, { buttons: 0 });
    expect(state.previewGrid).not.toHaveBeenCalled();
  });

  it('手动校准过后，校准时出现「恢复自动」，点它回到引擎给的网格', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice, hasGridOverride: true });
    pane(state);
    expect(screen.queryByRole('button', { name: '恢复自动' })).toBeNull();
    calibrate();
    fireEvent.click(screen.getByRole('button', { name: '恢复自动' }));
    expect(state.clearGrid).toHaveBeenCalled();
  });

  it('虚拟棋盘上拖动不会改网格', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    pointer(canvas(container), 'pointerDown', 250, 310);
    pointer(canvas(container), 'pointerMove', 280, 290);
    pointer(canvas(container), 'pointerUp', 280, 290);
    expect(state.commitGrid).not.toHaveBeenCalled();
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
  it('状态用小点加文字：识别成功绿色，找不到棋盘或比例异常橙色并提醒校准，没有状态显示「等待识别」', () => {
    const ok = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '已识别 3 子' }));
    expect(screen.getByRole('status')).toHaveTextContent('已识别 3 子');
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
    expect(screen.getByTestId('calibrate-attention')).toBeInTheDocument();
    abnormal.unmount();
    pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(screen.getByRole('status')).toHaveTextContent('等待识别');
    expect(screen.getByRole('status')).toHaveClass('is-idle');
  });

  it('自动落子的状态：落子中 / 校验中（重试）/ 思考中 / 等待对手，并带已下步数', () => {
    const busy = { ...autoplay, enabled: true, phase: 'verifying', attempt: 2, steps: 3 } as unknown as Autoplay;
    const { container } = render(
      <BoardStatus sync={sync({ modelCalibration: lattice, activeCalibration: lattice })} autoplay={busy} calibrating={false} onCalibrating={() => undefined} />,
    );
    expect(container.querySelector('[role="status"]')).toHaveTextContent('自动落子：校验中（重试 1） · 已下 3 步');
  });
});
