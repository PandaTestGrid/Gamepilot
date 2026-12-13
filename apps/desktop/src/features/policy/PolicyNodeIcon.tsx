/**
 * 策略节点图标：按类型给一个和参考行为树编辑器一致的视觉标记。
 * 画布节点卡与左栏节点目录共用，避免两处各写一套映射。
 */
import {
  CornerDownRight,
  GitBranch,
  Layers,
  ListTree,
  MousePointerClick,
  RotateCcw,
  ScanLine,
  Snowflake,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import { type ReactNode } from 'react';

const ICONS: Readonly<Record<string, LucideIcon>> = {
  root: CornerDownRight,
  sequence: ListTree,
  selector: GitBranch,
  parallel: Layers,
  retry: RotateCcw,
  timeout: Timer,
  cooldown: Snowflake,
  compare: ScanLine,
  skill: MousePointerClick,
};

export function PolicyNodeIcon({
  type,
  className,
  strokeWidth = 1.75,
}: {
  readonly type: string;
  readonly className?: string;
  readonly strokeWidth?: number;
}): ReactNode {
  const Icon = ICONS[type] ?? ListTree;
  return <Icon className={className} strokeWidth={strokeWidth} aria-hidden />;
}
