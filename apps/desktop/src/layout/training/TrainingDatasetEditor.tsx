import { useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { DatasetEditor } from '@/features/device/annotate/DatasetEditor';
import type { RecordingTake } from '@/lib/recording-take';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import type { TrainingDataset } from '@/lib/rpc/training-datasets';
import { useTrainingDatasetSave } from './use-training-dataset-save';

export interface TrainingDatasetNavigation {
  leave: (action: () => void | Promise<void>) => Promise<void>;
  close: () => Promise<boolean>;
}

export function TrainingDatasetEditor({
  id,
  name,
  marks,
  recordings,
  deviceId,
  mediaSessionId,
  datasets,
  busy,
  error,
  onSelect,
  onCreate,
  onClose,
  embedded = false,
  navigationRef,
}: {
  embedded?: boolean;
  navigationRef?: Ref<TrainingDatasetNavigation>;
  id: string;
  name: string;
  marks: ExampleMark[];
  recordings?: RecordingTake[];
  deviceId: string;
  mediaSessionId: string;
  datasets: TrainingDataset[];
  busy: boolean;
  error: string;
  onSelect: (id: string) => Promise<void>;
  onCreate: () => Promise<void>;
  onClose: () => void;
}): ReactNode {
  const persistence = useTrainingDatasetSave(id, mediaSessionId, { marks, recordings: recordings ?? [] });
  const [leaving, setLeaving] = useState(false);
  const navigationBlocked = useRef(false);
  const leavingRef = useRef(false);
  const leave = async (action: () => void | Promise<void>) => {
    if (leavingRef.current || busy || navigationBlocked.current) return;
    leavingRef.current = true;
    setLeaving(true);
    try { await persistence.flush(); await action(); }
    finally { leavingRef.current = false; setLeaving(false); }
  };
  useImperativeHandle(navigationRef, () => ({ leave, close: async () => {
    let completed = false;
    await leave(() => { completed = true; });
    return completed;
  } }));
  const leaveFromHeader = (action: () => void | Promise<void>) => { void leave(action).catch(() => undefined); };
  return (
    <div
      inert={leaving || undefined}
      aria-busy={busy}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {/* 载入/切换数据集时只给一条顶部进度条：不再给整块编辑器加 inert（那会把所有按钮事件吞掉）。 */}
      {busy ? (
        <div
          role="status"
          aria-label="正在载入数据集"
          className="pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 animate-pulse bg-brand"
        />
      ) : null}
      <DatasetEditor
        deviceId={deviceId}
        mediaSessionId={mediaSessionId}
        datasetId={id}
        datasetName={name}
        initialDatasetMarks={marks}
        initialDatasetRecordings={recordings}
        onDatasetMarksChange={persistence.changed}
        onSaveDataset={persistence.save}
        onClose={() => leaveFromHeader(onClose)}
        header={(dialog, tabs) => {
          const navigationBusy =
            busy ||
            leaving ||
            dialog.recording ||
            dialog.running ||
            dialog.assistBusy ||
            dialog.projectBusy ||
            dialog.saving;
          navigationBlocked.current = dialog.recording || dialog.running || dialog.assistBusy || dialog.projectBusy || dialog.saving;
          if (embedded) return <>{error ? <p role="alert" className="shrink-0 px-2 py-1 text-badge text-failed">{error}</p> : null}{persistence.state ? <span role="status" className="sr-only">{persistence.state}</span> : null}</>;
          return (
            <header className="flex min-h-7 shrink-0 flex-wrap items-center gap-2 border-b border-line px-2">
              {!embedded ? <span className="shrink-0 text-body font-medium text-fg">模型训练</span> : null}
              {!embedded ? <select
                aria-label="当前数据集"
                value={id}
                disabled={navigationBusy}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next !== id) leaveFromHeader(() => onSelect(next));
                }}
                className="h-6 min-w-0 max-w-48 rounded-sm border border-line bg-canvas px-2 text-badge text-fg focus:border-brand focus:outline-none disabled:opacity-40"
              >
                {datasets.map((dataset) => (
                  <option key={dataset.id} value={dataset.id}>
                    {dataset.name}
                  </option>
                ))}
              </select> : null}
              {tabs}
              <span role="status" className="ml-auto text-badge text-dim">
                {persistence.state}
              </span>
              {error ? (
                <span role="alert" className="text-badge text-failed">
                  {error}
                </span>
              ) : null}
              {!embedded ? <button
                type="button"
                disabled={navigationBusy}
                onClick={() => leaveFromHeader(onCreate)}
                className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-2 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
              >
                <Plus className="size-3.5" />
                新建
              </button> : null}
              {!embedded ? <button
                type="button"
                aria-label="返回工作流"
                title="返回工作流"
                disabled={navigationBusy}
                onClick={() => leaveFromHeader(onClose)}
                className="flex size-6 items-center justify-center text-dim hover:bg-raised disabled:opacity-40"
              >
                <ArrowLeft className="size-4" />
              </button> : null}
            </header>
          );
        }}
      />
    </div>
  );
}
