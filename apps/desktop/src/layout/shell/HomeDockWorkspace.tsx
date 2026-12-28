import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DockviewApi } from 'dockview-react';
import { DockWorkspace, type DockWorkspacePanel } from '@/layout/docking/DockWorkspace';
import { ScreenPane } from '@/features/device/screen/ScreenPane';
import { RightColumn } from './RightColumn';
import { HomeEditorPane } from './HomeEditorPane';
import { DockContent } from './BottomDock';
import { StatusBar } from './StatusBar';
import { AiChatPane } from '@/layout/ai/AiChatPane';
import { FlowRunLogPanel } from '@/layout/run/FlowRunLogPanel';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';
import { useUiStore } from '@/stores/ui.store';
import { useSidebarViewStore } from '@/stores/sidebar-view.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { DOCK_TABS } from '@/features/debug/tabs';
import {
  defaultHomeDock,
  HOME_DOCK_KEY,
  WORKSPACE_DEFAULT_WIDTH,
} from './home-dock-layout';

export function HomeDockWorkspace({ suspendedScreen = false }: { suspendedScreen?: boolean }): ReactNode {
  const left = useUiStore((state) => state.leftPaneOpen);
  const editor = useUiStore((state) => state.editorPaneOpen);
  const right = useUiStore((state) => state.rightPaneOpen);
  const debug = useUiStore((state) => state.dockOpen);
  const debugTab = useUiStore((state) => state.dockTab);
  const chat = useUiStore((state) => state.chatOpen);
  const dockApi = useRef<DockviewApi | null>(null);
  useEffect(() => useWorkspaceModeStore.subscribe(({ mode }) => {
    if (mode === 'extension') dockApi.current?.getPanel('editor')?.api.setActive();
  }), []);
  const [runlog, setRunlog] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HOME_DOCK_KEY) ?? 'null') as {
        panels?: Record<string, unknown>;
      } | null;
      return Boolean(saved?.panels?.runlog);
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const preset = (event: Event): void => {
      const api = dockApi.current;
      if (!api) return;
      const id = (event as CustomEvent<string>).detail;
      const screenWidth = id === 'screen' ? 0.5 : id === 'graph' ? 0.23 : 0.32;
      api.getPanel('screen')?.api.setSize({ width: Math.round(api.width * screenWidth) });
      api.getPanel('workspace')?.api.setSize({ width: WORKSPACE_DEFAULT_WIDTH });
      if (id === 'debug') useUiStore.setState({ dockOpen: true, dockTab: 'events' });
    };
    window.addEventListener('gamepilot:home-layout-preset', preset);
    return () => window.removeEventListener('gamepilot:home-layout-preset', preset);
  }, []);
  const managerOpen = useExtensionManager((state) => state.open);
  const mode = useSidebarViewStore((state) => state.view);
  const projectTitle = managerOpen
    ? '扩展'
    : mode === 'training'
      ? '模型训练'
      : mode === 'target-follow'
        ? '目标跟随'
        : mode === 'map'
          ? '地图'
          : mode === 'materials'
            ? '素材'
            : '工作区';
  useEffect(() => {
    if (managerOpen) useUiStore.getState().setRightPaneOpen(true);
  }, [managerOpen]);
  const panels: DockWorkspacePanel[] = [
    {
      id: 'screen',
      title: '画面',
      content: suspendedScreen ? null : <ScreenPane />,
      preserveWidth: true,
      attachTo: editor ? 'editor' : right ? 'workspace' : undefined,
      attachDirection: 'left',
    },
    {
      id: 'editor',
      title: '工作流',
      content: <HomeEditorPane />,
      closable: false,
      attachTo: left ? 'screen' : right ? 'workspace' : undefined,
      attachDirection: left ? 'right' : 'left',
      initialWidth: 480,
      restoreWidth: true,
    },
    {
      id: 'workspace',
      title: projectTitle,
      content: <RightColumn />,
      closable: false,
      pinnedWidth: WORKSPACE_DEFAULT_WIDTH,
      attachTo: editor ? 'editor' : left ? 'screen' : undefined,
      attachDirection: 'right',
    },
    {
      id: 'runlog',
      title: '运行日志',
      location: 'bottom',
      content: <FlowRunLogPanel docked />,
      closable: false,
      collapsible: true,
    },
    {
      id: 'debug',
      title: DOCK_TABS.find((item) => item.id === debugTab)?.label ?? '调试',
      content: <DockContent />,
    },
    { id: 'chat', title: 'AI 会话', content: <AiChatPane />, initialWidth: 440, attachTo: 'workspace' },
  ];
  const visibleIds = [
    ...(editor ? ['editor'] : []),
    ...(left ? ['screen'] : []),
    ...(right ? ['workspace'] : []),
    ...(runlog ? ['runlog'] : []),
    ...(debug ? ['debug'] : []),
    ...(chat ? ['chat'] : []),
  ];
  const close = (id: string): void => {
    const ui = useUiStore.getState();
    if (id === 'screen') ui.setLeftPaneOpen(false);
    else if (id === 'workspace') {
      useExtensionManager.getState().hide();
      ui.setRightPaneOpen(false);
    } else if (id === 'debug') ui.closeDock();
    else if (id === 'chat') {
      if (ui.chatOpen) ui.toggleChat();
    } else if (id === 'runlog') setRunlog(false);
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <DockWorkspace
          panels={panels}
          visibleIds={visibleIds}
          storageKey={HOME_DOCK_KEY}
          defaultLayout={defaultHomeDock}
          onPanelClose={close}
          onReady={(api) => {
            dockApi.current = api;
          }}
        />
      </div>
      <footer className="flex h-6 shrink-0 items-center gap-1 border-t border-line bg-panel px-2">
        <button
          type="button"
          className="shrink-0 px-1 text-badge text-dim hover:text-fg"
          onClick={() => setRunlog((open) => !open)}
        >
          运行日志
        </button>
        {DOCK_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`shrink-0 px-1 text-badge ${debug && debugTab === item.id ? 'text-brand' : 'text-dim hover:text-fg'}`}
            onClick={() => useUiStore.getState().toggleDock(item.id)}
          >
            {item.label}
          </button>
        ))}
        <StatusBar />
      </footer>
    </div>
  );
}
