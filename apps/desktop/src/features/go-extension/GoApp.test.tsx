import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell } from './board';
import { GoApp } from './GoApp';
import type { ExtensionSdk } from './sdk';

let invoke: ReturnType<typeof vi.fn>;
let sdk: ExtensionSdk;
let stored: Record<string, unknown>;

function oneStone(): string[] {
  const board: Cell[] = emptyBoard(19);
  board[indexOf({ x: 3, y: 3 }, 19)] = 'black';
  return rowsFromBoard(board);
}

function inferResult(input: { board: string[]; side: string }) {
  return {
    size: input.board.length,
    board: input.board,
    side: input.side,
    bestMove: { x: 3, y: 15 },
    winrate: 0.56,
    scoreLead: 2.5,
    visits: 120,
    timeMs: 800,
    nps: 150,
    lines: [
      { multipv: 1, move: { x: 3, y: 15 }, visits: 80, winrate: 0.56, scoreLead: 2.5, pv: [{ x: 3, y: 15 }, { x: 15, y: 3 }] },
      { multipv: 2, move: { x: 15, y: 15 }, visits: 30, winrate: 0.52, scoreLead: 1.1, pv: [{ x: 15, y: 15 }] },
      { multipv: 3, move: 'pass', visits: 10, winrate: 0.4, scoreLead: -3, pv: ['pass'] },
    ],
    engine: { name: 'KataGo', network: 'b10c128' },
  };
}

type InferInput = { board: string[]; side: string; visits: number; komi: number; rules: string; timeout_ms: number };

function inferCalls(): InferInput[] {
  return invoke.mock.calls.filter(([method]) => method === 'model.infer').map(([, params]) => (params as { input: InferInput }).input);
}

async function renderApp(): Promise<void> {
  render(<GoApp sdk={sdk} />);
  const level = typeof stored.level === 'number' ? stored.level : 2;
  await waitFor(() => expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveValue(String(level)));
  // 等控制器把存档的设置写进它的 ref（副作用在渲染之后才跑），否则紧接着的点击会用到旧设置。
  await act(() => Promise.resolve());
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 520 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 640 });
});

beforeEach(() => {
  vi.clearAllMocks();
  stored = { level: 1 };
  invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
    if (method === 'storage.get') return Promise.resolve({ value: stored });
    if (method === 'storage.set') return Promise.resolve({ saved: true });
    if (method === 'model.infer') return Promise.resolve(inferResult((params as { input: { board: string[]; side: string } }).input));
    if (method === 'vision.go') {
      return Promise.resolve({
        frameId: 'f1',
        width: 400,
        height: 800,
        imageBase64: 'AAAA',
        size: 19,
        board: oneStone(),
        grid: { x0: 0.1, y0: 0.2, dx: 0.04, dy: 0.02 },
        stones: 1,
      });
    }
    if (method === 'vision.capture') return Promise.resolve({ frameId: 'f1', width: 400, height: 800, imageBase64: 'AAAA' });
    return Promise.resolve({});
  });
  sdk = { context: { device: null }, invoke: invoke as unknown as ExtensionSdk['invoke'], onContextChanged: () => () => undefined };
});

