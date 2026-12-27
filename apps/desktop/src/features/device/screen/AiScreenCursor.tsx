import type { ReactNode } from 'react';

import { AiPointer } from '@/components/AiPointer';
import type { Box } from '@/lib/flow/canvas';
import { useAiCursor } from '@/lib/window/ai-cursor';
import { feedbackPointStyle } from './cursor';

export function AiScreenCursor({ deviceId, imageBox }: {
  deviceId: string;
  imageBox: Box | null;
}): ReactNode {
  const cursor = useAiCursor((state) => state.cursor);
  if (!cursor || cursor.deviceId !== deviceId) return null;
  return (
    <div
      className="pointer-events-none absolute z-40 motion-safe:transition-[left,top] motion-safe:duration-75"
      data-testid="ai-screen-cursor"
      style={feedbackPointStyle(imageBox, [cursor.x, cursor.y])}
    >
      <AiPointer {...cursor} />
    </div>
  );
}
