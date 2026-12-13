import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyBoard, indexOf, rowsFromBoard, type Cell } from './board';
import { GomokuApp } from './GomokuApp';
import type { ExtensionSdk } from './sdk';

let invoke: ReturnType<typeof vi.fn>;
let sdk: ExtensionSdk;
let stored: Record<string, unknown>;

function oneStone(): string[] {
  const board: Cell[] = emptyBoard();
  board[indexOf({ x: 7, y: 7 })] = 'black';
  return rowsFromBoard(board);
}

function inferResult(input: { board: string[]; side: string }) {
  return {
    board: input.board,
    side: input.side,
    bestMove: { x: 7, y: 7 },
    depth: 8,
    seldepth: 12,
    nodes: 2000,
    nps: 9000,
    timeMs: 90,
    score: { type: 'cp', value: 150 },
    lines: [
      { multipv: 1, depth: 8, score: { type: 'cp', value: 150 }, pv: [{ x: 7, y: 7 }, { x: 8, y: 8 }] },
      { multipv: 2, depth: 8, score: { type: 'cp', value: 90 }, pv: [{ x: 6, y: 6 }] },
      { multipv: 3, depth: 8, score: { type: 'cp', value: 30 }, pv: [{ x: 9, y: 9 }] },
    ],
    engine: { name: 'Rapfi' },
  };
}

function inferCalls(): { board: string[]; side: string; depth: number; timeout_ms: number }[] {
  return invoke.mock.calls
    .filter(([method]) => method === 'model.infer')
    .map(([, params]) => (params as { input: { board: string[]; side: string; depth: number; timeout_ms: number } }).input);
}

async function renderApp(): Promise<void> {
  render(<GomokuApp sdk={sdk} />);
  const level = typeof stored.level === 'number' ? stored.level : 2;
  await waitFor(() => expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveValue(String(level)));
  // 等控制器把存档的设置写进它的 ref（副作用在渲染之后才跑），否则紧接着的点击会用到旧设置。
  await act(() => Promise.resolve());
}

beforeAll(() => {
  // jsdom 没有布局：给棋盘容器一个尺寸，否则棋盘不会渲染。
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
    if (method === 'vision.gomoku') {
      return Promise.resolve({
        frameId: 'f1',
        width: 400,
        height: 800,
        imageBase64: 'AAAA',
        board: oneStone(),
        grid: { x0: 0.1, y0: 0.2, dx: 0.05, dy: 0.025 },
        stones: 1,
      });
    }
    if (method === 'vision.capture') return Promise.resolve({ frameId: 'f1', width: 400, height: 800, imageBase64: 'AAAA' });
    return Promise.resolve({});
  });
  sdk = {
    context: { device: null },
    invoke: invoke as unknown as ExtensionSdk['invoke'],
    onContextChanged: () => () => undefined,
  };
});

describe('GomokuApp', () => {
  it('启动时读出存档的 AI 水平，不自动分析；只有一块全息棋盘', async () => {
    await renderApp();
    expect(inferCalls()).toHaveLength(0);
    expect(document.querySelector('.gomoku-backdrop')).not.toBeNull();
    expect(screen.getByText('等待局面')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveAttribute('aria-valuetext', '业余');
  });

  it('没连设备时开始游戏、自动识别、自动落子都不可点；「分析一次」直接分析当前局面（空棋盘黑先），用存档的档位', async () => {
    await renderApp();
    expect(screen.getByRole('button', { name: '开始游戏' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '自动识别' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '自动落子' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(inferCalls()).toHaveLength(1));
    expect(inferCalls()[0]).toMatchObject({ side: 'black', depth: 8, timeout_ms: 1000 });
    await waitFor(() => expect(screen.getAllByText('H8').length).toBeGreaterThan(0));
    expect(within(screen.getByLabelText('候选变化')).getAllByRole('listitem')).toHaveLength(3);
    // 推荐落点画在同一块棋盘上。
    expect(document.querySelector('.gomoku-candidate.is-best')).not.toBeNull();
  });

  it('拖动 AI 水平会存档，并保留其它存档字段', async () => {
    stored = { level: 1, mySide: 'white' };
    await renderApp();
    fireEvent.change(screen.getByRole('slider', { name: 'AI水平' }), { target: { value: '4' } });
    expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveAttribute('aria-valuetext', '传奇');
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('storage.set', { value: { mySide: 'white', level: 4 } }));
  });

  it('连上设备后点「分析一次」：识别棋盘，黑已落子 → 轮到白（敌方），仍然分析当前局面', async () => {
    sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(screen.getByText('轮到敌方')).toBeInTheDocument());
    await waitFor(() => expect(inferCalls()).toHaveLength(1));
    expect(inferCalls()[0]!.side).toBe('white');
    expect(document.querySelectorAll('.gomoku-stone')).toHaveLength(1);
  });

  it('我方执黑 / 执白：直接点棋子选，默认执黑；选执白会存档，轮到白方时立刻分析', async () => {
    sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    expect(screen.getByRole('radio', { name: '我方执黑' })).toBeChecked();
    // 先识别（黑已落子，轮到白，我方执黑 → 轮到敌方，不自动分析）。
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(inferCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole('radio', { name: '我方执白' }));
    expect(screen.getByRole('radio', { name: '我方执白' })).toBeChecked();
    expect(screen.getByText('轮到我方')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        invoke.mock.calls.some(([method, params]) => method === 'storage.set' && JSON.stringify(params).includes('"mySide":"white"')),
      ).toBe(true),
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

  it('背景可在插画与背景图之间切换并存档，不覆盖 AI 水平', async () => {
    await renderApp();
    expect(screen.queryByTestId('gomoku-background')).toBeNull();
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'wallpaper' } });
    expect(screen.getByTestId('gomoku-background')).toHaveAttribute('data-mode', 'wallpaper');
    fireEvent.change(screen.getByLabelText('背景图片'), { target: { value: 'ink' } });
    await waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith('storage.set', {
        value: { background: { mode: 'wallpaper', image: 'ink' }, level: 1 },
      }),
    );
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'off' } });
    expect(screen.queryByTestId('gomoku-background')).toBeNull();
  });

  it('更多设置里的「落子方式」默认自动，可改成点一次 / 点两次，会存档', async () => {
    await renderApp();
    const select = screen.getByLabelText('落子方式');
    expect(select).toHaveValue('auto');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['自动', '点一次', '点两次']);
    fireEvent.change(select, { target: { value: 'two' } });
    expect(screen.getByLabelText('落子方式')).toHaveValue('two');
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('storage.set', { value: { level: 1, tapMode: 'two' } }));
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
