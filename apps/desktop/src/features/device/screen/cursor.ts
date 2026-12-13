import type { CSSProperties } from 'react';

import { type Box, canvasPointToPixels } from '@/lib/flow/canvas';
import type { GesturePoint } from '@/lib/input/touch-gesture';
import type { RecordMode } from '@/types';

/** 画面上的指针：控制=手型、框选=十字、点选=落点准星，三种互不重复。 */
export function screenCursorClass(recordMode: RecordMode, controlMode: boolean, regionPick = false): string {
  if (regionPick || recordMode === 'marquee') {
    return 'cursor-crosshair';
  }
  if (recordMode === 'pick') {
    return 'cursor-pick';
  }
  if (controlMode) {
    return 'cursor-pointer';
  }
  return '';
}

/**
 * 反馈点的绝对定位：按**实际画面区域**换算（有黑边时用容器百分比会飘到黑边上）。
 * 画面还没量出来时退回容器百分比：宁可偏一点，也别"点了完全没反馈"。
 */
export function feedbackPointStyle(box: Box | null, point: GesturePoint): CSSProperties {
  const pixels = canvasPointToPixels(box, point);
  return pixels
    ? { left: pixels.left, top: pixels.top }
    : { left: `${point[0] * 100}%`, top: `${point[1] * 100}%` };
}
