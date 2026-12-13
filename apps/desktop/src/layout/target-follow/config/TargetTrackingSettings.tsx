import { TARGET_CONFIG_FIELD as NAV_FIELD } from './target-follow-config-style';
import type { TargetTrackingObservation } from './TargetTrackingPreview';

export interface TargetTrackingSettingsProps {
  readonly minScore: number;
  readonly ambiguityMargin: number;
  readonly onChange: (next: { minScore: number; ambiguityMargin: number }) => void;
  readonly disabled?: boolean;
  readonly observation?: TargetTrackingObservation | null;
}

const REASONS: Readonly<Record<string, string>> = {
  masked: '搜索区域已全部屏蔽',
  low_confidence: '匹配分数不足',
  ambiguous: '相似候选分差不足',
  resolution_changed: '画面尺寸已变化',
  template_out_of_bounds: '目标参考超出画面',
  not_found: '未找到候选',
  no_candidates: '未找到候选',
};

function score(value: number | undefined) {
  return value != null && Number.isFinite(value) ? value.toFixed(2) : '—';
}

export function TargetTrackingSettings({ minScore, ambiguityMargin, onChange, disabled = false, observation }: TargetTrackingSettingsProps) {
  const change = (key: 'minScore' | 'ambiguityMargin', value: number) => {
    if (!disabled && Number.isFinite(value) && value >= (key === 'minScore' ? 0.5 : 0) && value <= 1) {
      onChange({ minScore, ambiguityMargin, [key]: value });
    }
  };
  const gap = observation?.scoreGap ?? (observation?.score != null && observation.secondScore != null ? observation.score - observation.secondScore : undefined);
  return <div className="grid min-w-0 grid-cols-2 gap-x-2 gap-y-1.5 text-badge">
    <label className="flex min-w-0 flex-col gap-1"><span className="text-dim">最低匹配分数</span><input aria-label="最低匹配分数" type="number" min={0.5} max={1} step={0.01} value={minScore} disabled={disabled} onChange={event => change('minScore', event.target.valueAsNumber)} className={`${NAV_FIELD} w-full min-w-0 tabular-nums disabled:cursor-not-allowed disabled:opacity-40`} /></label>
    <label className="flex min-w-0 flex-col gap-1"><span className="text-dim">相似候选分差</span><input aria-label="相似候选分差" type="number" min={0} max={1} step={0.01} value={ambiguityMargin} disabled={disabled} onChange={event => change('ambiguityMargin', event.target.valueAsNumber)} className={`${NAV_FIELD} w-full min-w-0 tabular-nums disabled:cursor-not-allowed disabled:opacity-40`} /></label>
    {observation ? <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums text-dim">
      <output aria-label="匹配分数与当前阈值">分数 {score(observation.score)} / {score(minScore)}</output>
      <output aria-label="候选分差与当前阈值">分差 {score(gap)} / {score(ambiguityMargin)}</output>
      {!observation.found ? <span className="text-amber-400">{observation.reason ? REASONS[observation.reason] ?? '未确认目标' : '未确认目标'}</span> : null}
    </div> : null}
  </div>;
}
