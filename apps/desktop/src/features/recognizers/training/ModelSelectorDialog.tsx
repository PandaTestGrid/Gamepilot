/**
 * 模型选择/管理弹窗：视觉提示（默认，零训练） + 训练模型列表（切换/删除/训练新模型）。
 *
 * 取代原来「裸 .pt 下拉」的主交互：.pt 列表只在高级/旧入口里保留。
 * 设为当前走 `yolo.model.set`（会重启 worker），删除走 `model.remove`（当前模型后端会拒绝）。
 */
import { Cpu, Loader2, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { messageOf } from '@/lib/errors';
import { modelRemove, yoloModels, yoloSetModel, type YoloModelsPayload } from '@/lib/rpc';

import { ModelTrainList, type ModelRow } from './ModelTrainList';
import { TrainDialog } from './TrainDialog';

const DEFAULT_VISUAL_MODEL = 'yoloe-11s-seg.pt';

export function ModelSelectorDialog({
  open,
  onClose,
  currentModel,
  onChanged,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly currentModel?: string;
  readonly onChanged: () => void;
}): ReactNode {
  const [data, setData] = useState<YoloModelsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [trainOpen, setTrainOpen] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setData(await yoloModels());
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    let disposed = false;
    void yoloModels()
      .then((result) => {
        if (!disposed) {
          setData(result);
        }
      })
      .catch((caught: unknown) => {
        if (!disposed) {
          setError(messageOf(caught));
        }
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const current = data?.model ?? currentModel ?? '';
  const rows: ModelRow[] = (data?.models ?? []).map((name) => {
    const detail = data?.details?.[name] ?? null;
    const visual = (detail?.modelType ?? (name.includes('yoloe') ? 'yoloe' : 'detect')) === 'yoloe';
    return { name, detail, visual };
  });
  const visualRows = rows.filter((row) => row.visual);
  const trainRows = rows.filter((row) => !row.visual);
  const visualCurrent =
    rows.find((row) => row.name === current)?.visual ?? (!data || current === DEFAULT_VISUAL_MODEL);

  const applyModel = async (name: string): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(name);
    setNote(null);
    try {
      const result = await yoloSetModel(name);
      setData(result);
      setNote(`已切换到 ${name}（worker 重启约 3~10 秒）`);
      onChanged();
    } catch (caught) {
      setNote(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  const removeModel = async (name: string): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(name);
    setNote(null);
    try {
      await modelRemove(name);
      setConfirming(null);
      setNote(`已删除 ${name}`);
      onChanged();
      await load();
    } catch (caught) {
      setNote(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={onClose}>
      <div
        data-testid="model-selector-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="选择模型"
        className="flex h-[min(88vh,760px)] w-[min(820px,96vw)] flex-col overflow-hidden rounded-md border border-line bg-panel text-body"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
          <Cpu className="size-3.5 shrink-0 text-brand" strokeWidth={1.75} />
          <span className="shrink-0 text-panelhead font-medium text-fg">选择模型</span>
          <span className="min-w-0 truncate text-badge text-faint" title={data?.dir ?? ''}>
            {data?.dir ?? '正在读取模型列表…'}
          </span>
          <button
            type="button"
            data-testid="model-selector-close"
            aria-label="关闭"
            onClick={onClose}
            className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading ? (
            <p className="flex items-center gap-2 text-badge text-dim">
              <Loader2 className="size-3.5 animate-spin" />
              正在读取模型列表…
            </p>
          ) : error ? (
            <div className="flex flex-col items-start gap-2 text-badge text-failed">
              <span>读取模型列表失败：{error}</span>
              <button
                type="button"
                onClick={() => void load()}
                className="h-7 rounded-sm border border-line px-2 text-dim hover:bg-raised hover:text-fg"
              >
                重试
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <section
                data-testid="model-selector-visual"
                className="flex flex-col gap-1 rounded-sm border border-line bg-raised/40 px-2 py-2 text-badge"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-fg">视觉提示（默认）</span>
                  {visualCurrent ? (
                    <span className="rounded-sm border border-confirmed/40 px-1 text-[10px] text-confirmed">
                      当前
                    </span>
                  ) : null}
                </div>
                <p className="text-dim">零训练、靠示例定义类别；适合目标经常变化/只有少量示例。</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(visualRows.length > 0 ? visualRows : [{ name: DEFAULT_VISUAL_MODEL }]).map((row) => (
                    <button
                      key={row.name}
                      type="button"
                      data-testid="model-select-visual"
                      disabled={busy === row.name || row.name === current}
                      onClick={() => void applyModel(row.name)}
                      className="flex h-6 items-center gap-1 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
                    >
                      <Sparkles className="size-3" strokeWidth={1.75} />
                      {busy === row.name ? '切换中…' : `使用 ${row.name}`}
                    </button>
                  ))}
                </div>
              </section>

              <ModelTrainList
                rows={trainRows}
                current={current}
                busy={busy}
                confirming={confirming}
                onSet={(name) => void applyModel(name)}
                onRemove={(name) => setConfirming(name)}
                onConfirmRemove={(name) => void removeModel(name)}
                onCancelConfirm={() => setConfirming(null)}
              />
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2">
          <span data-testid="model-selector-note" className="min-w-0 flex-1 truncate text-badge text-dim">
            {note ?? ''}
          </span>
          <button
            type="button"
            data-testid="model-new-train"
            onClick={() => setTrainOpen(true)}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-brand/50 px-3 text-brand hover:bg-brand/10"
          >
            <Sparkles className="size-3.5" strokeWidth={1.75} />
            训练新模型…
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-7 shrink-0 rounded-sm border border-line px-3 text-dim hover:bg-raised hover:text-fg"
          >
            关闭
          </button>
        </footer>
      </div>

      {trainOpen ? (
        <TrainDialog
          open
          onClose={() => {
            setTrainOpen(false);
            onChanged();
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
