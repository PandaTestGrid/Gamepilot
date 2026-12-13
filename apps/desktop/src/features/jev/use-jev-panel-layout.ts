/**
 * Jev 面板三块布局（左模块 / 中画布 / 右详情 + 底部日志）的宽度与折叠状态。
 *
 * 从 `JevPanel` 拆出：只负责 refs / 展开收起副作用，不关心积木内容。
 */
import { useEffect, useRef, useState } from 'react';
import { usePanelRef } from 'react-resizable-panels';

import { JEV_LAYOUT, JEV_ROW_LAYOUT } from '@/layout/shell/layout-specs';
import { useLayoutGroup } from '@/layout/shell/useLayoutGroup';

export const JEV_PANEL_SIZES = {
  paletteDefault: 176,
  paletteMin: 148,
  paletteMax: 300,
  paletteCollapsed: 36,
  inspectorDefault: 300,
  inspectorMin: 240,
  inspectorMax: 460,
  logDefault: 180,
  logCollapsed: 26,
} as const;

export interface JevPanelLayout {
  readonly topLayout: ReturnType<typeof useLayoutGroup>;
  readonly rowLayout: ReturnType<typeof useLayoutGroup>;
  readonly paletteRef: ReturnType<typeof usePanelRef>;
  readonly inspectorRef: ReturnType<typeof usePanelRef>;
  readonly logRef: ReturnType<typeof usePanelRef>;
  readonly paletteOpen: boolean;
  readonly setPaletteOpen: (open: boolean) => void;
  readonly logOpen: boolean;
  readonly setLogOpen: (open: boolean) => void;
}

export function useJevPanelLayout(selectedId: string | null, running: boolean): JevPanelLayout {
  const topLayout = useLayoutGroup(JEV_LAYOUT);
  const rowLayout = useLayoutGroup(JEV_ROW_LAYOUT);
  const paletteRef = usePanelRef();
  const inspectorRef = usePanelRef();
  const logRef = usePanelRef();
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [logOpen, setLogOpen] = useState(true);

  useEffect(() => {
    const panel = paletteRef.current;
    if (!panel) {
      return;
    }
    if (paletteOpen) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [paletteOpen, paletteRef]);

  // 详情跟着选中走：选中/切换积木展开，取消选中收起（面板宽度会记住）。
  useEffect(() => {
    const panel = inspectorRef.current;
    if (!panel) {
      return;
    }
    if (selectedId) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [selectedId, inspectorRef]);

  useEffect(() => {
    const panel = logRef.current;
    if (!panel) {
      return;
    }
    if (logOpen) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [logOpen, logRef]);

  // 开始运行自动展开日志（之后再收起以用户为准）。
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running && !wasRunning.current) {
      setLogOpen(true);
    }
    wasRunning.current = running;
  }, [running]);

  return {
    topLayout,
    rowLayout,
    paletteRef,
    inspectorRef,
    logRef,
    paletteOpen,
    setPaletteOpen,
    logOpen,
    setLogOpen,
  };
}
