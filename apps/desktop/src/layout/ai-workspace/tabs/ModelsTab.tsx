/** 模型 Tab（模型管理）：视觉提示 + 训练模型列表（设为当前/删除/训练新模型）+ 分类器列表（删除）。 */
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { ClassifierModelList } from '@/components/training/ClassifierModelList';
import { ModelTrainList, type ModelRow } from '@/components/training/ModelTrainList';
import { messageOf } from '@/lib/errors';
import { classifierRemove, modelRemove, yoloSetModel, type ClassifierDetail } from '@/lib/rpc';

export function ModelsTab({
  modelRows,
  classifierRows = [],
  currentModel,
  visualModelName,
  onChanged,
  onTrain,
}: {
  readonly modelRows: readonly ModelRow[];
  readonly classifierRows?: readonly ClassifierDetail[];
  readonly currentModel: string;
  readonly visualModelName: string;
  readonly onChanged: () => void;
  readonly onTrain: () => void;
}): ReactNode {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmingClassifier, setConfirmingClassifier] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const visualCurrent = modelRows.find((row) => row.name === currentModel)?.mode === 'prompt';
  const detectRows = modelRows.filter((row) => row.mode === 'fixed');

  const apply = async (name: string): Promise<void> => {
    setBusy(name);
    setNote(null);
    try {
      await yoloSetModel(name);
      setNote(`已切换到 ${name}（worker 重启约 3~10 秒）`);
      onChanged();
    } catch (caught) {
      setNote(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (name: string): Promise<void> => {
    setBusy(name);
    setNote(null);
    try {
      await modelRemove(name);
      setConfirming(null);
      setNote(`已删除 ${name}`);
      onChanged();
    } catch (caught) {
      setNote(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const removeClassifier = async (name: string): Promise<void> => {
    setBusy(name);
    setNote(null);
    try {
      await classifierRemove(name);
      setConfirmingClassifier(null);
      setNote(`已删除 ${name}`);
      onChanged();
    } catch (caught) {
      setNote(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-testid="ws-models" className="flex h-full flex-col gap-3 overflow-y-auto">
      {visualModelName || visualCurrent ? (
        <section
          data-testid="ws-model-visual"
          className="flex flex-col gap-1 rounded-sm border border-line bg-panel px-2.5 py-2 text-badge"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-fg">
              <Sparkles className="size-3" strokeWidth={1.75} />
              视觉提示（默认）
            </span>
            {visualCurrent ? (
              <span className="rounded-sm border border-confirmed/40 px-1 text-[10px] text-confirmed">当前</span>
            ) : (
              <button
                type="button"
                data-testid="ws-model-visual-set"
                disabled={busy !== null || !visualModelName}
                onClick={() => void apply(visualModelName)}
                className="h-6 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
              >
                设为当前
              </button>
            )}
          </div>
          <p className="truncate text-dim" title={visualModelName}>
            {visualModelName}
          </p>
        </section>
      ) : null}

      <ModelTrainList
        rows={detectRows}
        current={currentModel}
        busy={busy}
        confirming={confirming}
        onSet={(name) => void apply(name)}
        onRemove={(name) => setConfirming(name)}
        onConfirmRemove={(name) => void remove(name)}
        onCancelConfirm={() => setConfirming(null)}
      />

      <ClassifierModelList
        rows={classifierRows}
        busy={busy}
        confirming={confirmingClassifier}
        onRemove={(name) => setConfirmingClassifier(name)}
        onConfirmRemove={(name) => void removeClassifier(name)}
        onCancelConfirm={() => setConfirmingClassifier(null)}
      />

      <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
        <span data-testid="ws-models-note" className="min-w-0 flex-1 truncate text-badge text-dim">
          {note ?? ''}
        </span>
        <button
          type="button"
          data-testid="ws-new-train"
          onClick={onTrain}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-brand/50 px-3 text-brand hover:bg-brand/10"
        >
          <Sparkles className="size-3.5" strokeWidth={1.75} />
          训练新模型…
        </button>
      </div>
    </div>
  );
}
