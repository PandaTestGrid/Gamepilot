/**
 * 工作流备份（导出 / 导入）的统一 toast 出口。
 *
 * 单独一层的理由：这两个动作依赖引擎的 `workflow.export` / `workflow.import`，
 * 用户升级前端后如果引擎还是启动时拉起的旧进程，会直接收到「未知方法」。
 * 这时把「重启引擎」直接挂在错误提示上 —— 用户不用去别处找入口，点一下就能修好。
 */
import { isUnknownMethodError } from '@/lib/engine/engine-methods';
import { useEngineStore } from '@/stores/engine.store';
import { type ToastAction, useToastStore } from '@/stores/toast.store';

/** 成功提示停留时间：路径通常较长，留够读完再点「打开所在文件夹」的时间。 */
const SUCCESS_TTL_MS = 10_000;
/** 失败提示多留一会：可能还要点「重启引擎」。 */
const ERROR_TTL_MS = 12_000;

export function notifyTransferSuccess(message: string, actions?: readonly ToastAction[]): void {
  const store = useToastStore.getState();
  const id = store.push(message, actions, 'success');
  window.setTimeout(() => store.dismiss(id), SUCCESS_TTL_MS);
}

export function notifyTransferError(message: string): void {
  const store = useToastStore.getState();
  const actions = isUnknownMethodError(message)
    ? [
        {
          label: '重启引擎',
          onClick: () => {
            void useEngineStore.getState().restart();
          },
        },
      ]
    : undefined;
  const id = store.push(message, actions);
  window.setTimeout(() => store.dismiss(id), ERROR_TTL_MS);
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
