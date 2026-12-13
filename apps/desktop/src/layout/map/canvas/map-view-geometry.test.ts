import { describe, expect, it } from 'vitest';

import {
  INITIAL_VIEW,
  MAX_ZOOM,
  MIN_ZOOM,
  containsPoint,
  displayRect,
  hitNearest,
  viewportToMap,
  zoomAround,
} from './map-view-geometry';

it('keeps native 1:1 reachable and wheel-continuous for very large and small maps', () => {
  for (const side of [8192, 10]) {
    const viewport = { width: 300, height: 300 }, map = { width: side, height: side };
    const fit = displayRect(viewport, map, INITIAL_VIEW).scale;
    const actual = { zoom: 1 / fit, panX: 0, panY: 0 };
    expect(displayRect(viewport, map, actual).scale).toBeCloseTo(1);
    const next = zoomAround(actual, viewport, map, { x: 150, y: 150 }, 1.1);
    expect(displayRect(viewport, map, next).scale).toBeLessThanOrEqual(1.1);
    expect(displayRect(viewport, map, next).scale).toBeGreaterThanOrEqual(1);
  }
});
const VIEWPORT = { width: 500, height: 400 };
const MAP = { width: 1000, height: 800 };

describe('map-view-geometry', () => {
  it('默认按窗口等比适配并居中', () => {
    const rect = displayRect(VIEWPORT, MAP, INITIAL_VIEW);
    expect(rect.scale).toBeCloseTo((400 - 24) / 800);
    expect(rect.width).toBeCloseTo(1000 * rect.scale);
    expect(rect.left).toBeCloseTo((500 - rect.width) / 2);
    expect(rect.top).toBeCloseTo((400 - rect.height) / 2);
  });

  it('缩放以指针为锚：指针下的地图点缩放前后位置不变', () => {
    const cursor = { x: 180, y: 130 };
    const before = viewportToMap(cursor, displayRect(VIEWPORT, MAP, INITIAL_VIEW));
    const view = zoomAround(INITIAL_VIEW, VIEWPORT, MAP, cursor, 2);
    const after = viewportToMap(cursor, displayRect(VIEWPORT, MAP, view));
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('缩放被限制在 MIN_ZOOM..MAX_ZOOM', () => {
    let view = INITIAL_VIEW;
    for (let i = 0; i < 50; i += 1) {
      view = zoomAround(view, VIEWPORT, MAP, { x: 250, y: 200 }, 2);
    }
    expect(view.zoom).toBe(MAX_ZOOM);
    for (let i = 0; i < 50; i += 1) {
      view = zoomAround(view, VIEWPORT, MAP, { x: 250, y: 200 }, 0.5);
    }
    expect(view.zoom).toBe(MIN_ZOOM);
  });

  it('容器坐标换算成地图坐标，并能判断是否在图内', () => {
    const rect = displayRect(VIEWPORT, MAP, INITIAL_VIEW);
    const center = viewportToMap({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, rect);
    expect(center.x).toBeCloseTo(500);
    expect(center.y).toBeCloseTo(400);
    expect(containsPoint(center, MAP)).toBe(true);
    expect(containsPoint({ x: -1, y: 0 }, MAP)).toBe(false);
  });

  it('路点命中取半径内最近的一个，超出半径返回 null', () => {
    const points = [
      { id: 'a', x: 10, y: 10 },
      { id: 'b', x: 30, y: 10 },
    ];
    expect(hitNearest(points, { x: 12, y: 11 }, 5)?.id).toBe('a');
    expect(hitNearest(points, { x: 29, y: 10 }, 5)?.id).toBe('b');
    expect(hitNearest(points, { x: 100, y: 100 }, 5)).toBeNull();
  });
});