import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BoardStatus } from './BoardStatus';
import { DeviceBoardPane } from './DeviceBoardPane';
import { applyMove } from './moves';
import { parseUci, startPosition } from './position';
import type { Autoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { Move, Position } from './types';

// 画面 400×800，显示在 400×800 的容器里：屏幕像素 = 画面像素。
const frame = { frameId: 'f', width: 400, height: 800, imageBase64: 'AAAA' };
const lattice = { x0: 40, y0: 100, dx: 40, dy: 40, redOnTop: false };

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

function sync(over: Partial<DeviceSync>): DeviceSync {
  return {
    device: { id: 'dev', name: 'Phone' },
    frame,
    modelCalibration: null,
    activeCalibration: null,
    hasGridOverride: false,
    recognition: null,
    marking: false,
    selected: null,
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

const autoplay = { enabled: false, error: '', phase: 'idle', steps: 0, thinking: false, myTurn: false } as unknown as Autoplay;
const position = startPosition();

function Harness({ state, bestMove, current }: { state: DeviceSync; bestMove: Move | null; current: Position }) {
  const [calibrating, setCalibrating] = useState(false);
  return (
    <>
      <BoardStatus sync={state} autoplay={autoplay} calibrating={calibrating} onCalibrating={setCalibrating} />
      <DeviceBoardPane sync={state} position={current} bestMove={bestMove} calibrating={calibrating} />
    </>
  );
}

function pane(state: DeviceSync, bestMove: Move | null = null, current = position) {
  return render(<Harness state={state} bestMove={bestMove} current={current} />);
}

function canvas(container: HTMLElement): SVGSVGElement {
  return container.querySelector('svg[aria-label="设备棋盘网格"]') as SVGSVGElement;
}

function pointer(element: Element, type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number, extra = {}): void {
  fireEvent[type](element, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerUp' ? 0 : 1, pointerId: 1, ...extra });
}

function calibrate(): void {
  fireEvent.click(screen.getByRole('button', { name: '校准棋盘' }));
}

describe('同一块棋盘：默认是虚拟棋盘', () => {
  it('只有一块棋盘：木纹底、线、楚河汉界，棋子来自当前局面；不再有「棋盘 / 设备」两个标签', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(container.querySelector('.pikafish-device-backdrop')).not.toBeNull();
    expect(container.querySelectorAll('.pikafish-device-piece.is-solid')).toHaveLength(32);
    expect(screen.queryByAltText('设备画面')).toBeNull();
    expect(screen.queryByRole('button', { name: '设备' })).toBeNull();
    expect(screen.queryByRole('button', { name: '棋盘' })).toBeNull();
    // 视口裁到棋盘范围，不是整张截图。
    const viewBox = canvas(container).getAttribute('viewBox')!.split(' ').map(Number);
    expect(viewBox[2]).toBeLessThan(frame.width);
  });

  it('没连设备也能显示：用默认网格画出当前局面（比如应用 FEN 之后）', () => {
    const moved = applyMove(startPosition(), parseUci('h2e2'));
    const { container } = pane(sync({ device: null, frame: null }), null, moved);
    expect(container.querySelector('.pikafish-device-backdrop')).not.toBeNull();
    expect(container.querySelectorAll('.pikafish-device-piece.is-solid')).toHaveLength(32);
    expect(screen.getByRole('button', { name: '校准棋盘' })).toBeDisabled();
  });

  it('局面变了，棋子跟着变（识别、走子、应用 FEN 都是同一个来源）', () => {
    const first = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    // 开局时红炮在 h2，e2 是空格。
    expect(first.container.querySelector('[data-square="67"]')).toBeNull();
    first.unmount();
    const moved = applyMove(startPosition(), parseUci('h2e2'));
    const second = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }), null, moved);
    expect(second.container.querySelector('[data-square="67"]')).not.toBeNull();
  });

  it('推荐着法画在这块棋盘上', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }), parseUci('h2e2'));
    expect(container.querySelector('.pikafish-device-best')).not.toBeNull();
  });

  it('红在上时（我方执黑）整盘旋转：红帅在上方，黑将在下方', () => {
    const flipped = { ...lattice, redOnTop: true };
    const { container } = pane(sync({ modelCalibration: flipped, activeCalibration: flipped }));
    // 红帅（e0 = 索引 85）、黑将（e9 = 索引 4）。
    const red = container.querySelector('[data-square="85"] text') as SVGTextElement;
    const black = container.querySelector('[data-square="4"] text') as SVGTextElement;
    expect(Number(red.getAttribute('y'))).toBeLessThan(Number(black.getAttribute('y')));
  });
});

