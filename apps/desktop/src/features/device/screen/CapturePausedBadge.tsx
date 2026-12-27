import type { ReactNode } from 'react';

export function CapturePausedBadge(): ReactNode {
  return (
    <span
      role="status"
      className="pointer-events-none absolute start-1/2 top-2 z-30 -translate-x-1/2 whitespace-nowrap rounded-sm border border-line bg-canvas/90 px-2 py-0.5 text-badge text-pending"
    >
      窗口已最小化 · 画面暂停
    </span>
  );
}
