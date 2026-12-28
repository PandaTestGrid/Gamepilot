import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DockWorkspacePanel } from '@/layout/docking/DockWorkspace';
import { HomeDockWorkspace } from './HomeDockWorkspace';
import { useUiStore } from '@/stores/ui.store';
import { useSidebarViewStore } from '@/stores/sidebar-view.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

const dock = vi.hoisted(() => ({
  current: null as null | {
    panels: DockWorkspacePanel[];
    visibleIds: string[];
    onPanelClose: (id: string) => void;
    onLayoutApplied: (api: {
      width: number;
      getPanel: (
        id: string,
      ) => { api: { width: number; setSize: (size: { width: number }) => void } } | undefined;
    }) => void;
  },
}));
vi.mock('@/layout/docking/DockWorkspace', () => ({
  DockWorkspace: (props: NonNullable<typeof dock.current>) => {
    dock.current = props;
    return <div data-testid="home-dock" />;
  },
}));
vi.mock('@/features/device/screen/ScreenPane', () => ({ ScreenPane: () => null }));
vi.mock('./ContentBrowserPane', () => ({ ContentBrowserPane: () => null }));
vi.mock('./RightColumn', () => ({ RightColumn: () => null }));
vi.mock('./HomeEditorPane', () => ({ HomeEditorPane: () => null }));
vi.mock('./BottomDock', () => ({ DockContent: () => null }));
vi.mock('./StatusBar', () => ({ StatusBar: () => <div>Status</div> }));
vi.mock('@/layout/ai/AiChatPane', () => ({ AiChatPane: () => null }));
vi.mock('@/layout/run/FlowRunLogPanel', () => ({ FlowRunLogPanel: () => null }));
vi.mock('@/features/extensions/ExtensionPanelHost', () => ({ ExtensionPanelHost: () => null }));
vi.mock('@/features/extensions/ExtensionManagerPane', () => ({
  ExtensionManagerPane: () => <div>Extension manager body</div>,
}));
vi.mock('@/features/extensions/ExtensionWorkbench', () => ({ ExtensionPanelActions: () => null }));

beforeEach(() => {
  localStorage.clear();
  useSidebarViewStore.setState({ view: 'workspace' });
  useWorkspaceModeStore.setState({ mode: null });
  dock.current = null;
  useUiStore.setState({
    leftPaneOpen: true,
    editorPaneOpen: true,
    rightPaneOpen: true,
    materialOpen: true,
    dockOpen: false,
    dockTab: 'events',
    chatOpen: false,
  });
  useDeviceStore.setState({ activeId: 'dev-1' });
  useSessionStore.setState({ running: {} });
  useExtensionWorkbench.setState({ panels: [] });
  useExtensionManager.setState({ open: false, side: 'left' });
});

it('names the project dock after the selected icon without changing its persisted id', () => {
  render(<HomeDockWorkspace />);
  const title = () => dock.current!.panels.find((item) => item.id === 'workspace')!.title;
  expect(dock.current!.panels.find((item) => item.id === 'workspace')!.closable).toBe(false);
  expect(title()).toBe('工作区');
  act(() => useSidebarViewStore.getState().select('training'));
  expect(title()).toBe('模型训练');
  act(() => useSidebarViewStore.getState().select('target-follow'));
  expect(title()).toBe('目标跟随');
  act(() => useSidebarViewStore.getState().select('map'));
  expect(title()).toBe('地图');
  act(() => useSidebarViewStore.getState().select('materials'));
  expect(title()).toBe('素材');
  act(() => useExtensionManager.getState().show('right'));
  expect(title()).toBe('扩展');
  act(() => {
    useExtensionManager.getState().hide();
    useSidebarViewStore.getState().select('workspace');
  });
  expect(title()).toBe('工作区');
});

it('中间栏（工作流）可以隐藏，不影响编辑区声明', () => {
  render(<HomeDockWorkspace />);
  expect(dock.current!.visibleIds).toContain('editor');
  expect(dock.current!.panels.some((item) => item.id === 'editor')).toBe(true);
  act(() => useUiStore.getState().toggleEditorPane());
  expect(dock.current!.visibleIds).not.toContain('editor');
  expect(dock.current!.panels.some((item) => item.id === 'editor')).toBe(true);
  act(() => useUiStore.getState().toggleEditorPane());
  expect(dock.current!.visibleIds).toContain('editor');
});

it('重新显示隐藏面板时按声明回到原位（画面在最左、工作区在右）', () => {
  render(<HomeDockWorkspace />);
  expect(dock.current!.panels.find((item) => item.id === 'screen')).toMatchObject({
    attachTo: 'editor',
    attachDirection: 'left',
  });
  expect(dock.current!.panels.find((item) => item.id === 'editor')).toMatchObject({
    attachTo: 'screen',
    attachDirection: 'right',
  });
  expect(dock.current!.panels.find((item) => item.id === 'workspace')).toMatchObject({
    attachTo: 'editor',
    attachDirection: 'right',
  });
  act(() => useUiStore.setState({ leftPaneOpen: false, editorPaneOpen: false }));
  expect(dock.current!.panels.find((item) => item.id === 'screen')).toMatchObject({
    attachTo: 'workspace',
    attachDirection: 'left',
  });
  expect(dock.current!.panels.find((item) => item.id === 'editor')).toMatchObject({
    attachTo: 'workspace',
    attachDirection: 'left',
  });
});

