/**
 * 工作流画布左侧模块栏（Palette）：可拖宽、可收起（和右栏/底部同一套 Panel 模式）。
 *
 * 模块栏按像素宽，父栏（画面|画布）变宽时保持像素不变，多出来的宽度给画布；
 * 只有拖模块栏右侧的竖线才改它的宽度。独立窗口里没有拖拽 Provider 时，
 * `ModulePalette` 会退化成"双击追加"。
 *
 * 详情不在这一栏：选中模块时由画布右侧的 `ModuleDetailsRail` 展开。
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels';

import { ModulePalette } from '@/features/graph/flow/ModulePalette';
import { GRAPH_PALETTE_LAYOUT } from '@/layout/shell/layout-specs';
import { useLayoutGroup } from '@/layout/shell/useLayoutGroup';

const PALETTE_COLLAPSED_PX = 36;
const PALETTE_MIN_PX = 152;
const PALETTE_DEFAULT_PX = 168;
const PALETTE_MAX_PX = 280;

export function ModulePaletteRail({ children }: { readonly children: ReactNode }): ReactNode {
  const layout = useLayoutGroup(GRAPH_PALETTE_LAYOUT);
  const paletteRef = usePanelRef();
  const [paletteOpen, setPaletteOpen] = useState(true);
  const isOpen = paletteOpen;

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

  return (
    <Group
      id={GRAPH_PALETTE_LAYOUT.id}
      orientation="horizontal"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
      groupRef={layout.groupRef}
      className="h-full min-h-0"
    >
      <Panel
        id="palette"
        defaultSize={`${PALETTE_DEFAULT_PX}px`}
        minSize={`${PALETTE_MIN_PX}px`}
        maxSize={`${PALETTE_MAX_PX}px`}
        groupResizeBehavior="preserve-pixel-size"
        collapsible
        collapsedSize={`${PALETTE_COLLAPSED_PX}px`}
        panelRef={paletteRef}
        onResize={() => {
          const collapsed = paletteRef.current?.isCollapsed() ?? false;
          if (paletteOpen !== !collapsed) {
            setPaletteOpen(!collapsed);
          }
        }}
        style={{ overflow: 'hidden' }}
      >
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-panel">
          <div
            className={
              isOpen
                ? 'flex h-[26px] shrink-0 items-center gap-1 border-b border-line px-1 py-0.5'
                : 'flex h-[26px] shrink-0 items-center justify-center border-b border-line px-1 py-0.5'
            }
          >
            <button
              type="button"
              data-testid="module-palette-toggle"
              onClick={() => setPaletteOpen(!paletteOpen)}
              title={
                paletteOpen ? '收起模块栏（也可把右侧竖线拖到底）' : '展开模块栏（拖模块到画布）'
              }
              className="flex shrink-0 items-center gap-0.5 rounded-sm px-1 text-badge text-dim hover:bg-raised hover:text-fg"
            >
              {isOpen ? <ChevronLeft className="size-3" /> : <ChevronRight className="size-3" />}
            </button>
            {isOpen ? <span className="h-4 shrink-0 px-1 text-badge text-dim">模块</span> : null}
          </div>
          <ModulePalette collapsed={!isOpen} className="min-h-0 w-full flex-1 border-r-0" />
        </div>
      </Panel>
      <Separator className="w-px bg-line transition-colors hover:bg-brand" title="拖动改模块栏宽度" />
      <Panel
        id="workspace"
        minSize="120px"
        groupResizeBehavior="preserve-relative-size"
        style={{ overflow: 'hidden' }}
      >
        {children}
      </Panel>
    </Group>
  );
}
