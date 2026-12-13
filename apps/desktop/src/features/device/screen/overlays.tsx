/**
 * 画面上的覆盖层：识别框、OCR 扫描高亮 / 文字框、触控反馈点、滑动轨迹。
 *
 * 单画面与多开瓦片共用同一份（以前多开分支漏挂，YOLO 有结果却一个框都看不到）。
 */
import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { type Box, canvasPointToPixels, canvasRectToPixels } from '@/lib/flow/canvas';
import type { OcrBoxItem } from '@/lib/rpc';
import type { GesturePoint } from '@/lib/input/touch-gesture';
import { simplifyTrack } from '@/lib/input/touch-gesture';
import { cn } from '@/lib/utils';
import { sanitizeOcrLabel, useOcrStore } from '@/stores/ocr.store';
import type { FrameState } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

const EMPTY_OCR_BOXES: readonly OcrBoxItem[] = [];
/**
 * 识别框（模板 / 颜色 / OCR / AI）：绿=投票已确认 / 橙=待确认；引擎给的是归一化坐标。
 *
 * 单画面和多开瓦片共用这一份：以前多开分支漏挂，YOLO 明明有结果却一个框都看不到
 * （`ScreenPane.grid.test.tsx` 用非空 detections 守着）。坐标按各自的 `imageBox`
 * 换算，`object-contain` 的黑边不参与。
 */
export function DetectionOverlay({
  detections,
  imageBox,
}: {
  detections: FrameState['detections'];
  imageBox: Box | null;
}): ReactNode {
  if (!imageBox) {
    return null;
  }
  return (
    <>
      {detections.flatMap((item) => {
        // 同一识别器命中多个时，每个候选都画出来：用户要能看见「最近 / 第 N 个」会挑哪一个
        const rects = item.candidates && item.candidates.length > 1 ? item.candidates : [item.rect];
        // AI 多目标：引擎会给每个候选带模型类别名（小绿蛙/小蓝马…），逐框显示；
        // 模板/颜色/OCR 没有类别名，沿用「识别器名 + 共 N 个 / #N」的老样式。
        const classes =
          item.candidateClasses && item.candidateClasses.length === rects.length
            ? item.candidateClasses
            : null;
        const scores =
          item.candidateScores && item.candidateScores.length === rects.length ? item.candidateScores : null;
        const tone = item.ambiguous
          ? 'border-pending border-dashed text-pending'
          : item.state === 'confirmed'
            ? 'border-confirmed text-confirmed'
            : 'border-pending text-pending';
        return rects.map((rect, index) => {
          const multi = rects.length > 1;
          const name = classes ? (classes[index] ?? '') : index === 0 ? (item.class ?? item.label) : '';
          const score = classes ? (multi ? undefined : item.score) : index === 0 ? item.score : undefined;
          const hoverScore = score ?? scores?.[index];
          return (
            <div
              key={`${item.label}-${index}`}
              data-testid={`detection-${item.label}-${index}`}
              className={cn('pointer-events-none absolute border', tone, index > 0 && 'opacity-70')}
              title={
                item.ambiguous
                  ? '有多个同分候选：这一步没配「多目标」时会拒绝点击，不会猜位置'
                  : name
                    ? `${name}${hoverScore === undefined ? '' : ` ${hoverScore.toFixed(2)}`}`
                    : undefined
              }
              style={canvasRectToPixels(imageBox, rect) ?? { left: 0, top: 0, width: 0, height: 0 }}
            >
              {name ? (
                <span
                  className={cn(
                    'absolute left-0 max-w-full truncate whitespace-nowrap',
                    classes
                      ? 'top-0 rounded-[1px] bg-canvas/70 px-0.5 text-[9px] leading-[11px]'
                      : '-top-4 text-badge',
                  )}
                >
                  {name}
                  {score !== undefined ? ` ${score.toFixed(2)}` : ''}
                  {!classes && index === 0 ? (item.ambiguous ? ' · 多个候选' : '') : ''}
                  {!classes && index === 0 && multi ? ` · 共 ${rects.length} 个` : ''}
                </span>
              ) : (
                <span className="absolute -top-4 left-0 text-[10px] whitespace-nowrap opacity-70">
                  #{index + 1}
                </span>
              )}
            </div>
          );
        });
      })}
    </>
  );
}

/**
 * OCR 的扫描高亮和识别文字框。
 *
 * OCR 状态按设备保存；多开时每个瓦片都必须订阅自己的状态，不能只画在单画面
 * 分支里，否则扫描实际上成功了，但用户看不到选中效果，也无法点文字框生成草稿。
 */
