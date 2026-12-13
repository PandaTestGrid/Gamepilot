import { Scan, Trash2, X } from 'lucide-react';
import type { NormRect } from '@/types';
import { TARGET_CONFIG_BUTTON as NAV_BUTTON } from './target-follow-config-style';

export interface TargetExclusionControlsProps {
  readonly regions: readonly NormRect[];
  readonly editing: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
  readonly onRemove: (index: number) => void;
  readonly onClear: () => void;
}

export function TargetExclusionControls({ regions, editing, disabled = false, onToggle, onRemove, onClear }: TargetExclusionControlsProps) {
  return <div className="flex flex-col gap-1.5">
    <div className="flex flex-wrap gap-1.5">
      <button type="button" className={`${NAV_BUTTON} inline-flex items-center gap-1.5 ${editing ? 'border-brand text-brand' : ''}`} aria-pressed={editing} disabled={disabled || !editing && regions.length >= 32} onClick={onToggle}><Scan size={16} strokeWidth={1.75} aria-hidden="true" />{editing ? '完成屏蔽' : '框选屏蔽区域'}</button>
      {regions.length ? <button type="button" className={`${NAV_BUTTON} flex w-6 items-center justify-center px-0`} title="清空屏蔽区域" aria-label="清空屏蔽区域" disabled={disabled} onClick={onClear}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" /></button> : null}
    </div>
    {regions.length ? <ul aria-label="屏蔽区域" className="flex flex-col gap-1">
      {regions.map((rect, index) => <li key={`${rect.join(',')}-${index}`} className="flex items-center justify-between gap-1.5 text-badge tabular-nums text-dim">
        <span>屏蔽 {index + 1}</span><button type="button" className={`${NAV_BUTTON} flex w-6 items-center justify-center px-0`} disabled={disabled} title={`删除屏蔽区域${index + 1}`} aria-label={`删除屏蔽区域${index + 1}`} onClick={() => onRemove(index)}><X size={16} strokeWidth={1.75} aria-hidden="true" /></button>
      </li>)}
    </ul> : null}
  </div>;
}
