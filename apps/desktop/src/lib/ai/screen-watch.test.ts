import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationFrame } from './http-automation';
import { ScreenWatch, screenChangeRatio, type ScreenWatchMode } from './screen-watch';

function frame(index: number): AutomationFrame {
  return { index, ts: index / 10, dataUrl: `frame-${index}` };
}
function tiles(count: number, value = 20): Uint8Array {
  return new Uint8Array(64 * 36).fill(value, 64, 64 + count);
}
function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}
const watches: ScreenWatch[] = [];
function fixture(initial: ScreenWatchMode, changed = 500) {
  let mode = initial;
  let seq = 0;
  const capture = vi.fn<(signal: AbortSignal) => Promise<AutomationFrame>>(() => Promise.resolve(frame(++seq)));
  const sample = vi.fn((image: AutomationFrame) => Promise.resolve(tiles(image.index % 2 ? 0 : changed)));
  const onProbe = vi.fn<(image: AutomationFrame, ratio: number) => Promise<boolean>>(() => Promise.resolve(false));
  const onArchive = vi.fn<(image: AutomationFrame, ratio: number) => void>();
  const watch = new ScreenWatch({ capture, sample, onProbe, onArchive, mode: () => mode });
  watches.push(watch);
  return { watch, capture, sample, onProbe, onArchive, setMode: (next: ScreenWatchMode) => { mode = next; } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  for (const watch of watches.splice(0)) watch.stop();
  vi.useRealTimers();
});
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('visual activity detector', () => {
  it('ignores top edge and bottom companion region, counts changed cells rather than their bounding box', () => {
    const base = tiles(0);
    const next = base.slice();
    next.fill(255, 0, 64);
    next.fill(255, 27 * 64 + 14, 27 * 64 + 49);
    next[64] = 14;
    next[65] = 15;
    next[35 * 64 + 63] = 16;
    expect(screenChangeRatio(base, next)).toBeCloseTo(2 / (35 * 64), 8);
    expect(screenChangeRatio(next, base)).toBe(screenChangeRatio(base, next));
    expect(screenChangeRatio(base, base)).toBe(0);
    expect(() => screenChangeRatio(new Uint8Array(8), base)).toThrow();
  });
  it('does not treat the first frame or an unchanged image as a notification', async () => {
    const s = fixture('idle', 0);
    s.watch.start(); s.watch.start(); await advance(1800);
    expect(s.capture.mock.calls.length).toBeGreaterThan(1);
    expect(s.onProbe).not.toHaveBeenCalled();
    expect(s.watch.drain()).toEqual([]);
  });
  it('enforces idle 3% floor and post-action cooldown', async () => {
    const s = fixture('idle', 67);
    s.watch.start(); await advance(1500);
    expect(s.onProbe).not.toHaveBeenCalled();
    s.sample.mockImplementation((f) => Promise.resolve(tiles(f.index % 2 ? 0 : 68)));
    s.watch.actionFinished(); await advance(799);
    expect(s.onProbe).not.toHaveBeenCalled();
    await advance(600);
    expect(s.onProbe).toHaveBeenCalledTimes(1);
    expect(s.onProbe.mock.calls[0]?.[1]).toBeCloseTo(68 / 2240, 6);
  });
  it('backs off after 3 noops and stops idle inference after 6 until fresh user input', async () => {
    const s = fixture('idle'); s.watch.start(); await advance(2000);
    expect(s.onProbe).toHaveBeenCalledTimes(3);
    await advance(5000); expect(s.onProbe).toHaveBeenCalledTimes(3);
    await advance(16_000); expect(s.onProbe).toHaveBeenCalledTimes(6);
    await advance(10_000); expect(s.onProbe).toHaveBeenCalledTimes(6);
    const archived = s.watch.drain();
    expect(archived.length).toBeGreaterThan(0);
    expect(archived.length).toBeLessThanOrEqual(3);
    s.watch.userInput(); await advance(800);
    expect(s.onProbe.mock.calls.length).toBeGreaterThan(6);
  });
  it('raises the idle threshold to 15% after three noops', async () => {
    const s = fixture('idle', 224); s.watch.start(); await advance(10_000);
    expect(s.onProbe).toHaveBeenCalledTimes(3);
    s.sample.mockImplementation((f) => Promise.resolve(tiles(f.index % 2 ? 0 : 450)));
    await advance(1200); expect(s.onProbe).toHaveBeenCalledTimes(4);
  });
  it('a real probe response restores normal idle cadence', async () => {
    const s = fixture('idle');
    s.onProbe.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    s.watch.start(); await advance(2600);
    expect(s.onProbe.mock.calls.length).toBeGreaterThan(3);
  });
  it('suppresses speech and paused frames; active samples are retained, not sent to the idle model', async () => {
    const s = fixture('speaking'); s.watch.start(); await advance(1300);
    s.setMode('paused'); await advance(1200);
    expect(s.onProbe).not.toHaveBeenCalled();
    expect(s.watch.drain()).toEqual([]);
    s.setMode('active'); await advance(1000);
    expect(s.watch.drain().length).toBeGreaterThan(1);
    expect(s.onProbe).not.toHaveBeenCalled();
  });
  it('captures active changes at 120 ms, comparing 1.2% rather than idle 3%', async () => {
    const s = fixture('active', 27); s.watch.start(); await advance(119);
    expect(s.watch.drain()).toEqual([]);
    await advance(1); expect(s.watch.drain()).toEqual([frame(2)]);
    s.sample.mockImplementation((f) => Promise.resolve(tiles(f.index % 2 ? 0 : 26)));
    await advance(120); s.watch.drain(); await advance(500);
    expect(s.watch.drain()).toEqual([]);
  });
  it('uses a separate 220 ms, 1.5% thinking gate and keeps temporal order', async () => {
    const s = fixture('thinking', 34); s.watch.start(); await advance(219);
    expect(s.watch.drain()).toEqual([]);
    await advance(441); expect(s.watch.drain()).toEqual([frame(2), frame(3), frame(4)]);
    expect(s.watch.drain()).toEqual([]);
    const quiet = fixture('thinking', 33); quiet.watch.start(); await advance(1100);
    expect(quiet.watch.drain()).toEqual([]);
  });
  it('drops old/replayed frames and bounds the motion queue to its newest 24', async () => {
    const s = fixture('active');
    s.capture.mockResolvedValueOnce(frame(1)).mockResolvedValueOnce(frame(2)).mockResolvedValueOnce(frame(1));
    s.watch.start(); await advance(240);
    expect(s.watch.drain()).toEqual([frame(2)]);
    await advance(6000);
    const frames = s.watch.drain();
    expect(frames).toHaveLength(24);
    expect(frames.every((value, i) => !i || value.index > frames[i - 1]!.index)).toBe(true);
  });
});

