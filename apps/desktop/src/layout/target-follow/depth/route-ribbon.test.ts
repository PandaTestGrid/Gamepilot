import { expect, it } from 'vitest';
import { routeRibbon, routeSafeClip } from './route-ribbon';
it('scales ribbon width using observed relative depth toward the head', () => {
  const path = routeRibbon({ status: 'ok', reason: '', points: [[.5, .9], [.5, .2]], perspective: [.9, .1] }, 100, 100);
  const values = path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  const near = Math.abs(values[0]! - 50), far = Math.abs(values[2]! - 50);
  expect(near).toBeGreaterThan(far * 3);
  expect(path.endsWith('Z')).toBe(true);
});
it('does not produce a ribbon from missing or solitary points', () => {
  expect(routeRibbon({ status: 'ok', reason: '', points: [[.5, .9]] }, 100, 100)).toBe('');
});


it('clips the safe grid with one rectangle per run, covering exactly the safe cells', () => {
  const safe = Uint8Array.from([1, 1, 0, 1, 1, 1, 0, 0, 1, 0, 0, 1]);
  const clip = routeSafeClip({ status: 'ok', reason: '', points: [], grid: { width: 4, height: 3, safe } }, 40, 30);
  const rects = [...clip.matchAll(/M([\d.]+),([\d.]+)h([\d.]+)v([\d.]+)h-([\d.]+)Z/g)].map(m => ({ x: +m[1]!, y: +m[2]!, w: +m[3]!, h: +m[4]! }));
  // Rows: [1,1,0,1] -> 2 runs, [1,1,0,0] -> 1 run, [1,0,0,1] -> 2 runs.
  expect(rects).toHaveLength(5);
  expect(rects.reduce((sum, r) => sum + r.w * r.h, 0)).toBe(safe.reduce((sum, v) => sum + v, 0) * 10 * 10);
  // Same cells as before: every safe cell centre is inside a rectangle, no unsafe one is.
  for (let i = 0; i < safe.length; i += 1) {
    const cx = (i % 4) * 10 + 5, cy = Math.floor(i / 4) * 10 + 5;
    expect(rects.some(r => cx > r.x && cx < r.x + r.w && cy > r.y && cy < r.y + r.h)).toBe(Boolean(safe[i]));
  }
});
