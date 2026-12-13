/** One workspace: filters left, selected image preview center, training controls right. */
import type { ReactNode } from 'react';
import { DatasetIssues } from '@/components/training/DatasetIssues';
import { DatasetSamples } from '@/components/training/DatasetSamples';
import { TrainScopeForm } from '@/components/training/TrainScopeForm';
import type { WorkspaceData } from '../use-workspace-data';
import { usePreviewPage } from '../use-preview-page';
import { DatasetLoading } from './DatasetLoading';

export function DatasetTab({ data, busy, children }: {
  readonly data: WorkspaceData; readonly busy: boolean; readonly children: ReactNode;
}): ReactNode {
  const { preview, scopePreview, loading, scopeLoading, previewError, scopeError } = data;
  const paging = usePreviewPage(preview, scopeLoading ? null : scopePreview,
    data.selectedSources, data.selectedClasses, data.buildOptions().annotationSnapshot);
  const pageBusy = loading || scopeLoading || paging.loading;
  return (
    <div data-testid="ws-dataset" className="flex h-full min-h-0 flex-col">
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-line px-3 text-badge">
        <span data-testid="ws-dataset-stats" className="truncate text-fg">
          {loading ? '读取中…' : scopeLoading ? '更新范围…' : `${data.selectedSources.length} 工作流 · ${data.selectedClasses.length} 类别 · ${data.scopeImages} 图 · ${data.scopeBoxes} 框`}
        </span>
        <button type="button" data-testid="ws-dataset-refresh" disabled={busy || loading} onClick={() => void data.reload()}
          className="h-6 shrink-0 rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg disabled:opacity-40">刷新</button>
      </header>
      <div data-testid="ws-dataset-columns" className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[250px_minmax(0,1fr)_340px] lg:overflow-hidden">
        <aside aria-label="数据筛选" data-testid="ws-dataset-filters" className="flex min-h-0 min-w-0 flex-col overflow-y-auto border-b border-line p-3 lg:overflow-hidden lg:border-r lg:border-b-0">
          {preview ? <TrainScopeForm preview={preview} selectedSources={data.selectedSources} selectedClasses={data.selectedClasses}
            busy={busy || loading} stacked onToggleSource={data.toggleSource} onAllSources={data.allSources}
            onToggleClass={data.toggleClass} onAllClasses={data.allClasses} /> : null}
        </aside>
        <section aria-label="数据集展示" aria-busy={pageBusy} data-testid="ws-dataset-gallery" className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-3">
          {paging.total > 0 ? (
            <nav aria-label="样本分页" className="flex shrink-0 items-center justify-end gap-2 text-badge">
              <span data-testid="ws-dataset-page" className="text-faint">第 {paging.page} / {paging.pageCount} 页 · 共 {paging.total} 张</span>
              <button type="button" aria-label="上一页" disabled={pageBusy || paging.page <= 1}
                onClick={() => paging.goToPage(paging.page - 1)}
                className="h-6 rounded-sm border border-line px-2 text-dim hover:bg-raised disabled:opacity-40">上一页</button>
              <button type="button" aria-label="下一页" disabled={pageBusy || paging.page >= paging.pageCount}
                onClick={() => paging.goToPage(paging.page + 1)}
                className="h-6 rounded-sm border border-line px-2 text-dim hover:bg-raised disabled:opacity-40">下一页</button>
            </nav>
          ) : null}
          {loading || (paging.loading && !scopeLoading && !previewError && !scopeError) ? (
            <DatasetLoading progress={loading ? data.progress : null} />
          ) : previewError || scopeError || paging.error ? (
            <div className="flex items-center gap-2 text-badge">
              <p role="alert" className="text-failed">读取数据集失败：{previewError || scopeError || paging.error}</p>
              {paging.error ? <button type="button" onClick={paging.retry} className="rounded-sm border border-line px-2 text-dim hover:bg-raised">重试</button> : null}
            </div>
          ) : scopePreview ? (
            <>
              <DatasetSamples samples={(scopeLoading ? scopePreview : paging.preview)?.samples ?? []} totalImages={scopeLoading ? scopePreview.totalImages : paging.total} />
              <DatasetIssues blockers={scopePreview.blockers} warnings={scopePreview.warnings} />
            </>
          ) : null}
        </section>
        {children}
      </div>
    </div>
  );
}
