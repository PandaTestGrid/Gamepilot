/** 右栏「素材」页签：识别器缩略图网格（variant=grid），挂在右侧工作区图标栏里。 */
import { type ReactNode, useMemo } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';

import { ConnectedMaterialArea } from '@/features/device/screen/material-area';
import { useDeviceStore } from '@/stores/device.store';

export function ContentBrowserPane(): ReactNode {
  const activeId = useDeviceStore((state) => state.activeId);
  // 素材区在内容浏览器里没有自己的 Panel（不会被单独收起），给个空句柄即可
  const noPanelRef = useMemo<React.RefObject<PanelImperativeHandle | null>>(() => ({ current: null }), []);

  return (
    <ConnectedMaterialArea deviceId={activeId} panelRef={noPanelRef} embedded alwaysOpen variant="grid" />
  );
}
