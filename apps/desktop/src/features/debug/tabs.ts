/**
 * 底部停靠抽屉的 Tab 元数据：**一处定义，抽屉与底栏共用**。
 * 加一个 Tab = 这里加一行 + `layout/BottomDock.tsx` 的 DockContent 里加一个分支。
 *
 * `kind` 用来区分用途：`debug` 是调试信息（Window 菜单的「日志」分组会列出），
 * `tool` 是编辑工具（只在抽屉 Tab 行里出现，不混进日志菜单）。
 */
import type { DockTab } from '@/types';

export interface DockTabSpec {
  readonly id: DockTab;
  readonly label: string;
  /** 悬停说明：一句话讲清这个 Tab 用来回答什么问题 */
  readonly hint: string;
  readonly kind: 'debug' | 'tool';
}

export const DOCK_TABS: readonly DockTabSpec[] = [
  {
    id: 'events',
    label: '事件流',
    hint: '状态机每一步：进节点 / 命中边 / 执行动作 / 失败与中断',
    kind: 'debug',
  },
  { id: 'logs', label: '日志', hint: '引擎与界面的原始日志（排查"引擎说了什么"）', kind: 'debug' },
  { id: 'console', label: '控制台', hint: '手发一条 RPC 看返回值（排查是哪一层坏了）', kind: 'debug' },
  {
    id: 'timeline',
    label: '运行记录',
    hint: '最近一次运行：每一步的截图、实际参数、识别分数与耗时',
    kind: 'debug',
  },
];

/** 只给「窗口 → 日志」分组用：策略树是编辑工具，不是日志。 */
export const DEBUG_DOCK_TABS = DOCK_TABS.filter((tab) => tab.kind === 'debug');
