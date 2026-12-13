/**
 * 脚本库目录查询的运行时访问点（**叶子模块**）。
 *
 * `session.switchWorkflow` 切目录前要确认它还在脚本库里；但 `library.store` 会
 * `import session.store`（syncCurrentWorkflow 等），session 再 import 它就成了模块环。
 * 所以 `library.store` 在模块加载时把自己注册进来，session 只读这个叶子。
 */
export interface WorkflowCatalog {
  /** 目录是否还在**当前工作区**列表里；不在时会先刷新一次脚本库再判断。 */
  readonly hasWorkflow: (root: string) => Promise<boolean>;
  /**
   * 标签指向的是**别的工作区**里的工作流（工作区列表只装当前工作区，`hasWorkflow` 会漏）：
   * 先把它的父目录设为当前工作区，再让调用方切过去。
   *
   * 返回 false = 父目录不是已登记的工作区（工作流多半真被删了），调用方应关标签并报错。
   */
  readonly switchToWorkflowWorkspace: (root: string) => Promise<boolean>;
}

let catalog: WorkflowCatalog | null = null;

export function registerWorkflowCatalog(value: WorkflowCatalog): void {
  catalog = value;
}

/** 脚本库还没加载时返回 null（调用方跳过校验，等同"先按存在处理"）。 */
export function workflowCatalogOrNull(): WorkflowCatalog | null {
  return catalog;
}
