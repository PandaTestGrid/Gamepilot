/**
 * 独立窗口：`?pane=screen|graph|events&device=dev-a` 只渲染那一栏（DESIGN.md §4.6）。
 * 典型用法：把画面丢到第二块屏，主窗口留状态图与脚本库。
 */
import { type ReactNode, useEffect } from 'react';

import { SegmentationPane } from '@/layout/target-follow/segmentation/SegmentationPane';
import { ScreenPane } from '@/features/device/screen/ScreenPane';
import { EventFeed } from '@/features/events/EventFeed';
import { GraphPane } from '@/layout/graph-pane/GraphPane';
import { WorkflowWindowPane } from '@/layout/graph-pane/WorkflowWindowPane';
import { AiStandalonePane } from '@/layout/ai/AiStandalonePane';
import { ToastHost } from '@/layout/shell/ToastHost';
import { useDeviceStore } from '@/stores/device.store';
import type { PaneKind } from '@/lib/window/windows';

export function StandalonePane({
  pane,
  deviceId,
  recLabel,
  workflowRoot,
}: {
  pane: PaneKind;
  deviceId: string | null;
  /** `pane=ai` 时打开哪个识别器（null = 新建） */
  recLabel?: string | null;
  /** `pane=workflow` 时要打开的工作流目录 */
  workflowRoot?: string | null;
}): ReactNode {
  const devices = useDeviceStore((state) => state.devices);
  const setActive = useDeviceStore((state) => state.setActive);
  const device = devices.find((item) => item.id === deviceId) ?? null;

  useEffect(() => {
    if (deviceId) {
      setActive(deviceId);
    }
  }, [deviceId, setActive]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 画面独立窗口不再重复标题栏：窗口标题已经是「GamePilot · 画面」，
          画面栏自己也有标题/设备标签；多出来一行只有解释性废话，去掉。
          （工作流/事件独立窗口保留一行「栏名 + 设备名」，窗口标题里没有设备。） */}
      {pane === 'graph' || pane === 'events' ? (
        <header className="flex h-7 shrink-0 items-center gap-2 border-b border-line bg-panel px-2">
          <span className="text-panelhead font-medium">{pane === 'graph' ? '工作流' : '事件流'}</span>
          <span className="text-badge text-faint">{device?.name ?? '未指定设备'}</span>
          <div className="flex-1" />
        </header>
      ) : null}
      <ToastHost />
      <div className="min-h-0 flex-1">
        {pane === 'segmentation' && deviceId ? (
          <SegmentationPane key={deviceId} deviceId={deviceId} active />
        ) : null}
        {pane === 'screen' && <ScreenPane />}
        {pane === 'graph' && <GraphPane />}
        {pane === 'workflow' && workflowRoot ? (
          <WorkflowWindowPane workflowRoot={workflowRoot} deviceId={deviceId} />
        ) : null}
        {pane === 'events' && <EventFeed />}
        {pane === 'ai' && deviceId ? <AiStandalonePane deviceId={deviceId} label={recLabel ?? null} /> : null}
      </div>
    </div>
  );
}
