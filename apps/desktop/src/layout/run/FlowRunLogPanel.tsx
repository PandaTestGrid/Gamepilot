/**
 * 工作流内嵌的「运行日志」面板：贴在流程图正下方（不是全局底部抽屉）。
 *
 * - 开始运行时自动展开；运行结束自动收起；
 * - 运行中也可以手动收起/再展开；
 * - 全局底部调试抽屉仍然保留，只是运行不再自动弹它。
 */
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { FlowStepConsole } from '@/features/graph/flow/FlowStepConsole';
import { useDeviceStore } from '@/stores/device.store';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { cn } from '@/lib/utils';

export function FlowRunLogPanel({ docked = false }: { readonly docked?: boolean } = {}): ReactNode {
  const activeId = useDeviceStore((state) => state.activeId);
  const running = useSessionStore((state) => Boolean(activeId && state.running[activeId]));
  const graph = useGraphStore((state) => graphForDevice(state, activeId));
  const selectedNodeId = useGraphStore((state) => state.selectedNodeId);
  const [closed, setClosed] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [lastRunning, setLastRunning] = useState(running);

  // 运行状态变化时重置"这次运行里手动关掉/打开"的标记（渲染期派生，不用 effect）
  if (lastRunning !== running) {
    setLastRunning(running);
    setClosed(false);
    setManualOpen(false);
  }

  const open = (running && !closed) || manualOpen;

  if (docked) {
    return (
      <div data-testid="flow-run-log" className="h-full min-h-0 min-w-0 overflow-hidden bg-panel">
        <FlowStepConsole steps={graph?.flow?.steps ?? []} selectedStepId={selectedNodeId} />
      </div>
    );
  }

  return (
    <div className="shrink-0 border-t border-line bg-panel">
      {/* 和内容浏览器的标题行同高（h-6 = 24px 的紧凑条）：两块收在底边时上下沿才对得齐 */}
      <div className="flex h-6 items-center gap-1.5 px-2">
        <button
          type="button"
          data-testid="flow-run-log-toggle"
          aria-expanded={open}
          onClick={() => {
            if (open) {
              if (running) {
                setClosed(true);
              }
              setManualOpen(false);
            } else {
              setManualOpen(true);
            }
          }}
          className="flex items-center gap-1 text-badge text-dim hover:text-fg"
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronUp className="size-3" />}
          运行日志
        </button>
        <span className={cn('text-badge text-faint', !running && 'hidden')}>运行中</span>
        <span className="flex-1" />
        {open && (
          <button
            type="button"
            data-testid="flow-run-log-close"
            title="收起运行日志"
            onClick={() => {
              if (running) {
                setClosed(true);
              }
              setManualOpen(false);
            }}
            className="flex size-5 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <X className="size-3" />
          </button>
        )}
      </div>
      {open && (
        <div data-testid="flow-run-log" className="h-44 min-h-0 border-t border-line">
          <FlowStepConsole steps={graph?.flow?.steps ?? []} selectedStepId={selectedNodeId} />
        </div>
      )}
    </div>
  );
}
