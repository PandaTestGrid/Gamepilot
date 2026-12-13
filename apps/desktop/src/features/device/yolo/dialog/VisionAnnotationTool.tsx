import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { RAIL_ICON, RailButton } from '@/features/device/controls/RailButton';

export function VisionAnnotationTool({
  active,
  onClick,
}: {
  readonly active: boolean;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <RailButton label="AI 标注" title="AI 标注对话" active={active} onClick={onClick}>
      <Sparkles className={RAIL_ICON} strokeWidth={1.75} />
    </RailButton>
  );
}