describe('GoApp', () => {
  it('启动时读出存档的 AI 水平，不自动分析；只有一块全息棋盘（默认 19 路）', async () => {
    await renderApp();
    expect(inferCalls()).toHaveLength(0);
    expect(document.querySelector('.go-backdrop')).not.toBeNull();
    expect(document.querySelectorAll('.go-star')).toHaveLength(9);
    expect(screen.getByText('等待局面')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveAttribute('aria-valuetext', '业余');
  });

  it('没连设备时开始游戏、自动识别、自动落子都不可点，轮到谁不可选；「分析一次」直接分析当前局面，用存档的档位、贴目、规则', async () => {
    stored = { level: 1, komi: 6.5, rules: 'japanese' };
    await renderApp();
    expect(screen.getByRole('button', { name: '开始游戏' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '自动识别' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '自动落子' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '轮到白' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '轮到黑' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(inferCalls()).toHaveLength(1));
    expect(inferCalls()[0]).toMatchObject({ side: 'black', visits: 40, timeout_ms: 3000, komi: 6.5, rules: 'japanese' });
    expect(inferCalls()[0]!.board).toHaveLength(19);
    await waitFor(() => expect(screen.getAllByText('D4').length).toBeGreaterThan(0));
    expect(within(screen.getByLabelText('候选变化')).getAllByRole('listitem')).toHaveLength(3);
    expect(within(screen.getByLabelText('候选变化')).getByText('虚着')).toBeInTheDocument();
    expect(screen.getAllByText('黑 +2.5 · 56%').length).toBeGreaterThan(0);
    expect(document.querySelector('.go-candidate.is-best')).not.toBeNull();
  });

  it('拖动 AI 水平会存档，并保留其它存档字段', async () => {
    stored = { level: 1, mySide: 'white' };
    await renderApp();
    fireEvent.change(screen.getByRole('slider', { name: 'AI水平' }), { target: { value: '4' } });
    expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveAttribute('aria-valuetext', '传奇');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.set', { value: { mySide: 'white', level: 4, komi: 7.5, rules: 'chinese' } }));
  });

  it('更多设置里改规则和贴目会存档', async () => {
    await renderApp();
    fireEvent.change(screen.getByLabelText('规则'), { target: { value: 'japanese' } });
    fireEvent.change(screen.getByLabelText('贴目'), { target: { value: '6.5' } });
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('storage.set', { value: { level: 1, komi: 6.5, rules: 'japanese' } }));
  });

  it('连上设备后点「分析一次」：识别棋盘，黑已落子 → 估计轮到白，仍然分析当前局面；估错了点棋子切换', async () => {
    sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: '轮到白' })).toBeChecked());
    await waitFor(() => expect(inferCalls()).toHaveLength(1));
    expect(inferCalls()[0]!.side).toBe('white');
    expect(document.querySelectorAll('.go-stone')).toHaveLength(1);
    // 估错了（其实轮到黑方，也就是我方）：切换后按黑方重新分析。
    fireEvent.click(screen.getByRole('radio', { name: '轮到黑' }));
    await waitFor(() => expect(inferCalls()).toHaveLength(2));
    expect(inferCalls()[1]!.side).toBe('black');
    expect(screen.getByRole('radio', { name: '轮到黑' })).toBeChecked();
  });

  it('我方执黑 / 执白：默认执黑；选执白会存档，并保留其它字段', async () => {
    sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    expect(screen.getByRole('radio', { name: '我方执黑' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: '我方执白' }));
    expect(screen.getByRole('radio', { name: '我方执白' })).toBeChecked();
    await waitFor(() =>
      expect(invoke.mock.calls.some(([method, params]) => method === 'storage.set' && JSON.stringify(params).includes('"mySide":"white"'))).toBe(true),
    );
  });

  it('开始游戏同时打开自动识别和自动落子，再点就是停止', async () => {
    sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: '开始游戏' }));
    expect(screen.getByRole('checkbox', { name: '自动落子' })).toBeChecked();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '自动识别' })).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(screen.getByRole('checkbox', { name: '自动落子' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: '开始游戏' })).toBeInTheDocument();
  });

  it('背景可在插画与背景图之间切换并存档，不覆盖其它设置', async () => {
    await renderApp();
    expect(screen.queryByTestId('go-background')).toBeNull();
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'wallpaper' } });
    expect(screen.getByTestId('go-background')).toHaveAttribute('data-mode', 'wallpaper');
    fireEvent.change(screen.getByLabelText('背景图片'), { target: { value: 'ink' } });
    await waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith('storage.set', {
        value: { background: { mode: 'wallpaper', image: 'ink' }, level: 1, komi: 7.5, rules: 'chinese' },
      }),
    );
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'off' } });
    expect(screen.queryByTestId('go-background')).toBeNull();
  });

  it('更多设置里的「落子方式」默认自动，可改成点一次 / 点两次，会存档', async () => {
    await renderApp();
    const select = screen.getByLabelText('落子方式');
    expect(select).toHaveValue('auto');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['自动', '点一次', '点两次']);
    fireEvent.change(select, { target: { value: 'two' } });
    expect(screen.getByLabelText('落子方式')).toHaveValue('two');
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('storage.set', { value: { level: 1, komi: 7.5, rules: 'chinese', tapMode: 'two' } }));
  });

  it('存档里的落子方式启动时读出来', async () => {
    stored = { level: 1, tapMode: 'one' };
    await renderApp();
    expect(screen.getByLabelText('落子方式')).toHaveValue('one');
  });

  it('没有手动落子、摆棋、撤销这类操作：棋盘只显示局面和推荐', async () => {
    await renderApp();
    for (const name of ['摆棋', '撤销', '重开', '选取棋盘']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});
