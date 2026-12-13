import { useEffect, type ReactNode } from 'react';
import { CreateTrainingDatasetDialog } from '@/layout/dialogs/CreateTrainingDatasetDialog';
import { Database, Plus } from 'lucide-react';
import { DockPanelHeader } from '@/layout/docking/DockPanelChrome';
import { PROJECT_LIST_ADD, PROJECT_LIST_BODY, PROJECT_LIST_HEADER, PROJECT_LIST_ROW } from '@/layout/shell/project-list-style';
import { useTrainingProjectSelectionStore } from './training-project-selection.store';

export function TrainingProjectList(): ReactNode {
  const { rows, selectedId, busy, pending, error, actions, request, refresh, creating, createProject, cancelCreate } = useTrainingProjectSelectionStore();
  useEffect(() => { if (!useTrainingProjectSelectionStore.getState().actions) void refresh(); }, [refresh]);
  const disabled = busy || pending;
  return <section aria-label="训练项目" className="flex h-full min-h-0 flex-1 flex-col bg-panel">
    <DockPanelHeader><header className={PROJECT_LIST_HEADER}>
      <span className="min-w-0 shrink-0 truncate whitespace-nowrap text-body text-fg">模型训练</span>
      <span className="min-w-0 flex-1" />
      <button type="button" aria-label="新建训练项目" title="新建训练项目" disabled={disabled}
        onClick={() => { void request(); }} className={PROJECT_LIST_ADD}>
        <Plus aria-hidden="true" className="size-3" strokeWidth={1.75} />新建
      </button>
    </header></DockPanelHeader>
    {busy || pending ? <p role="status" className="px-2 py-1 text-badge text-dim">{pending ? '正在切换数据集' : '正在读取数据集'}</p> : null}
    {error ? <div className="px-2 py-1 text-badge">
      <p role="alert" className="break-words text-failed">{error}</p>
      {!selectedId ? <button type="button" disabled={disabled} onClick={() => { if (actions) actions.retry(); else void refresh(); }}
        className="mt-2 text-fg hover:text-brand disabled:opacity-40">重试</button> : null}
    </div> : null}
    <div aria-label="数据集" className={PROJECT_LIST_BODY}>
      {rows.map((dataset) => <button key={dataset.id} type="button" aria-pressed={dataset.id === selectedId}
        disabled={disabled} title={dataset.name} onClick={() => { void request(dataset.id); }}
        className={`${PROJECT_LIST_ROW} ${dataset.id === selectedId ? 'bg-active' : ''}`}>
        <Database aria-hidden="true" className={`size-3.5 shrink-0 ${dataset.id === selectedId ? 'text-brand' : 'text-faint'}`} strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">{dataset.name}</span>
      </button>)}
    </div>
    {creating ? <CreateTrainingDatasetDialog onCreate={createProject} onCancel={cancelCreate} /> : null}
  </section>;
}
