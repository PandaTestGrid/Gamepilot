import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gameState } from '../douzero-extension-vendor/game-state';
import type { ButtonPoints, Detection, ExtensionSdk } from './sdk';
import {
  ANALYZE_RETRY_MS,
  ANALYZE_TRIES,
  BUSY_DELAY_MS,
  LANDING_MS,
  PASS_SETTLE_MS,
  PLAY_DELAY_MS,
  RESUME_MS,
  RESUMES,
  TAP_GAP_MS,
  useAutoplay,
  type AutoplayAssistant,
} from './use-autoplay';

type Game = ReturnType<typeof gameState.createGame>;

const dev = { id: 'dev', name: 'Phone' };
const BUTTONS: ButtonPoints = { play: { x: 0.8, y: 0.9 }, pass: { x: 0.3, y: 0.9 } };
const SIZE = { width: 1000, height: 2000 };
let invoke: ReturnType<typeof vi.fn>;
let sdk: ExtensionSdk;
let analyze: ReturnType<typeof vi.fn>;
let toggle: ReturnType<typeof vi.fn>;
let manual: ReturnType<typeof vi.fn>;

/** 我是农民，地主在下家；下家出 5、上家出 6，轮到我。手里有两张 3、一张 7。 */
function myTurnGame(): Game {
  const start = gameState.createGame({
    landlord: 'down',
    initialHand: [3, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 14, 17, 17, 20],
    bottom: [3, 4, 5],
  });
  return gameState.recordPlay(gameState.recordPlay(start, 'down', [5]), 'up', [6]);
}

/** 手牌区检测框：像素坐标，从左到右每张间隔 30px，框盖住露出来的那个角。 */
function detectionsFor(hand: number[]): Detection[] {
  const label = (rank: number): string =>
    ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 17: '2', 20: '小王', 30: '大王' } as Record<number, string>)[rank] ??
    String(rank);
  return hand.map((rank, index) => ({
    label: label(rank),
    confidence: 0.95,
    regionId: 'hand' as const,
    box: { x: 30 * index, y: 1600, width: 40, height: 200 },
  }));
}

/** 第 index 张手牌框中心的归一化坐标。 */
const centerOf = (index: number): { x: number; y: number } => ({ x: (30 * index + 20) / 1000, y: 1700 / 2000 });

interface Over {
  game?: Game | null;
  live?: number[];
  advice?: { action: number[] } | null;
  buttons?: ButtonPoints | undefined;
  device?: typeof dev | null;
  busy?: boolean;
  running?: boolean;
  error?: string;
  detections?: Detection[];
}

function props(over: Over = {}) {
  const game = over.game === undefined ? myTurnGame() : over.game;
  const live = over.live ?? game?.hand ?? [];
  return {
    assistant: {
      device: over.device === undefined ? dev : over.device,
      settings: { regions: {}, buttons: 'buttons' in over ? over.buttons : BUTTONS },
      frame: { frameId: 'f', ...SIZE, imageBase64: '', detections: over.detections ?? detectionsFor(live) },
      latest: { hand: live.slice() },
      game,
      running: over.running ?? true,
      busy: over.busy ?? false,
      error: over.error ?? '',
      advice: over.advice ? { value: 0.5, candidates: [], ...over.advice } : null,
      adviceBusy: false,
      analyze,
      toggle,
      manual,
    } as unknown as AutoplayAssistant,
  };
}

