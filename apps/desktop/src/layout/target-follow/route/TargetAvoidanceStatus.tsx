import type { TargetAvoidanceReport } from '@/lib/rpc/nav-target';

const DECISION: Record<string, string> = { forward: '直行', left: '向左绕', right: '向右绕', lateral_left: '向左平移', lateral_right: '向右平移', stop: '停止' };
const REASON: Record<string, string> = { center_clear: '三向畅通', center_unobserved: '中路有效像素不足', no_clear_sector: '左中右均有障碍/预警' };
const STATE: Record<string, string> = { awaiting_depth: '等待深度结果', stale_depth: '深度过期，已停止', rear_unobserved: '后方未观测', blocked: '前方受阻', idle: '无移动指令' };
const SIDES = [['left', '左'], ['center', '中'], ['right', '右']] as const;
const percent = (value: number | null | undefined) => value == null ? '–' : `${Math.round(value * 100)}%`;

/** What the depth guard decided for the current frame, with the numbers behind it. */
export function TargetAvoidanceStatus({ report }: { readonly report: TargetAvoidanceReport }) {
  const decision = report.decision ? DECISION[report.decision] ?? report.decision : null;
  const reason = report.reason ? REASON[report.reason] ?? report.reason : null;
  return <section aria-label="避障状态" className="flex flex-col gap-0.5 px-2 pb-1.5 text-dim tabular-nums">
    <output>{STATE[report.state] ?? (decision ? `避障：${decision}` : report.state)}{reason ? ` · ${reason}` : ''}{report.latencyMs == null ? '' : ` · 延迟 ${report.latencyMs}ms`}</output>
    <div className="grid grid-cols-3 gap-1">
      {SIDES.map(([key, label]) => {
        const sector = report.sectors[key];
        return <span key={key} aria-label={`${label}侧`} className="truncate">{label} {sector ? `障${percent(sector.blockedRatio)} 预${percent(sector.warningRatio)} 有效${percent(sector.validRatio)}` : '–'}</span>;
      })}
    </div>
  </section>;
}