it('declares independent dockable built-ins and keeps the editor nonclosable', () => {
  render(<HomeDockWorkspace />);
  expect(dock.current!.panels.map((item) => item.id)).toEqual([
    'screen',
    'editor',
    'workspace',
    'runlog',
    'debug',
    'chat',
  ]);
  expect(dock.current!.visibleIds).toEqual(['editor', 'screen', 'workspace']);
  expect(dock.current!.panels.find((item) => item.id === 'editor')?.closable).toBe(false);
  // 素材已并入右栏图标页签，不再作为独立的底部停靠面板
  expect(dock.current!.panels.some((item) => item.id === 'materials')).toBe(false);
  expect(dock.current!.panels.find((item) => item.id === 'workspace')).toMatchObject({
    closable: false,
    pinnedWidth: 280,
  });
  expect(dock.current!.panels.find((item) => item.id === 'workspace')?.minWidth).toBeUndefined();
  expect(dock.current!.panels.find((item) => item.id === 'screen')).toMatchObject({ preserveWidth: true });
  expect(dock.current!.panels.find((item) => item.id === 'chat')).toMatchObject({
    initialWidth: 440,
    attachTo: 'workspace',
  });
  expect(dock.current!.panels.find((item) => item.id === 'runlog')).toMatchObject({
    closable: false,
    collapsible: true,
  });
  expect(screen.getByText('Status')).toBeInTheDocument();
});

it('suspends only screen content during temporary workspaces without removing editor descriptors', () => {
  const { rerender } = render(<HomeDockWorkspace />);
  expect(dock.current!.panels.find((item) => item.id === 'screen')?.content).toBeTruthy();
  const editorType = (dock.current!.panels.find((item) => item.id === 'editor')!.content as { type: unknown })
    .type;
  rerender(<HomeDockWorkspace suspendedScreen />);
  expect(dock.current!.panels.find((item) => item.id === 'screen')?.content).toBeNull();
  expect((dock.current!.panels.find((item) => item.id === 'editor')!.content as { type: unknown }).type).toBe(
    editorType,
  );
  expect(useUiStore.getState().leftPaneOpen).toBe(true);
  rerender(<HomeDockWorkspace />);
  expect(dock.current!.panels.find((item) => item.id === 'screen')?.content).toBeTruthy();
});

it('tracks pane visibility toggles independently; materials belongs to the right sidebar', () => {
  render(<HomeDockWorkspace />);
  act(() =>
    useUiStore.setState({
      leftPaneOpen: false,
      rightPaneOpen: false,
      materialOpen: true,
      dockOpen: true,
      dockTab: 'console',
      chatOpen: true,
    }),
  );
  expect(dock.current!.visibleIds).toEqual(['editor', 'debug', 'chat']);
  act(() =>
    useUiStore.setState({
      leftPaneOpen: true,
      rightPaneOpen: true,
      materialOpen: false,
      dockOpen: false,
      chatOpen: false,
    }),
  );
  expect(dock.current!.visibleIds).toEqual(['editor', 'screen', 'workspace']);
});

it('routes close actions to the corresponding visibility source without closing other panels', () => {
  render(<HomeDockWorkspace />);
  act(() => useUiStore.setState({ dockOpen: true, chatOpen: true }));
  for (const [id, property] of [
    ['screen', 'leftPaneOpen'],
    ['workspace', 'rightPaneOpen'],
    ['debug', 'dockOpen'],
    ['chat', 'chatOpen'],
  ] as const) {
    act(() => dock.current!.onPanelClose(id));
    expect(useUiStore.getState()[property]).toBe(false);
  }
  act(() => dock.current!.onPanelClose('chat'));
  expect(useUiStore.getState().chatOpen).toBe(false);
  expect(dock.current!.visibleIds).toEqual(['editor']);
  act(() => dock.current!.onPanelClose('editor'));
  expect(dock.current!.visibleIds).toContain('editor');
});

it('opens the run log only by button; a new run (e.g. scheduled) never pops it up', async () => {
  render(<HomeDockWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: '运行日志' }));
  expect(dock.current!.visibleIds).toContain('runlog');
  expect(useUiStore.getState().dockOpen).toBe(false);
  act(() => dock.current!.onPanelClose('runlog'));
  expect(dock.current!.visibleIds).not.toContain('runlog');
  act(() => useSessionStore.setState({ running: { 'dev-1': true } }));
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });
  expect(dock.current!.visibleIds).not.toContain('runlog');
});

it('扩展管理复用右栏，打开时恢复右栏且不关闭扩展工具', () => {
  const panel = { id: 'main', title: 'Tool' };
  useExtensionWorkbench.setState({ panels: [{ extensionId: 'tool', panel, location: 'right' }] });
  useUiStore.setState({ rightPaneOpen: false });
  render(<HomeDockWorkspace />);
  expect(dock.current!.visibleIds).not.toContain('workspace');
  act(() => useExtensionManager.getState().show('right'));
  expect(dock.current!.visibleIds).toContain('workspace');
  expect(dock.current!.panels.some((item) => item.id === 'extensions')).toBe(false);
  act(() => dock.current!.onPanelClose('workspace'));
  expect(useExtensionManager.getState().open).toBe(false);
  act(() => useExtensionManager.getState().show());
  expect(dock.current!.visibleIds).toContain('workspace');
  act(() => useExtensionManager.getState().hide());
  expect(dock.current!.visibleIds).toContain('workspace');
  expect(useExtensionWorkbench.getState().panels).toHaveLength(1);
});

it('扩展面板是编辑区标签，不再作为停靠面板出现', () => {
  const panel = { id: 'main', title: 'Extension tool' };
  useExtensionWorkbench.setState({ panels: [{ extensionId: 'tool', panel, location: 'right' }] });
  render(<HomeDockWorkspace />);
  expect(dock.current!.panels.some((item) => item.id.startsWith('extension:'))).toBe(false);
  expect(dock.current!.visibleIds.some((id) => id.startsWith('extension:'))).toBe(false);
});