function setup(initial = props(), tapDelayMs?: number) {
  return renderHook((value: ReturnType<typeof props>) => useAutoplay(sdk, value.assistant, tapDelayMs), {
    initialProps: initial,
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;
const taps = (): { x: number; y: number }[] =>
  invoke.mock.calls
    .filter(([method]) => method === 'device.tap')
    .map(([, payload]) => ({ x: round((payload as { x: number }).x), y: round((payload as { y: number }).y) }));

const SELECT_MS = TAP_GAP_MS + PLAY_DELAY_MS;

beforeEach(() => {
  vi.useFakeTimers();
  analyze = vi.fn(() => Promise.resolve());
  toggle = vi.fn();
  manual = vi.fn();
  invoke = vi.fn(() => Promise.resolve({ tapped: true }));
  sdk = {
    context: { device: dev },
    invoke: invoke as ExtensionSdk['invoke'],
    onContextChanged: () => () => undefined,
  };
});

afterEach(() => vi.useRealTimers());

it('没有设备时不能开启；没校准出牌按钮时提示先校准', () => {
  const none = setup(props({ device: null }));
  act(() => none.result.current.setEnabled(true));
  expect(none.result.current.enabled).toBe(false);
  expect(none.result.current.error).toBe('先选择并连接设备');

  const bare = setup(props({ buttons: undefined }));
  act(() => bare.result.current.setEnabled(true));
  expect(bare.result.current.enabled).toBe(false);
  expect(bare.result.current.error).toBe('先校准出牌按钮');
  expect(invoke).not.toHaveBeenCalled();
});

it('开启时打开持续识别；已经在识别就不重复切换', () => {
  const idle = setup(props({ running: false }));
  act(() => idle.result.current.setEnabled(true));
  expect(toggle).toHaveBeenCalledTimes(1);

  toggle.mockClear();
  const on = setup(props({ running: true }));
  act(() => on.result.current.setEnabled(true));
  expect(toggle).not.toHaveBeenCalled();
});

it('识别被暂停后过一会儿自动恢复；连续起不来就停下并说明', async () => {
  const { result: hook } = setup(props({ running: false, advice: null, busy: true, error: '请先添加识别区域' }));
  act(() => hook.current.setEnabled(true));
  expect(toggle).toHaveBeenCalledTimes(1);
  await advance(RESUME_MS + 5);
  expect(toggle).toHaveBeenCalledTimes(2);
  expect(hook.current.enabled).toBe(true);
  for (let i = 0; i < RESUMES - 1; i += 1) await advance(RESUME_MS + 5);
  expect(toggle).toHaveBeenCalledTimes(1 + RESUMES);
  await advance(RESUME_MS + 5);
  expect(toggle).toHaveBeenCalledTimes(1 + RESUMES);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('请先添加识别区域，已停止自动出牌');
});

it('轮到我方：先分析一次，建议到了逐张点牌（每张一次），再点出牌，手牌少了就计一步', async () => {
  const { result: hook, rerender } = setup();
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(analyze).toHaveBeenCalledTimes(1);
  expect(hook.current.phase).toBe('idle');
  expect(taps()).toHaveLength(0);

  // 建议：打出 7（手牌里第 5 张）。
  rerender(props({ advice: { action: [7] } }));
  await advance(0);
  expect(taps()).toEqual([centerOf(5)]);
  expect(hook.current.phase).toBe('selecting');
  await advance(SELECT_MS + 5);
  expect(taps()).toEqual([centerOf(5), BUTTONS.play]);
  expect(hook.current.phase).toBe('verifying');

  const game = myTurnGame();
  const rest = game.hand.filter((rank) => rank !== 7);
  rerender(props({ advice: { action: [7] }, live: rest }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.phase).toBe('idle');
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');

  // 同一个状态不会再出第二次。
  rerender(props({ advice: { action: [7] }, live: rest }));
  await advance(LANDING_MS * 2);
  expect(taps()).toHaveLength(2);
  expect(analyze).toHaveBeenCalledTimes(1);
});

it('历史里多了我们自己的出牌也算打出去了（手牌识别没更新时）', async () => {
  const { result: hook, rerender } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(SELECT_MS + 5);
  rerender(props({ advice: { action: [7] }, game: gameState.recordPlay(myTurnGame(), 'self', [7]) }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.phase).toBe('idle');
});

it('重复点数：两张 3 点两个不同的框（左到右），再点出牌', async () => {
  const { result: hook } = setup(props({ advice: { action: [3, 3] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(taps()).toEqual([centerOf(0)]);
  await advance(TAP_GAP_MS);
  expect(taps()).toEqual([centerOf(0), centerOf(1)]);
  await advance(TAP_GAP_MS + PLAY_DELAY_MS + 5);
  expect(taps()).toEqual([centerOf(0), centerOf(1), BUTTONS.play]);
});

it('可以调整点牌间隔', async () => {
  const { result: hook } = setup(props({ advice: { action: [3, 3] } }), 500);
  act(() => hook.current.setEnabled(true));
  await advance(TAP_GAP_MS + 10);
  expect(taps()).toHaveLength(1);
  await advance(500);
  expect(taps()).toHaveLength(2);
});

it('不出：只点不出按钮；牌局没变化就自己记一次不出，计一步', async () => {
  const { result: hook } = setup(props({ advice: { action: [] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(taps()).toEqual([BUTTONS.pass]);
  expect(hook.current.phase).toBe('verifying');
  await advance(PASS_SETTLE_MS + 5);
  expect(manual).toHaveBeenCalledWith('self', [], true);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.enabled).toBe(true);
});

it('不出：牌局已经记下了（不再是我方回合）就不重复记录', async () => {
  const { result: hook, rerender } = setup(props({ advice: { action: [] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  rerender(props({ advice: { action: [] }, game: gameState.recordPass(myTurnGame(), 'self') }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  await advance(PASS_SETTLE_MS * 2);
  expect(manual).not.toHaveBeenCalled();
});

it('需要不出却没校准不出按钮：停止并提示', async () => {
  const { result: hook } = setup(props({ advice: { action: [] }, buttons: { play: BUTTONS.play } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('先校准不出按钮');
  expect(taps()).toHaveLength(0);
});

it('手牌里找不到要出的牌：一次都不点，停止并说明', async () => {
  const { result: hook } = setup(props({ advice: { action: [14, 14, 14] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('找不到要出的牌，已停止自动出牌');
  expect(taps()).toHaveLength(0);
});

it('点击缺权限：停止并提示更新扩展', async () => {
  invoke.mockRejectedValue(new Error('Extension permission denied'));
  const { result: hook } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('扩展缺少 device.input 权限，请更新扩展');
});

it('其它点击错误：停止并带上原因', async () => {
  invoke.mockRejectedValue(new Error('device offline'));
  const { result: hook } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('device offline，已停止自动出牌');
});

it('点击通道忙是暂时的：稍等重试，不会因此停掉', async () => {
  invoke.mockRejectedValueOnce(new Error('Extension device input is busy')).mockResolvedValue({ tapped: true });
  const { result: hook } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  await advance(BUSY_DELAY_MS + 5);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  // 重试的是同一张牌，不是第二张。
  expect(taps()).toEqual([centerOf(5), centerOf(5)]);
});

it('没生效：只重点一次出牌按钮（不再点牌），仍没有就停止', async () => {
  const { result: hook } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(SELECT_MS + 5);
  expect(taps()).toEqual([centerOf(5), BUTTONS.play]);
  await advance(LANDING_MS + 5);
  expect(hook.current.attempt).toBe(2);
  expect(taps()).toEqual([centerOf(5), BUTTONS.play, BUTTONS.play]);
  expect(hook.current.enabled).toBe(true);
  await advance(LANDING_MS + 5);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('出牌没有生效，已停止自动出牌');
  expect(taps()).toHaveLength(3);
});

it('重试那一下之后生效了：计一步', async () => {
  const { result: hook, rerender } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(SELECT_MS + LANDING_MS + 10);
  expect(hook.current.attempt).toBe(2);
  const rest = myTurnGame().hand.filter((rank) => rank !== 7);
  rerender(props({ advice: { action: [7] }, live: rest }));
  await advance(0);
  expect(hook.current.steps).toBe(1);
  expect(hook.current.attempt).toBe(1);
  expect(hook.current.enabled).toBe(true);
});

it('点牌途中牌桌变了（对手/回合变了）：放弃这一步，不再点，也不关自动出牌', async () => {
  const { result: hook, rerender } = setup(props({ advice: { action: [3, 3] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(taps()).toHaveLength(1);
  const moved = gameState.correct(myTurnGame(), { history: myTurnGame().history.slice(0, 1) });
  expect(moved.turn).toBe('up');
  rerender(props({ advice: { action: [3, 3] }, game: moved }));
  await advance(SELECT_MS + LANDING_MS);
  expect(taps()).toHaveLength(1);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.error).toBe('');
  expect(hook.current.phase).toBe('idle');
});

it('等待生效时手牌变得不一样（不是我们打出去的）：放弃这一步，不再点按钮', async () => {
  const { result: hook, rerender } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(SELECT_MS + 5);
  expect(taps()).toHaveLength(2);
  const game = myTurnGame();
  const other: Game = { ...game, hand: [...game.hand.slice(0, -1), 17] };
  rerender(props({ advice: { action: [7] }, game: other }));
  await advance(LANDING_MS * 2);
  expect(taps()).toHaveLength(2);
  expect(hook.current.enabled).toBe(true);
  expect(hook.current.phase).toBe('idle');
  expect(hook.current.error).toBe('');
});

it('放弃之后新局面一来就重新分析、重新出手', async () => {
  const { result: hook, rerender } = setup(props({ advice: { action: [3, 3] } }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  const first = myTurnGame();
  const moved = gameState.correct(first, { history: first.history.slice(0, 1) });
  rerender(props({ advice: { action: [3, 3] }, game: moved }));
  await advance(SELECT_MS);
  expect(taps()).toHaveLength(1);
  // 再轮到我方：历史不同的新状态，没有建议 → 重新分析。
  const again = gameState.recordPlay(moved, 'up', [8]);
  expect(again.turn).toBe('self');
  rerender(props({ advice: null, game: again }));
  await advance(0);
  expect(analyze).toHaveBeenCalledTimes(1);
  rerender(props({ advice: { action: [4] }, game: again }));
  await advance(0);
  expect(taps()).toHaveLength(2);
});

it('同一个牌局状态只分析一次：画面帧变化、重复渲染都不会再触发', async () => {
  const { result: hook, rerender } = setup(props({ advice: null }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(analyze).toHaveBeenCalledTimes(1);
  // 建议到了（出牌过程中不会再分析）。
  rerender(props({ advice: { action: [7] }, game: { ...myTurnGame(), frameId: 42, timestamp: 9 } }));
  await advance(0);
  for (let i = 0; i < 3; i += 1) {
    rerender(props({ advice: { action: [7] }, game: { ...myTurnGame(), frameId: 50 + i, timestamp: 9 + i } }));
    await advance(ANALYZE_RETRY_MS);
  }
  expect(analyze).toHaveBeenCalledTimes(1);
});

it('识别忙的时候不分析，安静后才分析', async () => {
  const { result: hook, rerender } = setup(props({ busy: true }));
  act(() => hook.current.setEnabled(true));
  await advance(10);
  expect(analyze).not.toHaveBeenCalled();
  rerender(props({ busy: false }));
  await advance(0);
  expect(analyze).toHaveBeenCalledTimes(1);
});

it('分析没拿到建议：隔一会儿再试，最多 ANALYZE_TRIES 次，仍不行就停止并带上原因', async () => {
  const { result: hook, rerender } = setup(props({ error: '画面已过期，请重新采样' }));
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(analyze).toHaveBeenCalledTimes(1);
  await advance(ANALYZE_RETRY_MS + 5);
  rerender(props({ error: '画面已过期，请重新采样' }));
  expect(analyze).toHaveBeenCalledTimes(2);
  await advance(ANALYZE_RETRY_MS + 5);
  expect(analyze).toHaveBeenCalledTimes(ANALYZE_TRIES);
  await advance(ANALYZE_RETRY_MS + 5);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('画面已过期，请重新采样，已停止自动出牌');
  expect(analyze).toHaveBeenCalledTimes(ANALYZE_TRIES);
});

it('不是我方回合、牌局结束、没有牌局时不出手也不分析', async () => {
  const farmer = myTurnGame();
  const theirs = gameState.recordPlay(farmer, 'self', [7]);
  expect(theirs.turn).toBe('down');
  const waiting = setup(props({ game: theirs, advice: { action: [4] } }));
  act(() => waiting.result.current.setEnabled(true));
  await advance(LANDING_MS);
  expect(waiting.result.current.myTurn).toBe(false);
  expect(analyze).not.toHaveBeenCalled();
  expect(taps()).toHaveLength(0);

  const none = setup(props({ game: null }));
  act(() => none.result.current.setEnabled(true));
  await advance(LANDING_MS);
  expect(analyze).not.toHaveBeenCalled();
  expect(none.result.current.enabled).toBe(true);

  const over = setup(props({ game: { ...farmer, over: true }, advice: { action: [4] } }));
  act(() => over.result.current.setEnabled(true));
  await advance(LANDING_MS);
  expect(taps()).toHaveLength(0);
});

it('没开启时不出手；关闭后进行中的出牌立即停止', async () => {
  const { result: hook } = setup(props({ advice: { action: [3, 3] } }));
  await advance(LANDING_MS);
  expect(taps()).toHaveLength(0);
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(taps()).toHaveLength(1);
  act(() => hook.current.setEnabled(false));
  await advance(LANDING_MS);
  expect(taps()).toHaveLength(1);
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.phase).toBe('idle');
});

it('设备断开：停止并说明', () => {
  const { result: hook, rerender } = setup(props({ advice: null, busy: true }));
  act(() => hook.current.setEnabled(true));
  expect(hook.current.enabled).toBe(true);
  rerender(props({ advice: null, busy: true, device: null }));
  expect(hook.current.enabled).toBe(false);
  expect(hook.current.error).toBe('设备已断开，已停止自动出牌');
});

it('停止后重新开启，同一个状态可以再出手', async () => {
  const { result: hook } = setup(props({ advice: { action: [7] } }));
  act(() => hook.current.setEnabled(true));
  await advance(SELECT_MS + 5);
  act(() => hook.current.setEnabled(false));
  expect(taps()).toHaveLength(2);
  act(() => hook.current.setEnabled(true));
  await advance(0);
  expect(taps()).toHaveLength(3);
});
