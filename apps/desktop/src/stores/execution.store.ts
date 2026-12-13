/**
 * 「当前文档的工具条」注册表：**运行/停止 + 文档级动作都统一放在主编辑区顶部工具条**。
 *
 * 为什么要有它：运行和"自动排列"这类动作需要各面板自己的编辑器状态
 * （策略要先保存策略树、Jev 要先 flush jev.json；自动排列是编辑器动作），
 * 所以适配器由面板注册，工具条只负责画同一套按钮 ——
 * 不再是「流程在顶部工具条、策略树里再来一行『自动排列 / 运行策略』、Jev 头部再来『运行 / 停止』」。
 */
import { create } from 'zustand';

export type WorkflowExecutionKind = 'policy' | 'jev';

export interface WorkflowExecution {
  /** 显示名（策略 / Jev），用于按钮提示 */
  readonly label: string;
  readonly running: boolean;
  readonly pending: boolean;
  /** 当前设备名（提示里显示"运行（MuMu）"） */
  readonly deviceName: string | null;
  /** 不能开始的原因（null = 可以开始）；运行中不显示 */
  readonly startBlockedReason: string | null;
  /** 不能停止的原因（null = 可以停止）；没运行时不显示 */
  readonly stopBlockedReason: string | null;
  readonly start: () => void;
  readonly stop: () => void;
}

/** 文档级动作按钮（和流程工具条同一套图标按钮样式）。 */
export interface WorkflowToolbarAction {
  /** 稳定的 key（顺序按数组） */
  readonly id: string;
  readonly title: string;
  /** 图标种类（组件侧映射，避免把 JSX 放进 store） */
  readonly icon: 'auto-layout';
  /** 不能用的原因（null = 可用），进 tooltip */
  readonly disabledReason: string | null;
  readonly run: () => void;
}

interface ExecutionState {
  readonly executions: Partial<Record<WorkflowExecutionKind, WorkflowExecution>>;
  readonly toolbarActions: Partial<Record<WorkflowExecutionKind, readonly WorkflowToolbarAction[]>>;
  readonly setExecution: (kind: WorkflowExecutionKind, execution: WorkflowExecution | null) => void;
  readonly setToolbarActions: (
    kind: WorkflowExecutionKind,
    actions: readonly WorkflowToolbarAction[] | null,
  ) => void;
}

export const useExecutionStore = create<ExecutionState>()((set) => ({
  executions: {},
  toolbarActions: {},
  setExecution: (kind, execution) =>
    set((state) => {
      const current = state.executions[kind];
      if (!execution) {
        if (!current) {
          return state;
        }
        const next = { ...state.executions };
        delete next[kind];
        return { executions: next };
      }
      if (current === execution) {
        return state;
      }
      return { executions: { ...state.executions, [kind]: execution } };
    }),
  setToolbarActions: (kind, actions) =>
    set((state) => {
      const current = state.toolbarActions[kind];
      if (!actions) {
        if (!current) {
          return state;
        }
        const next = { ...state.toolbarActions };
        delete next[kind];
        return { toolbarActions: next };
      }
      if (current === actions) {
        return state;
      }
      return { toolbarActions: { ...state.toolbarActions, [kind]: actions } };
    }),
}));
