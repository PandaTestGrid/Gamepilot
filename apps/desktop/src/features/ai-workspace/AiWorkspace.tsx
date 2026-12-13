/**
 * AI 工作台（v4）：全屏覆盖层 + 左导航（数据集/训练/评估/模型）。
 *
 * 只做布局与会话编排；各 Tab 复用既有组件与 hook。入口在 device 侧用 React.lazy 挂载。
 */
import { Boxes, BrainCircuit, ChartNoAxesCombined, Database, Layers, X } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { useTrainSession } from '@/features/recognizers/training/use-train-session';
import { cn } from '@/lib/utils';

import { useTrainLog } from './use-train-log';
import { useWorkspaceData } from './use-workspace-data';
import { DatasetTab } from './tabs/DatasetTab';
import { EvalTab } from './tabs/EvalTab';
import { ModelsTab } from './tabs/ModelsTab';
import { TrainingTab } from './tabs/TrainingTab';

export type WorkspaceTab = 'dataset' | 'training' | 'eval' | 'models';

const TABS: ReadonlyArray<{ id: WorkspaceTab; label: string; icon: ReactNode }> = [
  { id: 'dataset', label: '数据集', icon: <Database className="size-3.5" strokeWidth={1.75} /> },
  { id: 'training', label: '训练', icon: <BrainCircuit className="size-3.5" strokeWidth={1.75} /> },
  { id: 'eval', label: '评估', icon: <ChartNoAxesCombined className="size-3.5" strokeWidth={1.75} /> },
  { id: 'models', label: '模型', icon: <Boxes className="size-3.5" strokeWidth={1.75} /> },
];

export function AiWorkspace({
  open,
  initialTab = 'dataset',
  onClose,
  onChanged,
}: {
  readonly open: boolean;
  readonly initialTab?: WorkspaceTab;
  readonly onClose: () => void;
  readonly onChanged?: () => void;
}): ReactNode {
  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const data = useWorkspaceData(open);
  const session = useTrainSession({
    canStart: () => data.canTrain,
    buildOptions: data.buildOptions,
  });
  const logs = useTrainLog(session.jobId);

  if (!open) {
    return null;
  }

  const modelsChanged = (): void => {
    void data.refreshModels();
    onChanged?.();
  };
  const currentModelChip = data.currentDetail?.modelType === 'detect'
    ? `训练模型 ${data.currentModel}${
        data.currentDetail?.metrics?.mAP50 !== undefined
          ? ` · mAP50 ${data.currentDetail.metrics.mAP50.toFixed(3)}`
          : ''
      }`
    : `视觉提示 ${data.visualModelName}`;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-canvas text-body" data-testid="ai-workspace">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
        <Layers className="size-4 shrink-0 text-brand" strokeWidth={1.75} />
        <span className="shrink-0 font-medium text-fg">AI 工作台</span>
        <span className="min-w-0 flex-1 truncate text-badge text-faint" title={data.preview?.root ?? ''}>
          {data.preview?.root ?? '正在读取工作区…'}
        </span>
        <span
          data-testid="ws-model-chip"
          className="shrink-0 rounded-sm border border-line px-2 py-0.5 text-badge text-dim"
          title={currentModelChip}
        >
          {currentModelChip}
        </span>
        <button
          type="button"
          data-testid="ai-workspace-close"
          aria-label="关闭 AI 工作台"
          onClick={onClose}
          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav data-testid="ws-nav" className="flex w-[168px] shrink-0 flex-col gap-0.5 border-r border-line bg-panel p-2">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`ws-nav-${item.id}`}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => setTab(item.id)}
              className={cn(
                'flex h-8 items-center gap-2 rounded-sm px-2 text-badge',
                tab === item.id
                  ? 'bg-brand/10 text-brand'
                  : 'text-dim hover:bg-raised hover:text-fg',
              )}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>

        <main className="min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas px-4 py-3">
          {tab === 'dataset' ? (
            <DatasetTab
              preview={data.preview}
              loading={data.loading}
              previewError={data.previewError}
              reload={data.reload}
              selectedSources={data.selectedSources}
              selectedClasses={data.selectedClasses}
              scopeImages={data.scopeImages}
              scopeBoxes={data.scopeBoxes}
              onToggleSource={data.toggleSource}
              onAllSources={data.allSources}
              onToggleClass={data.toggleClass}
              onAllClasses={data.allClasses}
              onGoTraining={() => setTab('training')}
            />
          ) : tab === 'training' ? (
            <TrainingTab
              preview={data.preview}
              data={data}
              session={session}
              logs={logs}
              onChangeScope={() => setTab('dataset')}
              onModelsChanged={modelsChanged}
            />
          ) : tab === 'eval' ? (
            <EvalTab detectRows={data.detectRows} currentModel={data.currentModel} preview={data.preview} />
          ) : (
            <ModelsTab
              modelRows={data.modelRows}
              currentModel={data.currentModel}
              visualModelName={data.visualModelName}
              onChanged={modelsChanged}
              onTrain={() => setTab('training')}
            />
          )}
        </main>
      </div>
    </div>
  );
}