export function OcrOverlay({
  deviceId,
  imageBox,
  resolution,
  onActivate,
}: {
  deviceId: string;
  imageBox: Box | null;
  resolution: readonly [number, number] | null;
  onActivate?: () => void;
}): ReactNode {
  const scanVisual = useOcrStore((state) =>
    state.scanVisual?.deviceId === deviceId ? state.scanVisual : null,
  );
  const pickBoxes = useOcrStore((state) => state.pickBoxes[deviceId] ?? EMPTY_OCR_BOXES);
  const draft = useUiStore((state) => state.draft);
  const beginDraft = useUiStore((state) => state.beginDraft);

  if (!imageBox) {
    return null;
  }

  return (
    <>
      {scanVisual && (
        <div
          data-testid="ocr-scan-effect"
          style={
            scanVisual.rect
              ? (canvasRectToPixels(imageBox, scanVisual.rect) ?? {
                  left: imageBox.left,
                  top: imageBox.top,
                  width: imageBox.width,
                  height: imageBox.height,
                })
              : {
                  left: imageBox.left,
                  top: imageBox.top,
                  width: imageBox.width,
                  height: imageBox.height,
                }
          }
          className="pointer-events-none absolute z-30 overflow-hidden border border-brand/90 bg-brand/10"
        >
          <span className="absolute top-0 left-0 size-2.5 border-t-2 border-l-2 border-brand" />
          <span className="absolute top-0 right-0 size-2.5 border-t-2 border-r-2 border-brand" />
          <span className="absolute bottom-0 left-0 size-2.5 border-b-2 border-l-2 border-brand" />
          <span className="absolute right-0 bottom-0 size-2.5 border-b-2 border-r-2 border-brand" />
          <div
            className="absolute inset-0 opacity-25"
            style={{
              backgroundImage:
                'linear-gradient(to right, color-mix(in srgb, var(--brand) 28%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--brand) 28%, transparent) 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          />
          <div
            data-testid="ocr-scan-beam"
            className="animate-ocr-scan absolute right-0 left-0 h-[2px] bg-brand"
            style={{ boxShadow: '0 0 12px 2px color-mix(in srgb, var(--brand) 95%, transparent)' }}
          >
            <div className="absolute right-0 bottom-0 left-0 h-7 bg-gradient-to-t from-brand/35 to-transparent" />
          </div>
          {!scanVisual.rect && (
            <button
              type="button"
              data-testid="ocr-scan-stop"
              className="pointer-events-auto absolute right-2 bottom-2 flex items-center gap-1 rounded-sm border border-brand/40 bg-canvas/90 px-2 py-0.5 text-[10px] font-medium text-brand hover:bg-brand/15"
              onClick={() => void useOcrStore.getState().cancelRecognize()}
            >
              <Loader2 className="size-3 animate-spin" />
              OCR 扫描中… 点击停止
            </button>
          )}
        </div>
      )}

      {!draft &&
        pickBoxes.map((item, idx) => {
          const boxStyle = canvasRectToPixels(imageBox, item.rect);
          if (!boxStyle) {
            return null;
          }
          const cleanText = sanitizeOcrLabel(item.text);
          return (
            <button
              key={`${idx}-${item.text}-${item.rect[0]}-${item.rect[1]}`}
              type="button"
              data-testid="ocr-pick-box"
              title={`点击选取「${cleanText}」(${Math.round(item.score * 100)}%)`}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onMouseUp={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onActivate?.();
                beginDraft({
                  rect: item.rect,
                  resolution: resolution ?? undefined,
                  score: item.score,
                  mode: 'pick',
                  pickCenter: [item.rect[0] + item.rect[2] / 2, item.rect[1] + item.rect[3] / 2],
                  label: cleanText,
                  kind: 'ocr',
                  text: cleanText,
                });
              }}
              style={boxStyle}
              className="group absolute z-10 cursor-pointer border border-brand/80 bg-brand/15 transition-colors hover:border-2 hover:border-brand hover:bg-brand/30"
            >
              <span className="pointer-events-none absolute -top-4 left-0 max-w-[140px] truncate rounded-xs bg-brand px-1 py-0 text-[10px] leading-4 font-medium text-[#0b0d12] shadow-xs">
                {cleanText}
              </span>
            </button>
          );
        })}
    </>
  );
}

/**
 * 滑动轨迹（**只在录操作时出现**）：起点实心点 → 连线 → 终点空心圈 + 方向箭头。
 *
 * 用一条"从这里滑到那里"的轨迹，而不是两个点：点和点的组合传达的是**两次点击**，
 * 轨迹传达的才是**一次滑动**。拖动过程中落点实时更新，所以看得见自己滑了多远。
 *
 * 样式与轻触反馈同一套：品牌色本体 + canvas 描边垫层（亮底投屏上也清晰），线段在端点圆环处截断。
 */
export function SwipeTrail({
  from,
  to,
  points,
  box,
}: {
  from: GesturePoint;
  to: GesturePoint;
  /** 真实走过的采样点：≥3 点时画折线（连续滑动），否则画起止直线 */
  points?: readonly GesturePoint[];
  box: Box;
}): ReactNode {
  const start = canvasPointToPixels(box, from);
  const end = canvasPointToPixels(box, to);
  if (!start || !end) {
    return null;
  }
  // 用录制那一套简化（RDP + ≤32 点）再画：屏幕上这条线 = 会写进 `path` 的线。
  // 直线拖完简化成 2 点 ⇒ 走直线分支，不会因为"直线上多采了几个点"就画成折线。
  const shaped = simplifyTrack(points ?? []);
  const traced = shaped
    .map((point) => canvasPointToPixels(box, point))
    .filter((point): point is { left: number; top: number } => point !== null);
  const tracedPath = traced.length >= 3 ? traced : null;

  const START_R = 3.5;
  const END_R = 7;
  const ARROW_R = 4.5;

  // 方向与长度都按"真实轨迹"算：折线用最后一小段定方向，直线就是整段
  const last = tracedPath?.[tracedPath.length - 1] ?? end;
  const prev = tracedPath?.[tracedPath.length - 2] ?? start;
  const dx = last.left - prev.left;
  const dy = last.top - prev.top;
  const tail = Math.hypot(dx, dy);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const pathSpan = tracedPath
    ? tracedPath.reduce(
        (total, point, index) =>
          index === 0
            ? 0
            : total +
              Math.hypot(point.left - tracedPath[index - 1]!.left, point.top - tracedPath[index - 1]!.top),
        0,
      )
    : Math.hypot(end.left - start.left, end.top - start.top);
  // 太短的轨迹不放箭头：箭头会盖在两个圆点上，反而看不清（刚过阈值的滑动就属于这种）
  const showArrow = pathSpan > 34;
  const arrowLead = showArrow ? ARROW_R + 3 : 0;

  const ux = tail > 0 ? dx / tail : 1;
  const uy = tail > 0 ? dy / tail : 0;
  const trimStart = !tracedPath && pathSpan > START_R + END_R + arrowLead + 2;
  const lineStart = trimStart
    ? { x: start.left + ux * START_R, y: start.top + uy * START_R }
    : { x: start.left, y: start.top };
  const lineEnd = trimStart
    ? { x: end.left - ux * (END_R + arrowLead), y: end.top - uy * (END_R + arrowLead) }
    : { x: end.left, y: end.top };
  const arrowPath = 'M 0 -3.25 L 6.5 0 L 0 3.25 Z';
  const arrowAt = `translate(${last.left} ${last.top}) rotate(${angle}) translate(${END_R + 1.5} 0)`;
  const polyline = tracedPath?.map((point) => `${point.left},${point.top}`).join(' ');
  return (
    <svg
      data-testid="touch-swipe"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full text-brand"
      shapeRendering="geometricPrecision"
    >
      {/* 起止直线（测试读起止像素坐标；连续滑动时只当透明兜底，看得见的是下面的折线） */}
      <line
        data-testid="touch-swipe-line"
        x1={start.left}
        y1={start.top}
        x2={end.left}
        y2={end.top}
        className="stroke-brand"
        strokeWidth={2}
        strokeLinecap="round"
        strokeOpacity={0.92}
        visibility={polyline ? 'hidden' : undefined}
      />

      {polyline ? (
        <>
          {/* 连续滑动：按真实采样点画折线（这条线就是会被录进 path 的东西） */}
          <polyline
            points={polyline}
            className="fill-none stroke-canvas"
            strokeWidth={4.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity={0.72}
          />
          <polyline
            data-testid="touch-swipe-path"
            points={polyline}
            className="fill-none stroke-brand"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity={0.95}
          />
        </>
      ) : (
        <>
          {/* 垫层：线段 */}
          <line
            x1={lineStart.x}
            y1={lineStart.y}
            x2={lineEnd.x}
            y2={lineEnd.y}
            className="stroke-canvas"
            strokeWidth={4.5}
            strokeLinecap="round"
            strokeOpacity={0.72}
          />
          <line
            x1={lineStart.x}
            y1={lineStart.y}
            x2={lineEnd.x}
            y2={lineEnd.y}
            className="stroke-brand"
            strokeWidth={2}
            strokeLinecap="round"
            strokeOpacity={0.92}
          />
        </>
      )}

      {/* 起点：与轻触落点同尺度的实心点 */}
      <circle cx={start.left} cy={start.top} r={START_R + 2.25} className="fill-canvas" fillOpacity={0.65} />
      <circle cx={start.left} cy={start.top} r={START_R} className="fill-brand" />
      <circle
        cx={start.left}
        cy={start.top}
        r={START_R}
        className="fill-none stroke-canvas"
        strokeWidth={2}
        strokeOpacity={0.55}
      />

      {/* 终点：空心圈 + 方向箭头 */}
      <circle
        cx={end.left}
        cy={end.top}
        r={END_R + 2}
        className="fill-none stroke-canvas"
        strokeWidth={3.5}
        strokeOpacity={0.65}
      />
      <circle
        cx={end.left}
        cy={end.top}
        r={END_R}
        className="fill-none stroke-brand"
        strokeWidth={2}
        strokeOpacity={0.95}
      />
      {showArrow && <path d={arrowPath} transform={arrowAt} className="fill-canvas" fillOpacity={0.65} />}
      {showArrow && <path d={arrowPath} transform={arrowAt} className="fill-brand" />}
    </svg>
  );
}
