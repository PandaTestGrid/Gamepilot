/** 分类器列表：名称 / 类别数 / 输入尺寸 / 验证准确率 / 大小，可删除（二次确认）；没有「设为当前」。 */
import { Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

import type { ClassifierDetail } from '@/lib/rpc';

import { formatPercent } from './classifier-report-logic';

export function ClassifierModelList({
  rows,
  busy,
  confirming,
  onRemove,
  onConfirmRemove,
  onCancelConfirm,
}: {
  readonly rows: readonly ClassifierDetail[];
  readonly busy: string | null;
  readonly confirming: string | null;
  readonly onRemove: (name: string) => void;
  readonly onConfirmRemove: (name: string) => void;
  readonly onCancelConfirm: () => void;
}): ReactNode {
  if (rows.length === 0) return null;
  return (
    <section data-testid="ws-classifiers" className="flex flex-col gap-1.5">
      <span className="text-body text-fg">分类器</span>
      <ul className="flex flex-col divide-y divide-line/60 rounded-sm border border-line">
        {rows.map((row, index) => (
          <li key={row.name} data-testid={`clf-model-row-${index}`} className="flex flex-col gap-1 px-2 py-1.5 text-badge">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-fg" title={row.name}>{row.name}</span>
              <span data-testid={`clf-model-kind-${index}`} className="shrink-0 rounded-sm border border-brand/40 px-1 text-[10px] text-brand">分类器</span>
              {confirming === row.name ? (
                <>
                  <button type="button" data-testid={`clf-model-remove-confirm-${index}`} disabled={busy === row.name}
                    onClick={() => onConfirmRemove(row.name)}
                    className="h-6 shrink-0 rounded-sm border border-failed/60 px-2 text-[10px] text-failed hover:bg-failed/10">
                    确认删除
                  </button>
                  <button type="button" data-testid={`clf-model-remove-cancel-${index}`} onClick={onCancelConfirm}
                    className="h-6 shrink-0 rounded-sm border border-line px-2 text-[10px] text-faint">
                    取消
                  </button>
                </>
              ) : (
                <button type="button" data-testid={`clf-model-remove-${index}`} aria-label={`删除分类器 ${row.name}`}
                  disabled={busy === row.name} onClick={() => onRemove(row.name)}
                  className="flex h-6 shrink-0 items-center gap-0.5 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40">
                  <Trash2 className="size-3" />
                  删除
                </button>
              )}
            </div>
            <span className="flex flex-wrap items-center gap-2 text-[10px] text-faint">
              <span>{row.classes.length} 个类别</span>
              <span>{row.inputSize[0]}×{row.inputSize[1]}</span>
              {row.metrics?.valAccuracy !== undefined ? <span>验证 {formatPercent(row.metrics.valAccuracy)}</span> : null}
              {row.sizeMb !== undefined ? <span>{row.sizeMb.toFixed(1)} MB</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
