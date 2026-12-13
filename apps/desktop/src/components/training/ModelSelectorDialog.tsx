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
import {
  modelRemove,
  yoloInspectModel,
  yoloModels,
  yoloSetModel,
  type YoloModelDetail,
  type YoloModelType,
  type YoloModelsPayload,
} from '@/lib/rpc';

import { ModelTrainList, type ModelRow } from './ModelTrainList';
import { TrainDialog } from './TrainDialog';

/** 类型只读模型登记表：未登记（registered:false 或没有类型）不猜 prompt/fixed。 */
function modeOf(detail: YoloModelDetail | null | undefined): YoloModelType {
  if (detail?.registered === false) {
    return '';
  }
  const type = detail?.modelType;
  return type === 'prompt' || type === 'fixed' ? type : '';
}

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
    return { name, detail, mode: modeOf(detail) };
  });
  const promptRows = rows.filter((row) => row.mode === 'prompt');
  const fixedRows = rows.filter((row) => row.mode === 'fixed');
  const unregisteredRows = rows.filter((row) => row.mode === '');
  const promptCurrent = rows.find((row) => row.name === current)?.mode === 'prompt';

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

  /** 检查并登记：只加载权重检查类型/类别并写回登记，不切换当前模型。 */
  const registerModel = async (name: string): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(name);
    setNote(null);
    try {
      const result = await yoloInspectModel(name);
      setData((current) => (current ? { ...current, details: result.details } : current));
      const registered = modeOf(result.details?.[name]) || result.modelType;
      setNote(
        registered === 'prompt'
          ? `已登记 ${name}：提示模型`
          : registered === 'fixed'
            ? `已登记 ${name}：固定类别模型`
            : `已登记 ${name}`,
      );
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
              {promptRows.length > 0 ? (
                <section
                  data-testid="model-selector-visual"
                  className="flex flex-col gap-1 rounded-sm border border-line bg-raised/40 px-2 py-2 text-badge"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-fg">视觉提示（默认）</span>
                    {promptCurrent ? (
                      <span className="rounded-sm border border-confirmed/40 px-1 text-[10px] text-confirmed">
                        当前
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {promptRows.map((row) => (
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
              ) : null}

              <ModelTrainList
                rows={fixedRows}
                current={current}
                busy={busy}
                confirming={confirming}
                onSet={(name) => void applyModel(name)}
                onRemove={(name) => setConfirming(name)}
                onConfirmRemove={(name) => void removeModel(name)}
                onCancelConfirm={() => setConfirming(null)}
              />

              {unregisteredRows.length > 0 ? (
                <section data-testid="model-selector-unregistered" className="flex flex-col gap-1.5">
                  <span className="text-body text-fg">未登记</span>
                  <ul className="flex flex-col divide-y divide-line/60 rounded-sm border border-line">
                    {unregisteredRows.map((row, index) => (
                      <li
                        key={row.name}
                        data-testid={`model-unregistered-${index}`}
                        className="flex items-center gap-2 px-2 py-1.5 text-badge"
                      >
                        <span className="min-w-0 flex-1 truncate text-fg" title={row.name}>
                          {row.name}
                        </span>
                        <span className="shrink-0 rounded-sm border border-pending/40 px-1 text-[10px] text-pending">
                          未登记
                        </span>
                        <button
                          type="button"
                          data-testid={`model-register-${index}`}
                          disabled={busy === row.name}
                          onClick={() => void registerModel(row.name)}
                          className="h-6 shrink-0 rounded-sm border border-line px-2 text-[10px] text-dim hover:bg-raised hover:text-fg disabled:opacity-40"
                        >
                          {busy === row.name ? '检查中…' : '检查并登记'}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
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
