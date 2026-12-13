/** 数据集 Tab（Dataset Manager）：范围统计 + 来源/类别选择 + 样本/问题；一键去训练。 */
import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

import { DatasetIssues } from '@/features/recognizers/training/DatasetIssues';
import { DatasetSamples } from '@/features/recognizers/training/DatasetSamples';
import { TrainScopeForm } from '@/features/recognizers/training/TrainScopeForm';
import type { DatasetPreview } from '@/lib/rpc';

export function DatasetTab({
  preview,
  loading,
  previewError,
  reload,
  selectedSources,
  selectedClasses,
  scopeImages,
  scopeBoxes,
  onToggleSource,
  onAllSources,
  onToggleClass,
  onAllClasses,
  onGoTraining,
}: {
  readonly preview: DatasetPreview | null;
  readonly loading: boolean;
  readonly previewError: string | null;
  readonly reload: () => Promise<void>;
  readonly selectedSources: readonly string[];
  readonly selectedClasses: readonly string[];
  readonly scopeImages: number;
  readonly scopeBoxes: number;
  readonly onToggleSource: (workflow: string) => void;
  readonly onAllSources: (all: boolean) => void;
  readonly onToggleClass: (label: string) => void;
  readonly onAllClasses: (all: boolean) => void;
  readonly onGoTraining: () => void;
}): ReactNode {
  return (
    <div data-testid="ws-dataset" className="flex h-full flex-col gap-3">
      <div className="flex shrink-0 items-center gap-3 rounded-sm border border-line bg-panel px-3 py-1.5 text-badge">
        <span data-testid="ws-dataset-stats" className="min-w-0 flex-1 truncate text-fg">
          {selectedSources.length} 工作流 · {selectedClasses.length} 类别 · {scopeImages} 图 ·{' '}
          {scopeBoxes} 框
        </span>
        <span className="max-w-[40%] truncate text-[10px] text-faint" title={preview?.root ?? ''}>
          {preview?.root ?? '正在读取工作区…'}
        </span>
        <button
          type="button"
          data-testid="ws-dataset-refresh"
          onClick={() => void reload()}
          className="h-6 shrink-0 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg"
        >
          刷新
        </button>
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-badge text-dim">
          <Loader2 className="size-3.5 animate-spin" />
          正在检查训练数据…
        </p>
      ) : previewError ? (
        <div className="flex flex-col items-start gap-2 text-badge text-failed">
          <span>检查训练数据失败：{previewError}</span>
          <button
            type="button"
            onClick={() => void reload()}
            className="h-7 rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg"
          >
            重试
          </button>
        </div>
      ) : preview ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-[320px_minmax(0,1fr)] lg:overflow-hidden">
          <div className="min-h-0 overflow-y-auto">
            <TrainScopeForm
              preview={preview}
              selectedSources={selectedSources}
              selectedClasses={selectedClasses}
              busy={false}
              onToggleSource={onToggleSource}
              onAllSources={onAllSources}
              onToggleClass={onToggleClass}
              onAllClasses={onAllClasses}
            />
          </div>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <DatasetSamples samples={preview.samples ?? []} />
            <DatasetIssues blockers={preview.blockers} warnings={preview.warnings} />
          </div>
        </div>
      ) : null}

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line pt-2">
        <button
          type="button"
          data-testid="ws-go-training"
          disabled={selectedSources.length === 0 || selectedClasses.length === 0}
          onClick={onGoTraining}
          className="h-8 rounded-sm border border-brand/50 px-4 text-body text-brand hover:bg-brand/10 disabled:cursor-not-allowed disabled:opacity-40"
        >
          用所选范围去训练 →
        </button>
      </div>
    </div>
  );
}
