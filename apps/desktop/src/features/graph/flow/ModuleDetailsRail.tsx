/**
 * 工作流画布右侧的模块详情栏：选中模块时在画布右侧展开 `FlowStepEditor`，
 * 不选模块时收起（画布占满），拖左侧分隔线改宽度。
 *
 * 之前详情和模块列表挤在左侧同一栏（顶部「模块 / 详情」两个 Tab）；拆开后
 * 左侧只留 Palette，右侧是详情，和 IDE / UE Details 的阅读顺序一致。
 */
import { type ReactNode } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';

import { FlowStepEditor } from '@/features/graph/flow/FlowStepEditor';
import { flowStepTitle } from '@/lib/flow/flow-step-meta';
import { GRAPH_DETAILS_LAYOUT } from '@/layout/shell/layout-specs';
import { useLayoutGroup } from '@/layout/shell/useLayoutGroup';
import { cn } from '@/lib/utils';
import { useDeviceStore } from '@/stores/device.store';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';

const DETAILS_DEFAULT_PX = 300;
const DETAILS_MIN_PX = 240;
const DETAILS_MAX_PX = 560;

export function ModuleDetailsRail({ children }: { readonly children: ReactNode }): ReactNode {
  const layout = useLayoutGroup(GRAPH_DETAILS_LAYOUT);
  const activeId = useDeviceStore((state) => state.activeId);
  const graph = useGraphStore((state) => graphForDevice(state, activeId));
  const selectedNodeId = useGraphStore((state) => state.selectedNodeId);
  const step = (graph?.flow?.steps ?? []).find((item) => item.id === selectedNodeId) ?? null;
  const open = Boolean(step);
  return (
    <Group
      id={GRAPH_DETAILS_LAYOUT.id}
      orientation="horizontal"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
      groupRef={layout.groupRef}
      className="h-full min-h-0"
    >
      <Panel
        id="canvas"
        minSize="180px"
        groupResizeBehavior="preserve-relative-size"
        style={{ overflow: 'hidden' }}
      >
        {children}
      </Panel>
      {open ? <><Separator
        className={cn('w-px shrink-0 bg-line transition-colors hover:bg-brand')}
        title="拖动改详情宽度"
      />
      <Panel
        id="details"
        defaultSize={`${DETAILS_DEFAULT_PX}px`}
        minSize={`${DETAILS_MIN_PX}px`}
        maxSize={`${DETAILS_MAX_PX}px`}
        groupResizeBehavior="preserve-pixel-size"
        style={{ overflow: 'hidden' }}
      >
        {step ? (
          <div
            data-testid="module-details"
            className="flex h-full min-h-0 flex-col border-l border-line bg-panel"
          >
            <div className="flex h-[26px] shrink-0 items-center gap-2 border-b border-line px-2">
              <span className="shrink-0 text-badge text-dim">详情</span>
              <span className="min-w-0 flex-1 truncate text-right text-[10px] text-faint" title={flowStepTitle(step)}>
                {flowStepTitle(step)}
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <FlowStepEditor key={step.id} step={step} graph={graph} />
            </div>
          </div>
        ) : null}
      </Panel></> : null}
    </Group>
  );
}