describe('校准：对网格', () => {
  it('点「校准棋盘」后叠上设备画面、9×10 个交叉点和四个角的手柄；点「完成」回到虚拟棋盘', () => {
    const { container } = pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(container.querySelectorAll('.pikafish-device-dot')).toHaveLength(0);
    calibrate();
    expect(screen.getByAltText('设备画面')).toBeInTheDocument();
    expect(container.querySelectorAll('.pikafish-device-dot')).toHaveLength(90);
    expect(container.querySelectorAll('.pikafish-grid-handle')).toHaveLength(4);
    expect(container.querySelector('.pikafish-device-backdrop')).toBeNull();
    expect(container.querySelectorAll('.pikafish-device-piece.is-solid')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.queryByAltText('设备画面')).toBeNull();
    expect(container.querySelector('.pikafish-device-backdrop')).not.toBeNull();
  });

  it('连上设备但还没有网格：自动进入校准并提示拖出棋盘范围；不再有「点两个角」的标定按钮', () => {
    const { container } = pane(sync({}));
    expect(screen.getByAltText('设备画面')).toBeInTheDocument();
    expect(container.querySelectorAll('.pikafish-device-dot')).toHaveLength(0);
    expect(screen.getByText('拖出棋盘范围得到网格')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '标定' })).toBeNull();
  });

  it('在空白处拖出矩形：边拖边预览，松手后生效', () => {
    const state = sync({});
    const { container } = pane(state);
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 40, 100);
    pointer(svg, 'pointerMove', 200, 300);
    pointer(svg, 'pointerMove', 360, 460);
    pointer(svg, 'pointerUp', 360, 460);
    expect(state.previewGrid).toHaveBeenCalled();
    expect(state.commitGrid).toHaveBeenCalledTimes(1);
    const [made] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof lattice];
    expect(made.x0).toBeCloseTo(40);
    expect(made.y0).toBeCloseTo(100);
    expect(made.dx).toBeCloseTo(40);
    expect(made.dy).toBeCloseTo(40);
  });

  it('轻轻一点或手抖一下（滑动不到 6 像素）不改网格；鼠标没按着时移动更不会改', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    calibrate();
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 200, 300);
    pointer(svg, 'pointerMove', 203, 302);
    pointer(svg, 'pointerUp', 203, 302);
    expect(state.previewGrid).not.toHaveBeenCalled();
    expect(state.commitGrid).not.toHaveBeenCalled();
    pointer(svg, 'pointerDown', 200, 300);
    pointer(svg, 'pointerMove', 260, 330, { buttons: 0 });
    pointer(svg, 'pointerMove', 300, 360, { buttons: 0 });
    expect(state.previewGrid).not.toHaveBeenCalled();
  });

  it('只是点了一下（没拖出矩形）不会创建网格', () => {
    const state = sync({});
    const { container } = pane(state);
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 100, 200);
    pointer(svg, 'pointerUp', 100, 200);
    expect(state.commitGrid).not.toHaveBeenCalled();
  });

  it('拖网格中间整体移动，格距不变', () => {
    const state = sync({ modelCalibration: lattice, activeCalibration: lattice });
    const { container } = pane(state);
    calibrate();
    const svg = canvas(container);
    pointer(svg, 'pointerDown', 200, 280);
    pointer(svg, 'pointerMove', 230, 260);
    pointer(svg, 'pointerUp', 230, 260);
    const [moved] = (state.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof lattice];
    expect(moved.x0).toBeCloseTo(70);
    expect(moved.y0).toBeCloseTo(80);
    expect(moved.dx).toBe(40);
    expect(moved.dy).toBe(40);
  });

  it('拖角缩放：默认自由拉伸，按住 Shift 横纵格距按比例一起变', () => {
    const wide = { x0: 40, y0: 100, dx: 40, dy: 50, redOnTop: false };
    const right = 40 + 8 * 40;
    const bottom = 100 + 9 * 50;
    const locked = sync({ modelCalibration: wide, activeCalibration: wide });
    const first = pane(locked);
    calibrate();
    const svg = canvas(first.container);
    pointer(svg, 'pointerDown', right, bottom);
    pointer(svg, 'pointerMove', right + 80, bottom + 10);
    pointer(svg, 'pointerUp', right + 80, bottom + 10);
    const [freeGrid] = (locked.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof wide];
    expect(freeGrid.dx).toBeCloseTo(50);
    expect(freeGrid.dy).toBeCloseTo((bottom + 10 - 100) / 9);
    first.unmount();

    const free = sync({ modelCalibration: wide, activeCalibration: wide });
    const second = pane(free);
    calibrate();
    const svg2 = canvas(second.container);
    pointer(svg2, 'pointerDown', right, bottom);
    pointer(svg2, 'pointerMove', right + 80, bottom + 10, { shiftKey: true });
    pointer(svg2, 'pointerUp', right + 80, bottom + 10, { shiftKey: true });
    const [lockedGrid] = (free.commitGrid as ReturnType<typeof vi.fn>).mock.calls[0] as [typeof wide];
    expect(lockedGrid.dy / lockedGrid.dx).toBeCloseTo(50 / 40);
  });

  it('手动拖过网格后，校准时出现「恢复自动」，点它回到模型给的网格', () => {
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
    pointer(canvas(container), 'pointerDown', 200, 280);
    pointer(canvas(container), 'pointerMove', 230, 260);
    pointer(canvas(container), 'pointerUp', 230, 260);
    expect(state.commitGrid).not.toHaveBeenCalled();
  });
});

