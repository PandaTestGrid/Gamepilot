/**
 * 右下角 toast：错误不常驻在顶部条上，而是弹一条在右下角，可关闭、可一键重启引擎。
 * 错误来源与原来的 `ErrorBanner` 一致：引擎旧进程 / 引擎起不来 / 业务错误（连接、录制、运行）。
 * 同一处也显示成功反馈（如工作流导出路径），靠 tone 切换图标与描边色。
 */
import { CircleCheck, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';

import { isUnknownMethodError, staleEngineHint } from '@/lib/engine/engine-methods';
import { cn } from '@/lib/utils';
import { useDeviceStore } from '@/stores/device.store';
import { useEngineStore } from '@/stores/engine.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';

export function ToastHost(): ReactNode {
  const sessionError = useSessionStore((state) => state.error);
  const clearError = useSessionStore((state) => state.clearError);
  const scanError = useDeviceStore((state) => state.scanError);
  const engineStatus = useEngineStore((state) => state.status);
  const engineInfo = useEngineStore((state) => state.info);
  const missingMethods = useEngineStore((state) => state.missingMethods);
  const restartEngine = useEngineStore((state) => state.restart);
  const toasts = useToastStore((state) => state.toasts);
  const push = useToastStore((state) => state.push);
  const dismiss = useToastStore((state) => state.dismiss);

  const staleEngine = missingMethods.length > 0 || isUnknownMethodError(sessionError);
  const engineTrouble =
    staleEngine || engineStatus === 'error' || Boolean(sessionError?.includes('引擎响应超时'));
  const message = staleEngine
    ? missingMethods.length > 0
      ? staleEngineHint(missingMethods)
      : `${sessionError ?? ''}（引擎不认识这个方法：它多半是应用启动时拉起的旧进程）`
    : (sessionError ?? scanError ?? (engineStatus === 'error' ? engineInfo : null));

  /** 同一条错误被关掉后不要立刻又弹出来（store 里错误还在） */
  const dismissedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!message || message === dismissedRef.current) {
      return;
    }
    dismissedRef.current = message;
    const id = push(
      message,
      engineTrouble
        ? [
            {
              label: '重启引擎',
              onClick: () => {
                clearError();
                void restartEngine();
              },
            },
          ]
        : undefined,
    );
    const timer = window.setTimeout(() => dismiss(id), 12_000);
    return () => {
      window.clearTimeout(timer);
      // Only retire the toast owned by this error source, never manual notices.
      dismiss(id);
    };
  }, [message, engineTrouble, push, dismiss, clearError, restartEngine]);

  if (toasts.length === 0) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed right-3 bottom-3 z-50 flex w-[360px] max-w-[calc(100vw-1.5rem)] flex-col gap-2">
      {toasts.map((toast) => {
        const success = toast.tone === 'success';
        return (
          <div
            key={toast.id}
            data-testid={success ? 'toast-success' : 'toast-error'}
            role={success ? 'status' : 'alert'}
            className={cn(
              // 入场动画让新提示「出现」而不是「闪出」；reduced-motion 下由 index.css 关掉
              'animate-toast-in pointer-events-auto flex items-start gap-2 rounded-sm border bg-panel px-2.5 py-2 text-badge shadow-lg',
              success ? 'border-confirmed/40' : 'border-failed/40',
            )}
          >
            {success ? (
              <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-confirmed" />
            ) : (
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-failed" />
            )}
            <div className="min-w-0 flex-1">
              {/* 导出路径可能很长：悬停看完整值，行内按宽度断行 */}
              <p className="break-words text-fg" title={toast.message}>
                {toast.message}
              </p>
              {toast.actions?.length ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {toast.actions.map((action) => (
                    <button
                      key={action.label}
                      type="button"
                      onClick={() => {
                        action.onClick();
                        dismiss(toast.id);
                      }}
                      className="rounded-sm border border-line px-1.5 py-0.5 text-dim hover:border-brand/50 hover:text-fg"
                    >
                      {action.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => dismiss(toast.id)}
              className="flex size-5 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
