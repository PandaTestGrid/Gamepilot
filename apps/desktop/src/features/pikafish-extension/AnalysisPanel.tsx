import type { ReactNode } from 'react';
import { GhostButton } from '@/layout/shell/PanelShell';
import { formatNodes, formatScore, formatTime, redShare } from './analysis-format';
import { moveToChinese } from './notation';
import { parseFen, parseUci } from './position';
import type { Position } from './types';
import type { PikafishController } from './use-pikafish';

function notationOf(position: Position, uci: string): string {
  try {
    return moveToChinese(position, parseUci(uci));
  } catch {
    return uci;
  }
}

/** 推荐着法：中文走法、评分与评估条、搜索信息，以及 MultiPV 候选（只读）。 */
export function AnalysisPanel({ controller }: { controller: PikafishController }): ReactNode {
  const { analysis } = controller;
  const running = analysis.status === 'running';
  // 新局面还在分析时继续显示上一次的结果（变淡），不会闪成「未分析」。
  const shown = analysis.result ?? controller.lastResult;
  let basis: Position | null = null;
  if (shown) {
    try {
      // 走法和评分都按「这个结果对应的局面」来算，而不是当前局面。
      basis = parseFen(shown.fen);
    } catch {
      basis = null;
    }
  }
  const stale = analysis.result === null && shown !== null;
  const lines = [...(shown?.lines ?? [])].sort((left, right) => left.multipv - right.multipv);
  return (
    <section className="pikafish-card pikafish-analysis" aria-label="分析">
      <header className="pikafish-card-head">
        <h3>推荐着法</h3>
        {running ? <GhostButton onClick={controller.stop}>停止</GhostButton> : null}
      </header>
      {!shown || !basis ? (
        <span className="pikafish-empty">{running ? '分析中…' : '等待局面'}</span>
      ) : (
        <div className={stale || running ? 'pikafish-analysis-body is-stale' : 'pikafish-analysis-body'}>
          <div className="pikafish-best">
            <span className="pikafish-best-move">{notationOf(basis, shown.bestMove)}</span>
            <span className="pikafish-score">{formatScore(shown.score, basis.side)}</span>
          </div>
          <div
            className="pikafish-evalbar"
            role="img"
            aria-label={`红方优势 ${Math.round(redShare(shown.score, basis.side) * 100)}%`}
          >
            <span style={{ width: `${(redShare(shown.score, basis.side) * 100).toFixed(1)}%` }} />
          </div>
          <div className="pikafish-stats">
            深度 {shown.depth}/{shown.seldepth} · 节点 {formatNodes(shown.nodes)} · {formatTime(shown.timeMs)}
          </div>
          <ol className="pikafish-lines" aria-label="候选变化">
            {lines.map((line, index) => (
              <li key={line.multipv}>
                <span className="pikafish-line-rank">{index + 1}</span>
                <span className="pikafish-line-move">{notationOf(basis, line.pv[0] ?? shown.bestMove)}</span>
                <span className="pikafish-line-pv">{line.pv.slice(1, 4).join(' ')}</span>
                <span className="pikafish-score">{formatScore(line.score, basis.side)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
