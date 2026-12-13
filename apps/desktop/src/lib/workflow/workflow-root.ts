/**
 * 工作流目录的比较/集合工具：`workflowRootKey` 族。
 *
 * 这一族**不依赖任何 store**（纯函数），所以 ui / session / graph / 组件都能直接用。
 * 以前它住在 `stores/ui.store.ts` 里，导致 `session.store → ui.store → session.store`
 * 的模块环；抽到 lib 后依赖方向变回单向：store → lib。
 */

/** 工作流目录比较用（Windows 斜杠 / 大小写 / 尾部分隔符）。 */
export function workflowRootKey(value: string): string {
  return value
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

export function workflowRootInList(roots: readonly string[] | undefined, root: string): boolean {
  const key = workflowRootKey(root);
  if (!key) {
    return false;
  }
  return (roots ?? []).some((item) => workflowRootKey(item) === key);
}

export function withWorkflowRoot(
  roots: readonly string[] | undefined,
  root: string,
  present: boolean,
): string[] {
  if (present) {
    if (!workflowRootKey(root) || workflowRootInList(roots, root)) {
      return [...(roots ?? [])];
    }
    return [...(roots ?? []), root];
  }
  return (roots ?? []).filter((item) => workflowRootKey(item) !== workflowRootKey(root));
}
