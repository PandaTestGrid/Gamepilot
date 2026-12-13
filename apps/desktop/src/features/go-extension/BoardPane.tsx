/**
 * 棋盘面板：默认是一块虚拟棋盘（当前局面 + 推荐落点）。没识别到棋盘、或棋盘比例异常时，
 * 点「校准棋盘」叠上设备画面，选好路数（9 / 13 / 19），手动拖出网格、拖动、拖角缩放，调好点「完成」。
 * 纯展示与事件转发；状态与副作用都在 use-device-sync.ts；识别状态和校准按钮在右侧 BoardStatus。
 */
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';

import './go-device.css';
import { calibrationVisible } from './calibration-mode';
import { frameSource } from './device-frame';
import { defaultGrid, spans, type Calibration } from './grid';
import { createGrid, dragGrid, hitGrid, type DragMode } from './grid-drag';
import { Backdrop, Candidates, GridDots, GridHandles, OverlayDefs, StoneMarks, Stones } from './GoOverlay';
import type { Board } from './board';
import type { Point } from './sdk';
import type { DeviceSync } from './use-device-sync';
import type { GoController } from './use-go';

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

export function BoardPane({
  sync,
  go,
  calibrating: requested,
}: {
  sync: DeviceSync;
  go: GoController;
  calibrating: boolean;
}): ReactNode {
  const { frame } = sync;
  // 手动校准的网格优先，否则用引擎识别给出的网格。
  const active = sync.activeCalibration;
  // 默认只有一块虚拟棋盘；校准时（或连上设备还没有网格）才叠上设备画面。
  const shot = calibrationVisible(sync, requested);
  const virtual = !shot;
  // 不在校准时，自动识别带回的新画面不用触发渲染（不然整块棋盘每隔几秒重绘一次）。
  const watchFrame = sync.watchFrame;
  useEffect(() => {
    watchFrame(shot);
  }, [shot, watchFrame]);
  const size = go.size;
  const span = spans(size);
  const grid = active ?? defaultGrid(size);
  const margin = 1.15;
  const view = virtual
    ? {
        x: grid.x0 - grid.dx * margin,
        y: grid.y0 - grid.dy * margin,
        width: span * grid.dx + 2 * grid.dx * margin,
        height: span * grid.dy + 2 * grid.dy * margin,
      }
    : frame
      ? { x: 0, y: 0, width: frame.width, height: frame.height }
      : null;
  const [stageRef, fit] = useFit(view);
  const refresh = sync.refresh;
  const hasFrame = frame !== null;
  const hasDevice = sync.device !== null;
  // 进入面板时还没有画面就先抓一张（拿到画面尺寸，自动落子要用）。
  useEffect(() => {
    if (!hasFrame && hasDevice) void refresh();
    // 只在进入页面时执行一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drag = useRef<{ mode: DragMode | 'new'; start: Calibration | null; from: Point; last: Calibration | null; origin: { x: number; y: number }; started: boolean } | null>(null);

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
    const mode = active ? hitGrid(active, point, handleRadius * 2, size) : null;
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
        ? createGrid(current.from, point, size)
        : current.start
          ? dragGrid(current.mode, current.start, current.from, point, size, event.shiftKey)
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

  const board: Board = go.position.board;
  const lines = go.bestMove ? (go.analysis.result?.lines ?? []) : [];
  return (
    <div className="go-device">
      <div className="go-device-stage" ref={stageRef}>
        {view && fit.width > 0 ? (
          <div className="go-device-canvas" style={{ width: fit.width, height: fit.height }}>
            {shot && frame ? <img src={frameSource(frame)} alt="设备画面" draggable={false} /> : null}
            <svg
              viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
              preserveAspectRatio="none"
              className={virtual ? undefined : 'is-picking'}
              aria-label="棋盘"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onLostPointerCapture={up}
            >
              <OverlayDefs />
              {virtual ? <Backdrop grid={grid} size={size} /> : null}
              {active && !virtual ? <GridDots grid={active} size={size} /> : null}
              {virtual ? <Stones grid={grid} board={board} lastStone={sync.lastStone} /> : active ? <StoneMarks grid={active} board={sync.recognition} /> : null}
              {virtual && lines.length ? <Candidates grid={grid} lines={lines} size={size} /> : null}
              {active && !virtual ? <GridHandles grid={active} size={size} radius={handleRadius} /> : null}
            </svg>
          </div>
        ) : null}
      </div>
    </div>
  );
}
