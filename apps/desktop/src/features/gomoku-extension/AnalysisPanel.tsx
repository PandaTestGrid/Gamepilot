import type { ReactNode } from 'react';
import { GhostButton } from '@/layout/shell/PanelShell';
import { blackShare, formatNodes, formatScore, formatTime } from './analysis-format';
import { notation } from './board';
import type { GomokuController } from './use-gomoku';

/** 推荐落点：落点记号、评分与评估条、搜索信息，以及 MultiPV 候选（只读）。 */
export function AnalysisPanel({ controller }: { controller: GomokuController }): ReactNode {
  const { analysis } = controller;
  const running = analysis.status === 'running';
  // 新局面还在分析时继续显示上一次的结果（变淡），不会闪成「未分析」。
  const shown = analysis.result ?? controller.lastResult;
  const stale = analysis.result === null && shown !== null;
  const lines = [...(shown?.lines ?? [])].sort((left, right) => left.multipv - right.multipv);
  return (
    <section className="gomoku-card gomoku-analysis" aria-label="分析">
      <header className="gomoku-card-head">
        <h3>推荐落点</h3>
        {running ? <GhostButton onClick={controller.stop}>停止</GhostButton> : null}
      </header>
      {!shown ? (
        <span className="gomoku-empty">{running ? '分析中…' : '等待局面'}</span>
      ) : (
        <div className={stale || running ? 'gomoku-analysis-body is-stale' : 'gomoku-analysis-body'}>
          <div className="gomoku-best-move">
            <span className="gomoku-best-point">{notation(shown.bestMove)}</span>
            <span className="gomoku-score">{formatScore(shown.score, shown.side)}</span>
          </div>
          <div
            className="gomoku-evalbar"
            role="img"
            aria-label={`黑方优势 ${Math.round(blackShare(shown.score, shown.side) * 100)}%`}
          >
            <span style={{ width: `${(blackShare(shown.score, shown.side) * 100).toFixed(1)}%` }} />
          </div>
          <div className="gomoku-stats">
            深度 {shown.depth}/{shown.seldepth} · 节点 {formatNodes(shown.nodes)} · {formatTime(shown.timeMs)}
          </div>
          <ol className="gomoku-lines" aria-label="候选变化">
            {lines.map((line, index) => (
              <li key={line.multipv}>
                <span className="gomoku-line-rank">{index + 1}</span>
                <span className="gomoku-line-move">{line.pv[0] ? notation(line.pv[0]) : notation(shown.bestMove)}</span>
                <span className="gomoku-line-pv">{line.pv.slice(1, 5).map(notation).join(' ')}</span>
                <span className="gomoku-score">{formatScore(line.score, shown.side)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
