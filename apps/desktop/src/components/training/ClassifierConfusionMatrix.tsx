/**
 * 混淆矩阵热力表：行 = 真实，列 = 预测。
 * 对角线（正确）用 confirmed 色，对角线外非零用 failed 色，深浅随该真实类别内占比；
 * 最易混淆的几格加描边。每格都有可访问名称（真实 / 预测 / 计数）。
 */
import type { ReactNode } from 'react';

import type { ClassifierReport } from '@/lib/rpc';

import { cellCount, rowTotal, worstConfusions } from './classifier-report-logic';

const CELL = 18;
const LABEL_COL = 28;

function tint(color: string, percent: number): string {
  return `color-mix(in srgb, var(${color}) ${Math.round(percent)}%, transparent)`;
}

export function ClassifierConfusionMatrix({
  confusion,
}: {
  readonly confusion: ClassifierReport['confusion'];
}): ReactNode {
  const { labels, matrix } = confusion;
  const size = labels.length;
  const worst = worstConfusions(confusion);
  const isWorst = (row: number, col: number): boolean => worst.some((item) => item.row === row && item.col === col);

  if (size === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="overflow-x-auto">
        <table
          data-testid="clf-matrix"
          aria-label="混淆矩阵"
          className="w-full table-fixed border-collapse text-[9px] tabular-nums"
          style={{ minWidth: LABEL_COL + size * CELL }}
        >
          <caption className="sr-only">行：真实类别；列：预测类别</caption>
          <colgroup>
            <col style={{ width: LABEL_COL }} />
            {labels.map((label) => <col key={label} />)}
          </colgroup>
          <thead>
            <tr>
              <td aria-hidden="true" />
              {labels.map((label) => (
                <th key={label} scope="col" title={`预测 ${label}`} className="truncate font-normal text-faint">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((rowLabel, row) => {
              const total = rowTotal(matrix, row, size);
              return (
                <tr key={rowLabel}>
                  <th scope="row" title={`真实 ${rowLabel}`} className="truncate pr-1 text-right font-normal text-faint">{rowLabel}</th>
                  {labels.map((colLabel, col) => {
                    const count = cellCount(matrix, row, col);
                    const rate = total > 0 ? count / total : 0;
                    const diagonal = row === col;
                    const flagged = isWorst(row, col);
                    const style = count === 0 ? undefined : {
                      backgroundColor: diagonal ? tint('--state-confirmed', 15 + rate * 55) : tint('--state-failed', 25 + rate * 65),
                    };
                    return (
                      <td
                        key={colLabel}
                        aria-label={`真实 ${rowLabel}，预测 ${colLabel}：${count}`}
                        title={`真实 ${rowLabel} → 预测 ${colLabel}：${count}`}
                        data-count={count}
                        data-worst={flagged ? 'true' : undefined}
                        style={style}
                        className={`h-[18px] border border-line/40 p-0 text-center ${count === 0 ? 'text-transparent' : 'text-fg'} ${flagged ? 'ring-1 ring-inset ring-failed' : ''}`}
                      >
                        {count > 0 ? count : ''}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {worst.length > 0 ? (
        <ul data-testid="clf-worst" aria-label="最易混淆" className="flex flex-wrap gap-x-3 text-[10px] text-failed">
          {worst.map((item) => (
            <li key={`${item.row}-${item.col}`}>
              {labels[item.row]} → {labels[item.col]} · {item.count}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
