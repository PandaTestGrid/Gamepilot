/** Selected composer modes stay visible outside the add menu and can be turned off in one click. */
import { FlaskConical, Wrench, X, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

const chipClass =
  'flex h-6 shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-current';

export interface AiComposerActiveModesProps {
  readonly dryRun: boolean;
  readonly onDryRunOff: () => void;
  readonly onPluginModeOff?: () => void;
}

function ModeChip({ Icon, label, onOff, testId, tone }: {
  readonly Icon: LucideIcon;
  readonly label: string;
  readonly onOff: () => void;
  readonly testId: string;
  readonly tone: string;
}): ReactNode {
  const closeLabel = `关闭${label}`;
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={closeLabel}
      title={closeLabel}
      onClick={onOff}
      className={cn(chipClass, tone)}
    >
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      <span className="whitespace-nowrap">{label}</span>
      <X className="size-3 shrink-0" aria-hidden="true" />
    </button>
  );
}

export function AiComposerActiveModes({ dryRun, onDryRunOff, onPluginModeOff }: AiComposerActiveModesProps): ReactNode {
  return (
    <>
      {onPluginModeOff ? (
        <ModeChip Icon={Wrench} label="插件模式" testId="ai-plugin-mode" onOff={onPluginModeOff}
          tone="border-brand/50 bg-brand/15 text-brand hover:bg-brand/25" />
      ) : null}
      {dryRun ? (
        <ModeChip Icon={FlaskConical} label="演练模式" testId="ai-active-dry-run" onOff={onDryRunOff}
          tone="border-warn/50 bg-warn/15 text-warn hover:bg-warn/25" />
      ) : null}
    </>
  );
}
