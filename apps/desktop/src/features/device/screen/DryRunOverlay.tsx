/** 画面上的 AI 演练预览：点/滑动/动作标签，不产生真实输入。 */
import { type ReactNode } from 'react';

import { feedbackPointStyle } from '@/features/device/screen/cursor';
import { type Box, canvasPointToPixels } from '@/lib/flow/canvas';
import { useDryRunStore } from '@/stores/dryRun.store';

export function DryRunOverlay({
  deviceId,
  imageBox,
}: {
  readonly deviceId: string;
  readonly imageBox: Box | null;
}): ReactNode {
  const enabled = useDryRunStore((state) => state.enabled);
  const marker = useDryRunStore((state) => state.markers[deviceId]);
  if (!enabled || !marker) {
    return null;
  }
  const point =
    marker.x !== undefined && marker.y !== undefined
      ? ([marker.x, marker.y] as const)
      : null;
  const target =
    marker.x2 !== undefined && marker.y2 !== undefined
      ? ([marker.x2, marker.y2] as const)
      : null;
  const startPx = point ? canvasPointToPixels(imageBox, point) : null;
  const endPx = target ? canvasPointToPixels(imageBox, target) : null;

  return (
    <div
      data-testid="dry-run-overlay"
      className="pointer-events-none absolute inset-0 z-40"
    >
      <span className="absolute top-1 left-1 max-w-[75%] truncate rounded-sm bg-warn/90 px-1.5 py-0.5 text-badge text-[#0b0d12]">
        演练：{marker.label}
      </span>
      {point ? (
        <span
          className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-warn bg-warn/10 size-6"
          style={feedbackPointStyle(imageBox, point)}
        >
          <span className="absolute top-1/2 left-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-warn" />
        </span>
      ) : null}
      {startPx && endPx ? (
        <svg className="pointer-events-none absolute inset-0 h-full w-full text-warn">
          <line
            x1={startPx.left}
            y1={startPx.top}
            x2={endPx.left}
            y2={endPx.top}
            stroke="currentColor"
            strokeWidth={2}
            strokeDasharray="4 3"
          />
        </svg>
      ) : null}
    </div>
  );
}
