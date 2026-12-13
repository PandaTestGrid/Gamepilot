/**
 * 目标跟随工作区：一份项目文档，三块停靠面板——运行配置、分割预览、深度预览。
 * 设备画面由主界面左侧提供；深度预览用独立的宿主，供配置面板里的深度预览 portal 进来。
 */
import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { confirmAction } from '@/components/ConfirmAction';
import { NavigationDockLayout } from '@/layout/nav-common/docking/NavigationDockLayout';
import { usePerception } from '@/layout/perception/use-perception';
import { useNavigationStore } from '@/stores/navigation.store';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { TargetFollowPane } from './TargetFollowPane';
import { SegmentationPane } from './segmentation/SegmentationPane';

const DOCK_STORAGE_KEY = 'gamepilot.target-follow.dock.v1';

export interface TargetFollowWorkspaceProps {
  readonly projectId: string;
  readonly active?: boolean;
}

export function TargetFollowWorkspace({ projectId, active = true }: TargetFollowWorkspaceProps): ReactNode {
  const deviceId = useDeviceStore(store => store.activeId);
  const connected = useSessionStore(store => (deviceId ? Boolean(store.ready[deviceId]) : false));
  const perception = usePerception({ mapId: null, deviceId: deviceId || null, connected, scope: 'device' });
  const [depthHost, setDepthHost] = useState<HTMLDivElement | null>(null);
  const [following, setFollowing] = useState(false);

  const pickPerceptionRoi = async (): Promise<void> => {
    perception.cancelLive();
    const sourceDevice = deviceId;
    const roi = await useNavigationStore.getState().requestRoiPick();
    if (roi && sourceDevice === useDeviceStore.getState().activeId) await perception.setRoiAndCapture(roi);
  };

  // Closing the document must not discard a running follow, an annotation in progress or unsaved settings.
  useLayoutEffect(() => useTargetFollowProjectStore.getState().registerDocument(projectId, {
    close: async () => {
      if (following || perception.editingFrame || perception.saving || perception.capturing || perception.observing) return false;
      if (perception.dirty && !(await confirmAction({ message: '当前目标配置尚未保存，关闭将丢弃修改。' }))) return false;
      perception.cancelLive(); perception.cancelAnnotation();
      return true;
    },
  }));
  // An unfinished ROI pick must not outlive the document that started it.
  useEffect(() => () => useNavigationStore.getState().cancelRoiPick(), []);
  const onActiveChange = useCallback((value: boolean) => setFollowing(value), []);

  const panels = [
    {
      id: 'properties', title: '运行配置',
      content: <div data-testid="target-follow-config-column" className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas">
        {deviceId
          ? <TargetFollowPane key={deviceId} deviceId={deviceId} active={active} onActiveChange={onActiveChange} perception={perception} onPickPerceptionRoi={() => void pickPerceptionRoi()} depthHost={depthHost} />
          : <p role="status" className="p-3 text-dim">未连接设备</p>}
      </div>,
    },
    {
      id: 'segmentation', title: '分割预览',
      content: <div data-testid="target-follow-segmentation-panel" className="h-full min-h-0 min-w-0">{deviceId ? <SegmentationPane key={deviceId} deviceId={deviceId} active={active && connected} /> : null}</div>,
    },
    { id: 'depth', title: '深度预览', content: <div ref={setDepthHost} data-testid="target-follow-depth-panel" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas" /> },
  ];
  return <section aria-label="目标跟随工作区" data-testid="target-follow-workspace" className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel text-body text-fg">
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden" onKeyDown={event => { if ((event.target as HTMLElement).closest('[role="tab"], [role="separator"], [role="menu"]')) event.stopPropagation(); }} onKeyUp={event => { if ((event.target as HTMLElement).closest('[role="tab"], [role="separator"], [role="menu"]')) event.stopPropagation(); }}>
        <NavigationDockLayout panels={panels} storageKey={DOCK_STORAGE_KEY} />
      </div>
    </div>
  </section>;
}
