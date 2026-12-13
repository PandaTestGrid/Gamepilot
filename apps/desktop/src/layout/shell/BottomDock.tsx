/**
 * 底栏 + 调试抽屉。
 *
 * 两种状态共用同一条 28px 状态行（所以收起时不浪费空间）：
 *   收起：`node/tick/link/fps/capture/run` + 四个 Tab 按钮 + 「⌃ 抽屉」
 *   展开：状态行下面多出内容区（DockContent），高度由外面那道横线拖（DOCK_LAYOUT 记忆）
 *
 * 点同一个 Tab = 收起（和"再点一次关掉"的直觉一致）；面板的展开/收起是命令式的
 * （`Panel` 的 collapse/expand），所以这里拿 `usePanelRef` 控制自己那一格的尺寸。
 */
import { ChevronDown, ChevronUp } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { type PanelImperativeHandle } from 'react-resizable-panels';

import { ConsolePane } from '@/features/debug/ConsolePane';
import { LogFeed } from '@/features/debug/LogFeed';
import { DOCK_TABS } from '@/features/debug/tabs';
import { EventFeed } from '@/features/events/EventFeed';
import { TimelinePane } from '@/features/events/TimelinePane';
import { StatusBar } from '@/layout/shell/StatusBar';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui.store';

/** 收起态高度：与 StatusBar 的 h-6 对齐（见 layout-specs 里 dock 的 collapsedSize） */
export const DOCK_COLLAPSED_PX = 28;
/** 展开态的最小高度：再矮就只剩一条标题了 */
export const DOCK_MIN_PX = 140;

/**
 * 抽屉内容区：按 `ui.store.dockTab` 渲染对应 Tab。
 *
 * 这段「设备底栏 + 事件/日志/控制台/时间轴/策略」的组装属于 layout 的组合职责，
 * 原来放在 `features/debug/DebugDrawer.tsx`，导致 debug→events 的跨 feature import。
 */
export function DockContent(): ReactNode {
  const tab = useUiStore((state) => state.dockTab);
  switch (tab) {
    case 'logs':
      return <LogFeed />;
    case 'console':
      return <ConsolePane />;
    case 'timeline':
      return <TimelinePane />;
    default:
      return <EventFeed />;
  }
}

export function BottomDock({
  panelRef,
}: {
  panelRef: React.RefObject<PanelImperativeHandle | null>;
}): ReactNode {
  const tab = useUiStore((state) => state.dockTab);
  const open = useUiStore((state) => state.dockOpen);
  const toggleDock = useUiStore((state) => state.toggleDock);
  const closeDock = useUiStore((state) => state.closeDock);

  // ui.store 是抽屉的唯一状态源；面板尺寸跟着它走。
  // 关键：collapsed 状态恢复的是"最近一次展开的高度"，从没展开过时 expand() 只会停在
  // 28px（看起来跟没展开一样）——手动打开时也补一次最小高度，避免"点了没反应"。
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    if (open) {
      panel.expand();
      if (panel.getSize().inPixels <= DOCK_COLLAPSED_PX + 1) {
        panel.resize('260px');
      }
      const frame = requestAnimationFrame(() => {
        const current = panelRef.current;
        if (current && current.getSize().inPixels <= DOCK_COLLAPSED_PX + 1) {
          current.resize('260px');
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    panel.collapse();
    return undefined;
  }, [open, panelRef]);

  return (
    <section className="flex h-full min-h-0 flex-col bg-panel">
      {/* UE 式状态行：左边是抽屉 Tab（Content Drawer / Output Log 那一排），中间是命令框，
          右边是运行指标与事件摘要，最右是收起/展开 */}
      <div className="flex h-7 shrink-0 items-center gap-1 border-t border-line px-3">
        <div className="flex shrink-0 items-center gap-0.5">
          {DOCK_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              title={item.hint}
              onClick={() => toggleDock(item.id)}
              className={cn(
                'flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge whitespace-nowrap',
                open && tab === item.id ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <span className="mx-1 h-3.5 w-px shrink-0 bg-line" />

        <StatusBar />

        <button
          type="button"
          onClick={() => (open ? closeDock() : toggleDock(tab))}
          title={
            open
              ? '收起调试抽屉（也可以拖上面的横线）'
              : '展开抽屉（事件流 / 日志 / 控制台 / 运行记录 / 策略）'
          }
          className="ml-1 flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-badge whitespace-nowrap text-dim hover:bg-raised hover:text-fg"
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronUp className="size-3" />}
          {open ? '收起' : '抽屉'}
        </button>
      </div>

      {/* 事件/日志由全局 store 收集；收起时卸载内容，避免隐藏列表继续处理高频更新。 */}
      {open && (
        <div className="min-h-0 flex-1 border-t border-line">
          <DockContent />
        </div>
      )}
    </section>
  );
}
