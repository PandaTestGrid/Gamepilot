/**
 * 控制/限制节点的参数表单：并行模式、重试次数与间隔、超时/冷却秒数。
 *
 * 参数键与引擎同口径（`core/policy_model.py`）：`mode` / `retries` / `cooldown` / `seconds`。
 */
import { type ReactNode, useId } from 'react';

import { PolicyField } from '@/features/policy/PolicyField';
import type { PolicyNode } from '@/lib/policy/types';
import { cn } from '@/lib/utils';

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function seconds(value: unknown, fallback: number): string {
  return String(num(value, fallback));
}

function parseNumber(text: string, fallback: number): number {
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function PolicyStructureFields({
  node,
  onChange,
  compact = false,
}: {
  readonly node: PolicyNode;
  readonly onChange: (params: Record<string, unknown>) => void;
  readonly compact?: boolean;
}): ReactNode {
  const params = node.params;
  const fieldId = useId();
  const patch = (next: Record<string, unknown>): void => {
    onChange({ ...params, ...next });
  };
  const inputCls = cn(
    'w-full rounded-sm border border-line bg-canvas px-1.5 text-fg focus:border-brand focus:outline-none',
    compact ? 'h-5 text-[10px]' : 'h-6 text-badge',
  );

  if (node.type === 'parallel') {
    return (
      <div className="space-y-2" data-testid="policy-structure-fields">
        <PolicyField id={`policy-parallel-mode-${fieldId}`} label="完成条件">
          <select
            aria-label="并行完成条件"
            data-testid="policy-structure-mode"
            value={params.mode === 'any' ? 'any' : 'all'}
            onChange={(event) => patch({ mode: event.target.value })}
            className={inputCls}
          >
            <option value="all">全部成功</option>
            <option value="any">任一成功</option>
          </select>
        </PolicyField>
      </div>
    );
  }

  if (node.type === 'retry') {
    return (
      <div className="space-y-2" data-testid="policy-structure-fields">
        <div className="grid grid-cols-2 gap-1">
          <PolicyField id={`policy-retry-count-${fieldId}`} label="重试次数">
            <input
              aria-label="重试次数"
              data-testid="policy-structure-retries"
              type="number"
              min={0}
              max={100}
              step={1}
              value={num(params.retries, 2)}
              onChange={(event) =>
                patch({
                  retries: Math.min(100, Math.max(0, Math.round(parseNumber(event.target.value, 2)))),
                })
              }
              className={inputCls}
            />
          </PolicyField>
          <PolicyField id={`policy-retry-cooldown-${fieldId}`} label="间隔（秒）">
            <input
              aria-label="重试间隔"
              data-testid="policy-structure-cooldown"
              type="number"
              min={0}
              step={0.1}
              value={num(params.cooldown, 0)}
              onChange={(event) =>
                patch({ cooldown: Math.max(0, parseNumber(event.target.value, 0)) })
              }
              className={inputCls}
            />
          </PolicyField>
        </div>
      </div>
    );
  }

  if (node.type === 'until') {
    return (
      <div className="space-y-2" data-testid="policy-structure-fields">
        <PolicyField id={`policy-until-count-${fieldId}`} label="最多次数">
          <input
            aria-label="循环最多次数"
            data-testid="policy-structure-iterations"
            type="number"
            min={0}
            max={10000}
            step={1}
            title="0 表示不限"
            value={num(params.max_iterations, 0)}
            onChange={(event) =>
              patch({
                max_iterations: Math.min(
                  10000,
                  Math.max(0, Math.round(parseNumber(event.target.value, 0))),
                ),
              })
            }
            className={inputCls}
          />
        </PolicyField>
      </div>
    );
  }

  // timeout / cooldown / delay
  const isTimeout = node.type === 'timeout';
  const secondsLabel = isTimeout ? '超时（秒）' : node.type === 'delay' ? '延迟（秒）' : '冷却（秒）';
  return (
    <div className="space-y-2" data-testid="policy-structure-fields">
      <PolicyField id={`policy-seconds-${fieldId}`} label={secondsLabel}>
        <input
          aria-label={
            isTimeout ? '超时秒数' : node.type === 'delay' ? '延迟秒数' : '冷却秒数'
          }
          data-testid="policy-structure-seconds"
          type="number"
          min={0.1}
          step={0.1}
          value={seconds(params.seconds, isTimeout ? 2 : 1)}
          onChange={(event) => {
            const value = parseNumber(event.target.value, isTimeout ? 2 : 1);
            patch({ seconds: Math.max(0.1, Number(value.toFixed(1))) });
          }}
          className={inputCls}
        />
      </PolicyField>
    </div>
  );
}
