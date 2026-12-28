import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import { DockWorkspace, type DockWorkspacePanel } from './DockWorkspace';
import { defaultHomeDock } from '../shell/home-dock-layout';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const panels: DockWorkspacePanel[] = [
  { id: 'screen', title: '画面', content: <div>screen</div>, preserveWidth: true },
  { id: 'materials', title: '素材', content: <div>materials</div> },
  { id: 'editor', title: '工作流', content: <div>editor</div> },
  { id: 'workspace', title: '工作区', content: <div>workspace</div>, minWidth: 180, preserveWidth: true },
  { id: 'chat', title: 'AI 会话', content: <div>chat</div>, initialWidth: 340, attachTo: 'workspace' },
];
const withoutChat = ['editor', 'screen', 'materials', 'workspace'];
const withChat = [...withoutChat, 'chat'];

function mockDockSize(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'DIV' && this.parentElement ? document.body : null;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
}

function panelWidths(api: DockviewApi, ids: readonly string[]): Record<string, number> {
  return Object.fromEntries(ids.map((id) => [id, Math.round(api.getPanel(id)?.api.width ?? 0)]));
}

it('打开或关闭 AI 会话时保持画面与工作区宽度，只让工作流编辑区让出或收回空间', async () => {
  mockDockSize(1200, 800);
  let api!: DockviewApi;
  const view = render(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="preserve-width"
      defaultLayout={defaultHomeDock}
      onReady={(value) => { api = value; }}
    />,
  );
  await waitFor(() => expect(api).toBeTruthy());

  // 模拟用户手动把工作区拖到 280px，之后显隐其他面板都应尊重这个宽度
  act(() => api.getPanel('workspace')!.api.setSize({ width: 280 }));
  const before = panelWidths(api, withoutChat);
  expect(before).toMatchObject({ screen: 384, workspace: 280 });

  view.rerender(
    <DockWorkspace
      panels={panels}
      visibleIds={withChat}
      storageKey="preserve-width"
      defaultLayout={defaultHomeDock}
    />,
  );
  expect(panelWidths(api, withChat)).toMatchObject({
    screen: before.screen,
    workspace: before.workspace,
  });
  expect(api.getPanel('editor')!.api.width).toBeLessThan(before.editor!);
  expect(api.getPanel('chat')!.api.width).toBeGreaterThan(0);

  view.rerender(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="preserve-width"
      defaultLayout={defaultHomeDock}
    />,
  );
  expect(api.getPanel('chat')).toBeUndefined();
  expect(panelWidths(api, withoutChat)).toEqual(before);
});

it('隐藏画面栏后再展开：回到最左位置，宽度和邻居一起还原', async () => {
  mockDockSize(1200, 800);
  let api!: DockviewApi;
  const view = render(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="restore-screen"
      defaultLayout={defaultHomeDock}
      onReady={(value) => { api = value; }}
    />,
  );
  await waitFor(() => expect(api).toBeTruthy());
  act(() => api.getPanel('workspace')!.api.setSize({ width: 280 }));
  const before = panelWidths(api, withoutChat);
  expect(before).toMatchObject({ screen: 384, workspace: 280 });

  view.rerender(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat.filter((id) => id !== 'screen')}
      storageKey="restore-screen"
      defaultLayout={defaultHomeDock}
    />,
  );
  expect(api.getPanel('screen')).toBeUndefined();

  view.rerender(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="restore-screen"
      defaultLayout={defaultHomeDock}
    />,
  );
  const root = (api.toJSON().grid as {
    root: { data: Array<{ data: { views: string[] } }> };
  }).root;
  expect(root.data.map((node) => node.data.views[0])[0]).toBe('screen');
  expect(panelWidths(api, withoutChat)).toEqual(before);
});
