import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PIKAFISH_LAYOUT, PIKAFISH_NARROW_LAYOUT } from '@/layout/shell/layout-specs';
import { PikafishApp } from './PikafishApp';
import type { AnalysisResult, ExtensionSdk } from './sdk';
import { START_FEN } from './types';

const RESULT: AnalysisResult = {
  fen: START_FEN,
  bestMove: 'a3a4',
  depth: 12,
  seldepth: 18,
  nodes: 123_456,
  nps: 100_000,
  timeMs: 500,
  score: { type: 'cp', value: 120 },
  lines: [
    { multipv: 1, depth: 12, seldepth: 18, score: { type: 'cp', value: 120 }, pv: ['a3a4', 'h0g2'] },
    { multipv: 2, depth: 12, seldepth: 16, score: { type: 'cp', value: 40 }, pv: ['h2e2'] },
    { multipv: 3, depth: 11, seldepth: 15, score: { type: 'cp', value: -30 }, pv: ['b2b6'] },
  ],
  engine: { name: 'Pikafish' },
};

interface InferInput {
  fen: string;
  depth: number;
  multipv: number;
}

let invoke: ReturnType<typeof vi.fn>;
let sdk: ExtensionSdk;

function inferCalls(): InferInput[] {
  return invoke.mock.calls
    .filter(([method]) => method === 'model.infer')
    .map(([, params]) => (params as { input: InferInput }).input);
}

async function renderApp(): Promise<void> {
  render(<PikafishApp sdk={sdk} />);
  // 存档里的深度 12 最接近「业余」(10)。
  await waitFor(() => expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveValue('1'));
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
  invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
    if (method === 'storage.get') return Promise.resolve({ value: { depth: 12, multipv: 3 } });
    if (method === 'storage.set') return Promise.resolve({ saved: true });
    if (method === 'model.infer') {
      const input = (params as { input: InferInput }).input;
      return Promise.resolve({ ...RESULT, fen: input.fen });
    }
    return Promise.resolve({});
  });
  sdk = {
    context: { device: null },
    invoke: invoke as unknown as ExtensionSdk['invoke'],
    onContextChanged: () => () => undefined,
  };
});

