/**
 * 面板级错误统一走右下角 toast（和引擎/会话错误同一个出口），不占布局。
 *
 * 用法：面板把当前错误传进来，错误变化/重复出现时弹一条；同一条消息由 store 去重，
 * 12 秒后自动消失，用户也能手动关闭。错误被清空（null）不会弹。
 */
import { useEffect } from 'react';

import { useToastStore } from '@/stores/toast.store';

const TOAST_TTL_MS = 12_000;

export function useErrorToast(message: string | null | undefined): void {
  useEffect(() => {
    if (!message) {
      return;
    }
    const id = useToastStore.getState().push(message);
    const timer = window.setTimeout(() => useToastStore.getState().dismiss(id), TOAST_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [message]);
}
