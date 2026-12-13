import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { createTrainingDataset, listTrainingDatasets, type TrainingDataset, type TrainingDatasetProgress } from '@/lib/rpc/training-datasets';
import { messageOf } from '@/lib/errors';
import { TrainingDatasetEditor, type TrainingDatasetNavigation } from './TrainingDatasetEditor';
import { useTrainingProjectSelectionStore } from './training-project-selection.store';
import { CreateTrainingDatasetDialog } from '../dialogs/CreateTrainingDatasetDialog';
import { TrainingWorkspaceLoading, type TrainingLoadPhase } from './TrainingWorkspaceLoading';
import { trainingRead } from './training-load';
import { loadTrainingDocument, type TrainingDocument } from './training-dataset-loader';

const LAST_DATASET = 'gamepilot.training.lastDataset';
function remember(id: string): void { try { localStorage.setItem(LAST_DATASET, id); } catch { /* Storage is optional. */ } }
function previous(): string | null { try { return localStorage.getItem(LAST_DATASET); } catch { return null; } }
export function ModelTrainingDialog({ deviceId, onClose, embedded = false, datasetId }: { deviceId: string; onClose: () => void; embedded?: boolean; datasetId?: string }): ReactNode {
  const navigation = useRef<TrainingDatasetNavigation>(null);
  const [rows, setRows] = useState<TrainingDataset[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<TrainingDocument | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(false);
  const [phase, setPhase] = useState<TrainingLoadPhase>('listing');
  const [loadingName, setLoadingName] = useState('');
  const [progress, setProgress] = useState<TrainingDatasetProgress | null>(null);
  useEffect(() => {
    let disposed = false;
    void (async () => {
      if (datasetId) {
        setPhase('dataset');
        setLoadingName(useTrainingProjectSelectionStore.getState().documents.find(doc => doc.id === datasetId)?.name ?? '');
        const next = await loadTrainingDocument(datasetId, value => { if (!disposed) setProgress(value); });
        if (!disposed) setSelected(next);
        return;
      }
      const result = await trainingRead(listTrainingDatasets());
      if (disposed) return;
      const choices = result.datasets;
      if (!choices.length) {
        setRows([]); setCreating(true);
        return;
      }
      const choice = choices.find((item) => item.id === previous()) ?? choices[0]!;
      setRows(choices);
      setPhase('dataset'); setLoadingName(choice.name);
      const next = await loadTrainingDocument(choice.id, (value) => { if (!disposed) setProgress(value); });
      if (disposed) return;
      setRows(choices); setSelected(next); remember(next.id);
    })().catch((e: unknown) => { if (!disposed) setError(messageOf(e)); })
      .finally(() => { if (!disposed) setBusy(false); });
    return () => { disposed = true; };
  }, [attempt, datasetId]);
  const switchDataset = async (id: string) => {
    setBusy(true); setError('');
    try { const next = await loadTrainingDocument(id); setSelected(next); remember(next.id); }
    catch (e) { setError(messageOf(e)); } finally { setBusy(false); }
  };
  const retry = () => { setBusy(true); setError(''); setPhase('listing'); setLoadingName(''); setProgress(null); setAttempt((value) => value + 1); };
  const externalActions = useRef({ select: switchDataset, create: () => Promise.resolve(), retry });
  useEffect(() => { externalActions.current = {
    select: async (id: string) => {
      if (navigation.current) await navigation.current.leave(() => switchDataset(id));
      else if (!selected) await switchDataset(id);
    },
    create: async () => {
      const open = () => { setCreating(true); };
      if (navigation.current) await navigation.current.leave(open);
      else if (!selected) open();
    },
    retry,
  }; });
  useEffect(() => {
    if (!embedded || datasetId) return;
    return useTrainingProjectSelectionStore.getState().register({
      select: (id) => externalActions.current.select(id),
      create: () => externalActions.current.create(),
      retry: () => externalActions.current.retry(),
    });
  }, [embedded, datasetId]);
  useEffect(() => {
    if (embedded && !datasetId) useTrainingProjectSelectionStore.getState().publish({ rows, selectedId: selected?.id ?? null, busy: busy || creating, error });
  }, [embedded, datasetId, rows, selected, busy, creating, error]);
  const documentState = useRef({ busy, error, selected });
  useEffect(() => { documentState.current = { busy, error, selected }; }, [busy, error, selected]);
  useEffect(() => {
    if (!datasetId) return;
    return useTrainingProjectSelectionStore.getState().registerDocument(datasetId, {
      close: async () => {
        if (navigation.current) return navigation.current.close();
        // A loading/failed document has no editable data to persist.
        return !documentState.current.selected;
      },
    });
  }, [datasetId]);
  const create = async (name: string) => {
    const result = await createTrainingDataset(name);
    setRows((current) => [...current, { ...result, images: 0, boxes: 0 }]);
    const next = await loadTrainingDocument(result.id);
    setSelected(next); remember(result.id);
    setCreating(false);
  };
  return <section id="model-training-workspace" aria-label="模型训练" data-testid="model-training-workspace" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel text-body">
    {selected ? <TrainingDatasetEditor key={selected.id} {...selected} datasets={rows} busy={busy} deviceId={deviceId} embedded={embedded} navigationRef={navigation}
      onSelect={switchDataset} onCreate={() => { setCreating(true); return Promise.resolve(); }} onClose={onClose} error={error} /> : busy ? (
      <TrainingWorkspaceLoading phase={phase} datasetName={loadingName} progress={progress} onBack={embedded ? undefined : onClose} />
    ) : error ? <>
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="text-body font-medium text-fg">模型训练</span>
        {!embedded ? <button type="button" aria-label="返回工作流" title="返回工作流" onClick={onClose}
          className="ml-auto flex size-6 items-center justify-center text-dim hover:bg-raised hover:text-fg">
          <ArrowLeft className="size-4" />
        </button> : null}
      </header>
      <div className="flex min-h-0 flex-1 items-center overflow-auto px-8 py-10">
        <div className="w-full max-w-xl">
          <p className="text-body text-fg">数据集加载失败</p>
          <p role="alert" className="mt-2 break-words text-badge text-dim">{error}</p>
          <button type="button" onClick={retry}
            className="mt-5 h-7 rounded-sm border border-line bg-raised px-3 text-badge text-fg hover:bg-active focus-visible:outline-2 focus-visible:outline-brand">重试</button>
        </div>
      </div>
    </> : null}
    {creating ? <CreateTrainingDatasetDialog onCreate={create} onCancel={() => { setCreating(false); if (!selected) onClose(); }} /> : null}
  </section>;
}
