/**
 * 棋盘面板：默认是一块虚拟棋盘（当前局面 + 推荐着法）。没识别到棋盘、或棋盘比例异常时，
 * 点「校准棋盘」叠上设备画面，手动拖出网格、拖动、拖角缩放，调好点「完成」。
 * 纯展示与事件转发；状态与副作用都在 use-device-sync.ts。
 */
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';

import './pikafish-device.css';
import { DEFAULT_VIRTUAL_GRID, type Calibration, type Point } from './device-calibration';
import { BestMoveArrow, BoardBackdrop, GridDots, GridHandles, OverlayDefs, PieceMarks } from './DeviceOverlay';
import { frameSource } from './device-frame';
import { createGrid, dragGrid, hitGrid, type DragMode } from './grid-drag';
import { calibrationVisible } from './shot-mode';
import type { DeviceSync } from './use-device-sync';
import type { Move, Position } from './types';

/** 鼠标按下后移动超过这么多屏幕像素才算拖动：轻轻一点或手抖一下不会改网格。 */
const DRAG_THRESHOLD = 6;

/** 把视口按容器大小等比缩放，并返回显示尺寸（像素），让覆盖层与图片严格对齐。 */
function useFit(
  view: { width: number; height: number } | null,
): [React.RefObject<HTMLDivElement | null>, { width: number; height: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = (): void => setBox({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  if (!view || box.width <= 0 || box.height <= 0) return [ref, { width: 0, height: 0 }];
  const scale = Math.min(box.width / view.width, box.height / view.height);
  return [ref, { width: Math.floor(view.width * scale), height: Math.floor(view.height * scale) }];
}

export function DeviceBoardPane({
  sync,
  position,
  bestMove,
  calibrating: requested,
}: {
  sync: DeviceSync;
  position: Position;
  bestMove: Move | null;
  calibrating: boolean;
}): ReactNode {
  const { frame } = sync;
  // 手动校准的网格优先，否则用模型识别给出的网格。
  const active = sync.activeCalibration;
  // 默认只有一块虚拟棋盘；校准时（或连上设备还没有网格）才叠上设备画面。
  const shot = calibrationVisible(sync, requested);
  const virtual = !shot;
  // 不在校准时，自动识别带回的新画面不用触发渲染（不然整块棋盘每隔几秒重绘一次）。
  const watchFrame = sync.watchFrame;
  useEffect(() => {
    watchFrame(shot);
  }, [shot, watchFrame]);
  const grid = active ?? DEFAULT_VIRTUAL_GRID;
  const margin = 0.95;
  const view = virtual
    ? {
        x: grid.x0 - grid.dx * margin,
        y: grid.y0 - grid.dy * margin,
        width: 8 * grid.dx + 2 * grid.dx * margin,
        height: 9 * grid.dy + 2 * grid.dy * margin,
      }
    : frame
      ? { x: 0, y: 0, width: frame.width, height: frame.height }
      : null;
  const [stageRef, fit] = useFit(view);
  const refresh = sync.refresh;
  const hasFrame = frame !== null;
  const hasDevice = sync.device !== null;
  // 切到设备页时还没有截图就先抓一张。
  useEffect(() => {
    if (!hasFrame && hasDevice) void refresh();
    // 只在进入页面时执行一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drag = useRef<{
    mode: DragMode | 'new';
    start: Calibration | null;
    from: Point;
    last: Calibration | null; origin: { x: number; y: number }; started: boolean;
  } | null>(null);

  function pointOf(event: { clientX: number; clientY: number }, element: Element): Point | null {
    if (!view) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: view.x + ((event.clientX - rect.left) / rect.width) * view.width,
      y: view.y + ((event.clientY - rect.top) / rect.height) * view.height,
    };
  }

  const handleRadius = frame ? Math.max(10, Math.min(frame.width, frame.height) * 0.018) : 10;

  function down(event: PointerEvent<SVGSVGElement>): void {
    if (virtual || !frame || event.button !== 0) return;
    const point = pointOf(event, event.currentTarget);
    if (!point) return;
    const mode = active ? hitGrid(active, point, handleRadius * 2) : null;
    drag.current = { mode: mode ?? 'new', start: active, from: point, last: null, origin: { x: event.clientX, y: event.clientY }, started: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<SVGSVGElement>): void {
    const current = drag.current;
    if (!current) return;
    // 鼠标已经松开（松开事件丢了）：结束拖动，网格不能粘在鼠标上。
    if (event.buttons === 0) {
      drag.current = null;
      return;
    }
    if (!current.started) {
      if (Math.hypot(event.clientX - current.origin.x, event.clientY - current.origin.y) < DRAG_THRESHOLD) return;
      current.started = true;
    }
    const point = pointOf(event, event.currentTarget);
    if (!point) return;
    // 拖角自由缩放；按住 Shift 锁定横纵比例。
    const next =
      current.mode === 'new'
        ? createGrid(current.from, point, active?.redOnTop ?? false)
        : current.start
          ? dragGrid(current.mode, current.start, current.from, point, event.shiftKey)
          : null;
    if (!next) return;
    current.last = next;
    sync.previewGrid(next);
  }

  function up(event: PointerEvent<SVGSVGElement>): void {
    const current = drag.current;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (current?.last) sync.commitGrid(current.last);
  }

  return (
    <div className="pikafish-device">
      <div className="pikafish-device-stage" ref={stageRef}>
        {view && fit.width > 0 ? (
          <div
            className={virtual ? 'pikafish-device-canvas is-virtual' : 'pikafish-device-canvas'}
            style={{ width: fit.width, height: fit.height }}
          >
            {shot && frame ? <img src={frameSource(frame)} alt="设备画面" draggable={false} /> : null}
            <svg
              viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
              preserveAspectRatio="none"
              className={virtual ? undefined : 'is-picking'}
              aria-label="设备棋盘网格"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onLostPointerCapture={up}
            >
              <OverlayDefs />
              {virtual ? <BoardBackdrop calibration={grid} /> : null}
              {active && !virtual ? <GridDots calibration={active} /> : null}
              {virtual ? (
                <PieceMarks calibration={grid} recognition={{ board: position.board, scores: [], unsure: [] }} solid />
              ) : active ? (
                <PieceMarks calibration={active} recognition={sync.recognition} solid={false} />
              ) : null}
              {bestMove ? <BestMoveArrow calibration={grid} move={bestMove} /> : null}
              {active && !virtual ? <GridHandles calibration={active} radius={handleRadius} /> : null}
            </svg>
          </div>
        ) : null}
      </div>
    </div>
  );
}
