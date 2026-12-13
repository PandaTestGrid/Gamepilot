/**
 * 「训练模型」列表（模型选择弹窗的第二段）：每行名称/类别数/mAP50/时间/大小，
 * 支持设为当前与删除（当前模型禁用删除）。
 */
import { Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

import type { YoloModelDetail, YoloModelType } from '@/lib/rpc';

export interface ModelRow {
  readonly name: string;
  readonly detail: YoloModelDetail | null;
  /** 权重类型（模型登记表）：prompt / fixed / 空（未登记） */
  readonly mode: YoloModelType;
}

export function ModelTrainList({
  rows,
  current,
  busy,
  confirming,
  onSet,
  onRemove,
  onConfirmRemove,
  onCancelConfirm,
}: {
  readonly rows: readonly ModelRow[];
  readonly current: string;
  readonly busy: string | null;
  readonly confirming: string | null;
  readonly onSet: (name: string) => void;
  readonly onRemove: (name: string) => void;
  readonly onConfirmRemove: (name: string) => void;
  readonly onCancelConfirm: () => void;
}): ReactNode {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-body text-fg">训练模型</span>
        <span className="text-[10px] text-faint">类别固定在权重里；当前模型不能删除</span>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-sm border border-dashed border-line px-2 py-3 text-center text-badge text-faint">
          还没有训练模型：点底部「训练新模型…」用当前标注训练一个
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line/60 rounded-sm border border-line">
          {rows.map((row, index) => {
            const isCurrent = row.name === current;
            const detail = row.detail;
            return (
              <li
                key={row.name}
                data-testid={`model-row-${index}`}
                className="flex flex-col gap-1 px-2 py-1.5 text-badge"
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-fg" title={row.name}>
                    {row.name}
                  </span>
                  {detail?.role === 'locator' ? (
                    <span
                      data-testid={`model-role-${index}`}
                      className="shrink-0 rounded-sm border border-brand/40 px-1 text-[10px] text-brand"
                    >
                      定位器
                    </span>
                  ) : null}
                  {isCurrent ? (
                    <span className="shrink-0 rounded-sm border border-confirmed/40 px-1 text-[10px] text-confirmed">
                      当前
                    </span>
                  ) : null}
                  <button
                    type="button"
                    data-testid={`model-set-${index}`}
                    disabled={isCurrent || busy === row.name}
                    onClick={() => onSet(row.name)}
                    className="h-6 shrink-0 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
                  >
                    {busy === row.name ? '切换中…' : '设为当前'}
                  </button>
                  {confirming === row.name ? (
                    <>
                      <button
                        type="button"
                        data-testid={`model-remove-confirm-${index}`}
                        disabled={busy === row.name}
                        onClick={() => onConfirmRemove(row.name)}
                        className="h-6 shrink-0 rounded-sm border border-failed/60 px-2 text-[10px] text-failed hover:bg-failed/10"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        data-testid={`model-remove-cancel-${index}`}
                        onClick={onCancelConfirm}
                        className="h-6 shrink-0 rounded-sm border border-line px-2 text-[10px] text-faint"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid={`model-remove-${index}`}
                      disabled={isCurrent || busy === row.name}
                      title={isCurrent ? '当前模型不能删：先切换到别的模型' : '删除这个模型权重'}
                      onClick={() => onRemove(row.name)}
                      className="flex h-6 shrink-0 items-center gap-0.5 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
                    >
                      <Trash2 className="size-3" />
                      删除
                    </button>
                  )}
                </div>
                <span className="flex flex-wrap items-center gap-2 text-[10px] text-faint">
                  <span>{detail?.classes?.length ?? 0} 个类别</span>
                  {detail?.metrics?.mAP50 !== undefined ? (
                    <span>mAP50 {detail.metrics.mAP50.toFixed(3)}</span>
                  ) : null}
                  {detail?.createdAt ? <span>{formatTime(detail.createdAt)}</span> : null}
                  {detail?.sizeMb !== undefined ? <span>{detail.sizeMb.toFixed(1)} MB</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function formatTime(value: string | number): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}