describe('PikafishApp', () => {
  it('restores settings without analysing on mount and renders the full board', async () => {
    await renderApp();
    expect(invoke.mock.calls.some(([method]) => method === 'model.infer')).toBe(false);
    // 只有一块棋盘：木纹底 + 32 个棋子，不再有「棋盘 / 设备」标签。
    expect(document.querySelector('.pikafish-device-backdrop')).not.toBeNull();
    expect(document.querySelectorAll('.pikafish-device-piece.is-solid')).toHaveLength(32);
    expect(screen.queryByRole('button', { name: '设备' })).toBeNull();
    expect(screen.getByText('等待局面')).toBeInTheDocument();
  });

  it('没连设备时点「分析一次」直接分析当前局面，用设置里的深度和候选数', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(inferCalls().length).toBeGreaterThan(0));
    const input = inferCalls()[0]!;
    expect(input.fen).toBe(START_FEN);
    expect(input.depth).toBe(12);
    expect(input.multipv).toBe(3);
    // 推荐着法用中文走法显示（a3a4 = 兵九进一）。
    await waitFor(() => expect(screen.getAllByText('兵九进一').length).toBeGreaterThan(0));
    expect(within(screen.getByLabelText('候选变化')).getAllByRole('listitem')).toHaveLength(3);
    // 推荐着法画在同一块棋盘上。
    expect(document.querySelector('.pikafish-device-best')).not.toBeNull();
  });

  it('reports an invalid FEN', async () => {
    await renderApp();
    fireEvent.change(screen.getByLabelText('FEN'), { target: { value: 'not a position' } });
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    await waitFor(() => expect(screen.getByRole('alert')).not.toBeEmptyDOMElement());
  });

  it('persists a depth change through storage.set', async () => {
    await renderApp();
    fireEvent.change(screen.getByRole('slider', { name: 'AI水平' }), { target: { value: '4' } });
    expect(screen.getByRole('slider', { name: 'AI水平' })).toHaveAttribute('aria-valuetext', '传奇');
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('storage.set', {
        value: { depth: 24, multipv: 3 },
      }),
    );
  });

  it('没连设备时开始游戏、自动识别、自动走棋都不可点；轮到谁也不可选；「分析一次」可以分析当前局面', async () => {
    await renderApp();
    expect(screen.getByRole('button', { name: '分析一次' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '选取棋盘' })).toBeNull();
    expect(screen.getByRole('button', { name: '开始游戏' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '自动识别' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '自动走棋' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '轮到红' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '轮到黑' })).toBeDisabled();
  });

  it('连上设备后点「分析一次」：用引擎的棋盘模型识别并把局面搬到棋盘页', async () => {
    const rows = ['rnbakabnr', '.........', '.c.....c.', 'p.p.p.p.p', '.........', '.........', 'P.P.P.P.P', '.C.....C.', '.........', 'RNBAKABNR'];
    // 红炮 h2 → e2 之后的局面（棋盘页开局 → 识别后应该看到炮在 e2）。
    rows[7] = '.C..C....';
    invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
      if (method === 'storage.get') return Promise.resolve({ value: { depth: 12, multipv: 3 } });
      if (method === 'storage.set') return Promise.resolve({ saved: true });
      if (method === 'vision.chess') {
        return Promise.resolve({
          frameId: 'f1',
          width: 400,
          height: 800,
          imageBase64: 'AAAA',
          board: rows,
          camp: 'red',
          grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
          pieces: 32,
        });
      }
      if (method === 'model.infer') return Promise.resolve({ ...RESULT, fen: (params as { input: InferInput }).input.fen });
      return Promise.resolve({});
    });
    sdk = { ...sdk, invoke: invoke as unknown as ExtensionSdk['invoke'], context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    // 红炮在 h2（索引 70）；识别后挪到了 e2（索引 67）。
    expect(document.querySelector('[data-square="70"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(document.querySelector('[data-square="67"]')).not.toBeNull());
    expect(document.querySelector('[data-square="70"]')).toBeNull();
  });
  it('识别后「轮到谁」默认选我方；选敌方时不分析，选回我方立即分析', async () => {
    const rows = ['rnbakabnr', '.........', '.c.....c.', 'p.p.p.p.p', '.........', '.........', 'P.P.P.P.P', '.C..C....', '.........', 'RNBAKABNR'];
    invoke = vi.fn((method: string, params?: Record<string, unknown>) => {
      if (method === 'storage.get') return Promise.resolve({ value: { depth: 12, multipv: 3 } });
      if (method === 'storage.set') return Promise.resolve({ saved: true });
      if (method === 'vision.chess') {
        return Promise.resolve({
          frameId: 'f1',
          width: 400,
          height: 800,
          imageBase64: 'AAAA',
          board: rows,
          camp: 'red',
          grid: { x0: 0.1, y0: 0.2, dx: 0.1, dy: 0.07 },
          pieces: 32,
        });
      }
      if (method === 'model.infer') return Promise.resolve({ ...RESULT, fen: (params as { input: InferInput }).input.fen });
      return Promise.resolve({});
    });
    sdk = { ...sdk, invoke: invoke as unknown as ExtensionSdk['invoke'], context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    expect(screen.getByRole('radio', { name: '轮到红' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '分析一次' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: '轮到红' })).toBeChecked());
    expect(screen.getByRole('img', { name: '我方执红' })).toBeInTheDocument();
    await waitFor(() => expect(inferCalls()).toHaveLength(1));
    fireEvent.click(screen.getByRole('radio', { name: '轮到黑' }));
    expect(screen.getByRole('radio', { name: '轮到黑' })).toBeChecked();
    expect(inferCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: '轮到红' }));
    expect(screen.getByRole('radio', { name: '轮到红' })).toBeChecked();
    await waitFor(() => expect(inferCalls()).toHaveLength(2));
  });
  it('背景可在插画与背景图之间切换，并和分析设置一起存档而不互相覆盖', async () => {
    await renderApp();
    expect(screen.queryByTestId('pikafish-background')).toBeNull();
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'illustration' } });
    expect(screen.getByTestId('pikafish-background')).toHaveAttribute('data-mode', 'illustration');
    fireEvent.change(screen.getByLabelText('背景图片'), { target: { value: 'ink' } });
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'wallpaper' } });
    expect(screen.getByTestId('pikafish-background')).toHaveAttribute('data-mode', 'wallpaper');
    expect(screen.getByTestId('pikafish-background')).toHaveAttribute('data-image', 'ink');
    await waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith('storage.set', {
        value: { background: { mode: 'wallpaper', image: 'ink' }, depth: 12, multipv: 3 },
      }),
    );
    fireEvent.change(screen.getByRole('slider', { name: 'AI水平' }), { target: { value: '3' } });
    await waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith('storage.set', {
        value: { background: { mode: 'wallpaper', image: 'ink' }, depth: 20, multipv: 3 },
      }),
    );
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'off' } });
    expect(screen.queryByTestId('pikafish-background')).toBeNull();
  });
  it('开始游戏同时打开自动识别和自动走棋，再点就是停止', async () => {
    sdk = { ...sdk, context: { device: { id: 'dev', name: 'Phone' } } };
    await renderApp();
    const start = screen.getByRole('button', { name: '开始游戏' });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    expect(screen.getByRole('checkbox', { name: '自动走棋' })).toBeChecked();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '自动识别' })).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(screen.getByRole('checkbox', { name: '自动走棋' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: '开始游戏' })).toBeInTheDocument();
  });

  it('工具栏里没有摆棋、撤销、重开、翻转这些手动操作', async () => {
    await renderApp();
    for (const name of ['摆棋', '撤销', '重开', '翻转']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('group', { name: '摆棋棋子' })).toBeNull();
  });
});

describe('Pikafish layout specs', () => {
  it('registers separate wide and narrow panel ratios', () => {
    expect(PIKAFISH_LAYOUT.id).toBe('gamepilot.layout.pikafish.v1');
    expect(PIKAFISH_LAYOUT.panels).toEqual({ board: 68, side: 32 });
    expect(PIKAFISH_NARROW_LAYOUT.id).toBe('gamepilot.layout.pikafish.narrow.v1');
    expect(PIKAFISH_NARROW_LAYOUT.panels).toEqual({ board: 62, side: 38 });
  });
});