describe('watch scheduling and interruption', () => {
  it('wakes immediately on user input and clears pending timeout', async () => {
    const s = fixture('active'); s.watch.start();
    const woke = vi.fn(); const waiting = s.watch.wait(2500, new AbortController().signal).then(woke);
    await advance(25); s.watch.userInput(); await waiting;
    expect(woke).toHaveBeenCalledTimes(1);
    s.watch.stop(); expect(vi.getTimerCount()).toBe(0);
  });
  it('coalesces visual motion for at most 180 ms then wakes a wait', async () => {
    const s = fixture('active'); s.watch.start();
    const woke = vi.fn(); const waiting = s.watch.wait(2000, new AbortController().signal).then(woke);
    await advance(299); expect(woke).not.toHaveBeenCalled();
    await advance(1); await waiting;
    expect(s.watch.drain()).toEqual([frame(2), frame(3)]);
    expect(woke).toHaveBeenCalledOnce();
  });
  it('does not extend a wait beyond its deadline, even for ongoing motion', async () => {
    const s = fixture('active'); s.watch.start(); await advance(120);
    const woke = vi.fn(); const waiting = s.watch.wait(2000, new AbortController().signal).then(woke);
    await advance(549); expect(woke).not.toHaveBeenCalled();
    await advance(1); await waiting; expect(woke).toHaveBeenCalledOnce();
    s.watch.drain();
    const short = s.watch.wait(55, new AbortController().signal);
    await advance(55); await short;
  });
  it('rejects waits on cancellation, stop and pre-aborted signals without orphaned timers', async () => {
    const s = fixture('active'); s.watch.start();
    const abort = new AbortController();
    const first = expect(s.watch.wait(500, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    abort.abort(); await first;
    await expect(s.watch.wait(500, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const second = expect(s.watch.wait(500, new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' });
    s.watch.stop(); await second;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('never overlaps captures, ignores late results after stop and restarts with a fresh baseline', async () => {
    const s = fixture('active'); const blocked = deferred<AutomationFrame>();
    s.capture.mockReturnValueOnce(blocked.promise);
    s.watch.start(); await advance(2000);
    expect(s.capture).toHaveBeenCalledOnce();
    s.watch.stop(); expect(s.capture.mock.calls[0]?.[0].aborted).toBe(true);
    blocked.resolve(frame(999)); await advance(0);
    expect(s.sample).not.toHaveBeenCalled();
    s.watch.start(); await advance(120);
    expect(s.watch.drain()).toEqual([frame(2)]);
  });
  it('does not block active captures on a slow idle probe or start a second probe', async () => {
    const s = fixture('idle'); const pending = deferred<boolean>();
    s.onProbe.mockReturnValueOnce(pending.promise);
    s.watch.start(); await advance(2200);
    expect(s.onProbe).toHaveBeenCalledOnce();
    s.setMode('active'); await advance(1400);
    expect(s.watch.drain().length).toBeGreaterThan(1);
    pending.resolve(false); await advance(0);
  });
  it('recovers from transient capture, decode and probe errors', async () => {
    const s = fixture('idle');
    s.capture.mockRejectedValueOnce(new Error('read'));
    s.sample.mockRejectedValueOnce(new Error('decode'));
    s.onProbe.mockRejectedValueOnce(new Error('unavailable'));
    s.watch.start(); await advance(3600);
    expect(s.onProbe.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('archives thought-time motion frames and significant idle fallback frames', async () => {
    const thinking = fixture('thinking', 500);
    thinking.watch.start();
    await advance(300);
    expect(thinking.onArchive).toHaveBeenCalledTimes(1);
    expect(thinking.onArchive.mock.calls[0]?.[0].index).toBe(2);
    expect(thinking.onArchive.mock.calls[0]?.[1]).toBeGreaterThan(0.015);

    const idle = fixture('idle');
    idle.watch.start();
    await advance(2000);
    expect(idle.onProbe).toHaveBeenCalledTimes(3);
    await advance(5000);
    expect(idle.onProbe).toHaveBeenCalledTimes(3);
    await advance(16_000);
    expect(idle.onProbe).toHaveBeenCalledTimes(6);
    // After six noops only a large local change is archived, without an LLM probe.
    expect(idle.onArchive.mock.calls.length).toBeGreaterThan(0);
    expect(idle.onProbe).toHaveBeenCalledTimes(6);
  });
});
