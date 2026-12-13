import type { ReactNode } from 'react';
import { GhostButton } from '@/layout/shell/PanelShell';
import { formatLead, formatTime, formatVisits, formatWinrate } from './analysis-format';
import { moveNotation } from './board';
import type { GoController } from './use-go';

/** 推荐落点：落点记号、黑方胜率与目差、评估条、搜索信息，以及 MultiPV 候选（只读）。 */
export function AnalysisPanel({ controller }: { controller: GoController }): ReactNode {
  const { analysis } = controller;
  const running = analysis.status === 'running';
  // 新局面还在分析时继续显示上一次的结果（变淡），不会闪成「未分析」。
  const shown = analysis.result ?? controller.lastResult;
  const stale = analysis.result === null && shown !== null;
  const lines = [...(shown?.lines ?? [])].sort((left, right) => left.multipv - right.multipv);
  return (
    <section className="go-card go-analysis" aria-label="分析">
      <header className="go-card-head">
        <h3>推荐落点</h3>
        {running ? <GhostButton onClick={controller.stop}>停止</GhostButton> : null}
      </header>
      {!shown ? (
        <span className="go-empty">{running ? '分析中…' : '等待局面'}</span>
      ) : (
        <div className={stale || running ? 'go-analysis-body is-stale' : 'go-analysis-body'}>
          <div className="go-best-move">
            <span className="go-best-point">{moveNotation(shown.bestMove, shown.size)}</span>
            <span className="go-score">
              {formatLead(shown.scoreLead)} · {formatWinrate(shown.winrate)}
            </span>
          </div>
          <div className="go-evalbar" role="img" aria-label={`黑方胜率 ${formatWinrate(shown.winrate)}`}>
            <span style={{ width: `${(Math.min(1, Math.max(0, shown.winrate)) * 100).toFixed(1)}%` }} />
          </div>
          <div className="go-stats">
            访问 {formatVisits(shown.visits)} · {formatTime(shown.timeMs)}
            {shown.engine.network ? ` · ${shown.engine.network}` : ''}
          </div>
          <ol className="go-lines" aria-label="候选变化">
            {lines.map((line, index) => (
              <li key={line.multipv}>
                <span className="go-line-rank">{index + 1}</span>
                <span className="go-line-move">{moveNotation(line.move, shown.size)}</span>
                <span className="go-line-pv">{line.pv.slice(1, 5).map((move) => moveNotation(move, shown.size)).join(' ')}</span>
                <span className="go-score">
                  {formatLead(line.scoreLead)} · {formatWinrate(line.winrate)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
