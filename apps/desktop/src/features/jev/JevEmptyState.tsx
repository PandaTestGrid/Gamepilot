/**
 * Jev 空画布引导：没积木时给一个可跑的起手模板，而不是一张白板。
 * 文案只保留「问题 → 动作」和两个模板名，不放教程。
 */
import { type ReactNode } from 'react';

export function JevEmptyState({
  onMinimal,
  onMatch3,
  disabled = false,
}: {
  readonly onMinimal: () => void;
  readonly onMatch3: () => void;
  readonly disabled?: boolean;
}): ReactNode {
  const buttonClass =
    'flex h-7 w-full items-center justify-center rounded-sm border border-line px-2 text-badge text-dim hover:border-line-strong hover:bg-raised hover:text-fg disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-3">
      <div
        data-testid="jev-empty-state"
        className="pointer-events-auto w-[280px] rounded-sm border border-line bg-panel p-3 shadow-sm"
      >
        <p className="text-ui font-medium text-fg">还没有积木</p>
        <div className="mt-2 flex items-center gap-1 text-[10px] text-dim" data-testid="jev-pipeline">
          <span className="rounded-sm border border-line bg-canvas px-1.5 py-0.5">问题</span>
          <span className="text-faint">→</span>
          <span className="rounded-sm border border-line bg-canvas px-1.5 py-0.5">动作</span>
          <span className="text-faint">·</span>
          <span className="rounded-sm border border-dashed border-line px-1.5 py-0.5 text-faint">
            停止（可选）
          </span>
        </div>
        <div className="mt-2 flex flex-col gap-1">
          <button
            type="button"
            disabled={disabled}
            title="一个「问题 → 动作」的最小可运行例子"
            onClick={onMinimal}
            className={buttonClass}
          >
            最小自动化
          </button>
          <button
            type="button"
            disabled={disabled}
            title="两个选格子问题 + 起点/终点来自答案的滑动"
            onClick={onMatch3}
            className={buttonClass}
          >
            消消乐模板
          </button>
        </div>
      </div>
    </div>
  );
}
