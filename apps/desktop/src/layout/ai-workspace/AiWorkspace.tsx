/**
 * AI 工作台：合并数据筛选、图片展示与训练设置；评估/模型独立。
 *
 * 只做布局与会话编排；各 Tab 复用既有组件与 hook。入口在 device 侧用 React.lazy 挂载。
 */
import { Boxes, ChartNoAxesCombined, Database, Layers, Minus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { useTrainSession } from '@/components/training/use-train-session';
import type { AnnotationSnapshot, TrainImageSource } from '@/lib/rpc/training';
import { cn } from '@/lib/utils';
import { useDeviceStore } from '@/stores/device.store';

import { useTrainLog } from './use-train-log';
import { useWorkspaceData } from './use-workspace-data';
import { DatasetTab } from './tabs/DatasetTab';
import { EvalTab } from './tabs/EvalTab';
import { ModelsTab } from './tabs/ModelsTab';
import { TrainingTab } from './tabs/TrainingTab';

export type WorkspaceTab = 'dataset' | 'training' | 'eval' | 'models';

const TABS: ReadonlyArray<{ id: WorkspaceTab; label: string; icon: ReactNode }> = [
  { id: 'dataset', label: '数据集与训练', icon: <Database className="size-3.5" strokeWidth={1.75} /> },
  { id: 'eval', label: '评估', icon: <ChartNoAxesCombined className="size-3.5" strokeWidth={1.75} /> },
  { id: 'models', label: '模型', icon: <Boxes className="size-3.5" strokeWidth={1.75} /> },
];

export function AiWorkspace({
  open,
  initialTab = 'dataset',
  annotationSnapshot,
  imageSources,
  onClose,
  onChanged,
}: {
  readonly open: boolean;
  readonly initialTab?: WorkspaceTab;
  readonly annotationSnapshot?: AnnotationSnapshot;
  /** 与 `annotationSnapshot.images` 等长的来源（分类器按来源分组切分验证集） */
  readonly imageSources?: readonly TrainImageSource[];
  readonly onClose: () => void;
  readonly onChanged?: () => void;
}): ReactNode {
  const [tab, setTab] = useState<WorkspaceTab>(initialTab === 'training' ? 'dataset' : initialTab);
  const [minimized, setMinimized] = useState(false);
  // 模型验证要用设备会话跑预览：拿当前连接的那台
  const deviceId = useDeviceStore((state) => state.activeId ?? '');
  const data = useWorkspaceData(open, annotationSnapshot, imageSources);
  const session = useTrainSession({
    canStart: () => data.canTrain,
    buildOptions: data.buildOptions,
  });
  const logs = useTrainLog(session.jobId);
  // 训练完成时产物已登记：刷新模型列表（模型 Tab / 当前模型 chip）
  const trainDone = session.phase === 'done';
  const { refreshModels } = data;
  useEffect(() => {
    if (trainDone) void refreshModels();
  }, [trainDone, refreshModels]);
  const trainingDialog = initialTab === 'training' || !!annotationSnapshot;
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || !trainingDialog || minimized) return;
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    dialog?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open, trainingDialog, minimized]);

  if (!open) {
    return null;
  }

  const modelsChanged = (): void => {
    void data.refreshModels();
    onChanged?.();
  };
  const currentModelChip =
    data.currentDetail?.modelType === 'fixed'
      ? `${data.currentDetail.role === 'locator' ? '定位器' : '训练模型'} ${data.currentModel}${
          data.currentDetail?.metrics?.mAP50 !== undefined
            ? ` · mAP50 ${data.currentDetail.metrics.mAP50.toFixed(3)}`
            : ''
        }`
      : data.currentDetail?.modelType === 'prompt'
        ? `视觉提示 ${data.currentModel}`
        : data.currentModel
          ? `未登记 ${data.currentModel}`
          : '未选择模型';

  return (
    <>
      {minimized ? (
        <button type="button" aria-label="恢复训练窗口" onClick={() => setMinimized(false)}
          className="fixed bottom-8 right-4 z-[60] flex items-center gap-2 rounded-sm border border-line bg-panel px-3 py-2 text-badge text-fg hover:bg-raised">
          <Layers className="size-3.5 text-brand" />
          {session.busy ? `训练中 ${Math.round(session.snapshot?.progress ?? 0)}%` : '训练窗口'}
        </button>
      ) : null}
    <div
      style={minimized ? { display: 'none' } : undefined}
      className={
        trainingDialog ? 'fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4' : undefined
      }
    >
      <div
        ref={dialogRef}
        role={trainingDialog ? 'dialog' : undefined}
        aria-modal={trainingDialog ? true : undefined}
        aria-label={trainingDialog ? '训练模型' : undefined}
        tabIndex={trainingDialog ? -1 : undefined}
        onKeyDown={(event) => {
          if (
            !trainingDialog ||
            (event.target instanceof Element && event.target.closest('[data-testid="sample-preview"]'))
          )
            return;
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
          if (event.key === 'Tab') {
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
              ),
            );
            const first = controls[0];
            const last = controls.at(-1);
            if (
              event.shiftKey &&
              (document.activeElement === first || document.activeElement === event.currentTarget)
            ) {
              event.preventDefault();
              last?.focus();
            } else if (
              !event.shiftKey &&
              (document.activeElement === last || document.activeElement === event.currentTarget)
            ) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
        className={
          trainingDialog
            ? 'flex h-[min(780px,86vh)] w-[min(1180px,92vw)] min-w-0 flex-col overflow-hidden rounded-md border border-line bg-canvas text-body outline-none'
            : 'fixed inset-0 z-[60] flex flex-col bg-canvas text-body'
        }
        data-testid="ai-workspace"
      >
        <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
          <Layers className="size-4 shrink-0 text-brand" strokeWidth={1.75} />
          <span className="shrink-0 font-medium text-fg">{trainingDialog ? '训练模型' : 'AI 工作台'}</span>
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
          <button type="button" aria-label="最小化训练窗口" onClick={() => setMinimized(true)}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg">
            <Minus className="size-3.5" />
          </button>
          <button
            type="button"
            data-testid="ai-workspace-close"
            aria-label={trainingDialog ? '关闭训练' : '关闭 AI 工作台'}
            onClick={onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          {!trainingDialog ? (
            <nav
              data-testid="ws-nav"
              className="flex w-[168px] shrink-0 flex-col gap-0.5 border-r border-line bg-panel p-2"
            >
              {TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`ws-nav-${item.id}`}
                  aria-current={tab === item.id ? 'page' : undefined}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'flex h-8 items-center gap-2 rounded-sm px-2 text-badge',
                    tab === item.id ? 'bg-brand/10 text-brand' : 'text-dim hover:bg-raised hover:text-fg',
                  )}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </nav>
          ) : null}

          <main className="min-h-0 min-w-0 flex-1 overflow-hidden bg-canvas">
            {tab === 'dataset' ? (
              <DatasetTab data={data} busy={session.busy || session.starting}>
                <TrainingTab data={data} session={session} logs={logs} onModelsChanged={modelsChanged} />
              </DatasetTab>
            ) : tab === 'eval' ? (
              <EvalTab
                detectRows={data.detectRows}
                currentModel={data.currentModel}
                preview={data.preview}
                deviceId={deviceId}
                imgsz={data.imgsz}
                onSwitched={onChanged}
              />
            ) : (
              <ModelsTab
                modelRows={data.modelRows}
                classifierRows={data.classifierRows}
                currentModel={data.currentModel}
                visualModelName={data.visualModelName}
                onChanged={modelsChanged}
                onTrain={() => setTab('dataset')}
              />
            )}
          </main>
        </div>
      </div>
    </div>
    </>
  );
}
