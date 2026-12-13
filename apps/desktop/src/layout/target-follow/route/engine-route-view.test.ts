import { describe, expect, it } from 'vitest';
import type { TargetRouteView } from '@/lib/rpc/nav-target';
import { DEPTH_MAX_AGE_MS, ENGINE_ROUTE_MAX_AGE_MS, controlSummary, engineFrame } from './engine-route-view';

const sector = { distance: 50, blockedRatio: 0, warningRatio: 0, validRatio: 1 };
const bytes = (values: number[]) => btoa(String.fromCharCode(...values));
const view = (over: Partial<TargetRouteView> = {}): TargetRouteView => ({
  status: 'ok', reason: '', goal: [.5, .2], points: [[.5, .9], [.5, .2]], startConnector: null, perspective: [.8, .3],
  grid: { width: 2, height: 2, data: bytes([1, 0, 1, 1]) }, groundMesh: '', inferredGroundMesh: '', size: [640, 360], depthSize: [256, 144], command: [0, -1],
  ageMs: 100, latencyMs: 300, timings: { depthMs: 120, segmentationMs: 340, segmentationWaitMs: 0, planMs: 8, cycleMs: 520 }, control: null, depthImage: 'data:image/png;base64,D', avoidanceImage: 'data:image/png;base64,A',
  avoidance: { left: sector, center: sector, right: sector, decision: 'forward', reason: 'center_clear' }, ...over,
});

describe('engineFrame', () => {
  it('maps the engine route and frame into what the preview renders', () => {
    const frame = engineFrame(view());
    expect(frame.route).toMatchObject({ status: 'ok', goal: [.5, .2], points: [[.5, .9], [.5, .2]], perspective: [.8, .3] });
    expect([...frame.route.grid!.safe]).toEqual([1, 0, 1, 1]);
    expect(frame.depth).toMatchObject({ width: 256, height: 144, imageWidth: 640, imageHeight: 360, image: 'data:image/png;base64,D' });
    expect(frame.fresh).toBe(true);
  });
  it('marks a route older than the steering window as stale', () => {
    expect(engineFrame(view({ ageMs: ENGINE_ROUTE_MAX_AGE_MS })).fresh).toBe(true);
    expect(engineFrame(view({ ageMs: ENGINE_ROUTE_MAX_AGE_MS + 1 })).fresh).toBe(false);
  });
  it('drops a grid whose size does not match instead of drawing a wrong clip', () => {
    expect(engineFrame(view({ grid: { width: 3, height: 2, data: bytes([1, 0, 1, 1]) } })).route.grid).toBeUndefined();
  });
  it('keeps a failed plan visible with its reason and no path', () => {
    const frame = engineFrame(view({ status: 'blocked', reason: '人物脚底前方未识别到路面', points: [], goal: null, perspective: null, grid: null }));
    expect(frame.route).toMatchObject({ status: 'blocked', reason: '人物脚底前方未识别到路面', points: [] });
    expect(frame.route.goal).toBeUndefined();
  });
});

describe('ground mesh', () => {
  it('carries both perspective grids through to what the overlay draws', () => {
    const route = engineFrame(view({ groundMesh: 'M0.1,0.2L0.3,0.4', inferredGroundMesh: 'M0.5,0.6L0.7,0.8' })).route;
    expect(route.groundMesh).toBe('M0.1,0.2L0.3,0.4');
    expect(route.inferredGroundMesh).toBe('M0.5,0.6L0.7,0.8');
  });
  it('leaves them out when the engine drew none, instead of passing empty paths', () => {
    const route = engineFrame(view({ groundMesh: '', inferredGroundMesh: '' })).route;
    expect(route).not.toHaveProperty('groundMesh');
    expect(route).not.toHaveProperty('inferredGroundMesh');
  });
});

describe('controlSummary', () => {
  const control = (state: string, over: Partial<NonNullable<TargetRouteView['control']>> = {}) => ({ state, reason: null, routeReason: null, latencyMs: null, ...over });
  it('is silent while the character is moving along the route', () => {
    expect(controlSummary(view({ control: control('route'), command: [0, -1] }))).toBeNull();
    expect(controlSummary(view({ control: null }))).toBeNull(); // a preview steers nothing and claims nothing
  });
  it('says the route has no direction when it is followed but no key is held', () => {
    expect(controlSummary(view({ control: control('route'), command: [0, 0] }))).toBe('路线上没有可前进的方向');
  });
  it('names stale depth with the measured latency and the limit', () => {
    expect(controlSummary(view({ control: control('stale_depth', { latencyMs: 2650 }) }))).toBe(`不前进：深度已过期（延迟 2650 ms，上限 ${DEPTH_MAX_AGE_MS} ms）`);
  });
  it('gives the planner reason when there is no route, and a fallback when it has none', () => {
    expect(controlSummary(view({ control: control('no_route', { routeReason: '前方无可行路线' }) }))).toBe('不前进：前方无可行路线');
    expect(controlSummary(view({ control: control('no_route') }))).toBe('不前进：没有可走的路线');
  });
  it('says the models have not answered yet while warming up', () => {
    expect(controlSummary(view({ control: control('awaiting_depth') }))).toBe('等待深度和分割结果');
  });
});
