/**
 * 切工作流/切工作区前的「等自动保存落地」钩子。
 *
 * 策略树 / Jev 都是边改边存（300ms 防抖）；切走得太快时，最后一次改动可能还在队列里。
 * 编辑器把 flush 注册到这里，`session.switchWorkflow` / `library.applyWorkspace` 在真正
 * 切目录前统一 flush 一遍，避免「切换后没保存」。
 *
 * 纯工具、不依赖任何 store（session / library / feature 都能调，避免模块环）。
 */
type Flusher = () => unknown;

const flushers = new Set<Flusher>();

/** 编辑器挂载时注册；返回注销函数。 */
export function registerWorkflowSaveFlush(flusher: Flusher): () => void {
  flushers.add(flusher);
  return () => {
    flushers.delete(flusher);
  };
}

/** 切目录前调用：并行等待所有编辑器把草稿落盘；失败不阻塞切换（各自界面会显示错误）。 */
export async function flushWorkflowSaves(): Promise<void> {
  await Promise.all(
    [...flushers].map(async (flusher) => {
      try {
        await flusher();
      } catch {
        /* 单个编辑器失败不阻塞切换；它自己的错误条里会有原因 */
      }
    }),
  );
}
