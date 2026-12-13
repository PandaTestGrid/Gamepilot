/** 分类器训练报告：总准确率、每类准确率、混淆矩阵、切分与警告。 */
import type { ReactNode } from 'react';

import type { ClassifierReport } from '@/lib/rpc';

import { ClassifierConfusionMatrix } from './ClassifierConfusionMatrix';
import { formatPercent, sizeText, splitText, windowText } from './classifier-report-logic';

export function ClassifierReportPanel({ report }: { readonly report: ClassifierReport }): ReactNode {
  const rows: ReadonlyArray<readonly [string, string]> = [
    ['输入尺寸', `${sizeText(report.inputSize)}${report.color === 'gray' ? ' 灰度' : ''}`],
    ['目标窗口', windowText(report.windowSize)],
    ['切分', splitText(report.split)],
    ...(report.params !== undefined ? [['参数量', report.params.toLocaleString('en-US')] as const] : []),
    ...(report.inferMsPer100 !== undefined ? [['推理', `${report.inferMsPer100} ms / 100`] as const] : []),
  ];
  const warnings = report.warnings ?? [];
  return (
    <section
      data-testid="clf-report"
      aria-label="分类器报告"
      className="mt-3 flex min-w-0 flex-col gap-3 border-t border-line pt-3 text-badge"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-fg">验证准确率</span>
        <span data-testid="clf-accuracy" className="text-body font-medium text-fg">{formatPercent(report.val.accuracy)}</span>
      </div>
      <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[10px]">
        <dt className="text-faint">验证样本</dt>
        <dd className="text-dim" data-testid="clf-val-samples">{report.val.samples}</dd>
        <dt className="text-faint">训练</dt>
        <dd className="text-dim">{report.train.samples} · {formatPercent(report.train.accuracy)}</dd>
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-faint">{name}</dt>
            <dd className="min-w-0 text-dim">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="flex flex-col gap-1">
        <h4 className="font-medium text-fg">每类准确率</h4>
        <ul data-testid="clf-per-class" aria-label="每类准确率" className="flex flex-col gap-0.5">
          {report.perClass.map((item) => (
            <li
              key={item.label}
              data-testid={`clf-class-${item.label}`}
              data-low-support={item.lowSupport ? 'true' : undefined}
              title={item.lowSupport ? `样本少（${item.support}），仅供参考` : undefined}
              className={`grid grid-cols-[2.5rem_2.5rem_minmax(0,1fr)_3rem] items-center gap-1.5 text-[10px] ${item.lowSupport ? 'opacity-50' : ''}`}
            >
              <span className="truncate text-fg">{item.label}</span>
              <span className="text-faint tabular-nums">n={item.support}</span>
              <span className="h-1 overflow-hidden rounded-full bg-raised">
                <span
                  className="block h-full bg-brand"
                  style={{ width: `${Math.round(Math.min(1, Math.max(0, item.accuracy ?? 0)) * 100)}%` }}
                />
              </span>
              <span className="text-right tabular-nums text-dim">{formatPercent(item.accuracy)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex min-w-0 flex-col gap-1">
        <h4 className="font-medium text-fg">混淆矩阵</h4>
        <ClassifierConfusionMatrix confusion={report.confusion} />
      </section>

      {warnings.length > 0 ? (
        <ul data-testid="clf-warnings" className="flex flex-col gap-0.5 text-[10px] text-pending">
          {warnings.map((line) => <li key={line}>{line}</li>)}
        </ul>
      ) : null}
    </section>
  );
}