describe('状态条', () => {
  it('状态用胶囊显示：识别成功是绿色，找不到棋盘是橙色，没有状态显示「等待识别」', () => {
    const ok = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '已识别 32 子' }));
    expect(screen.getByRole('status')).toHaveTextContent('已识别 32 子');
    expect(screen.getByRole('status')).toHaveClass('is-ok');
    ok.unmount();
    const warn = pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '画面里没有找到棋盘' }));
    expect(screen.getByRole('status')).toHaveClass('is-warn');
    warn.unmount();
    pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(screen.getByRole('status')).toHaveTextContent('等待识别');
    expect(screen.getByRole('status')).toHaveClass('is-idle');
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

describe('校准：没识别到棋盘或比例异常时手动调整', () => {
  it('没有「截图」按钮；校准棋盘 → 提示拖动网格对齐；完成 → 回到虚拟棋盘', () => {
    pane(sync({ modelCalibration: lattice, activeCalibration: lattice }));
    expect(screen.queryByRole('button', { name: '截图' })).toBeNull();
    expect(screen.queryByRole('button', { name: '显示截图' })).toBeNull();
    calibrate();
    expect(screen.getByRole('status')).toHaveTextContent('拖动网格对齐棋盘');
    expect(screen.queryByRole('button', { name: '校准棋盘' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.getByRole('button', { name: '校准棋盘' })).toBeInTheDocument();
  });

  it('连上设备但没有网格：自动进入校准，「完成」要等拉出网格后才能点', () => {
    pane(sync({}));
    expect(screen.getByRole('status')).toHaveTextContent('拖出棋盘范围得到网格');
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled();
  });

  it('画面里没有找到棋盘：状态变橙，「校准棋盘」亮起来提醒', () => {
    pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '画面里没有找到棋盘' }));
    expect(screen.getByRole('status')).toHaveClass('is-warn');
    expect(screen.getByTestId('calibrate-attention')).toHaveTextContent('校准棋盘');
  });

  it('棋盘比例异常（格子明显不是正方形）：提示并提醒校准；正常比例不提醒', () => {
    const squashed = { x0: 40, y0: 100, dx: 40, dy: 20, redOnTop: false };
    const abnormal = pane(sync({ modelCalibration: squashed, activeCalibration: squashed }));
    expect(screen.getByRole('status')).toHaveTextContent('棋盘比例异常');
    expect(screen.getByTestId('calibrate-attention')).toBeInTheDocument();
    abnormal.unmount();
    pane(sync({ modelCalibration: lattice, activeCalibration: lattice, status: '已识别 32 子' }));
    expect(screen.queryByTestId('calibrate-attention')).toBeNull();
  });
});
