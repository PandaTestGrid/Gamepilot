/**
 * 底部「内容浏览器」（UE 的 Content Browser 位置），挂在投屏下面：
 * 只放**素材**（识别器缩略图网格，variant=grid）。
 *
 * 工作区 / 项目树已经移到右栏（和 UE 的 World Outliner 一样在右侧），
 * 这里不再重复摆一份项目树，避免同一棵树在左右两边各占一半宽度。
 */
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
