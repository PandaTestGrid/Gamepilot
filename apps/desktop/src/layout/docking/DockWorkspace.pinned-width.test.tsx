import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import { DockWorkspace, type DockWorkspacePanel } from './DockWorkspace';
import { defaultHomeDock } from '../shell/home-dock-layout';
import { readPinnedWidth, writePinnedWidth } from './pinned-panel-width';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const PINNED = 260;
const panels: DockWorkspacePanel[] = [
  { id: 'screen', title: '画面', content: <div>screen</div>, preserveWidth: true },
  { id: 'materials', title: '素材', content: <div>materials</div> },
  { id: 'editor', title: '工作流', content: <div>editor</div> },
  { id: 'workspace', title: '工作区', content: <div>workspace</div>, pinnedWidth: PINNED },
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

function workspaceWidth(api: DockviewApi): number {
  return Math.round(api.getPanel('workspace')?.api.width ?? 0);
}

it('工作区宽度不被其他操作带偏，切换 AI 会话也保持', async () => {
  mockDockSize(1500, 800);
  let api!: DockviewApi;
  const view = render(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="pinned-width"
      defaultLayout={defaultHomeDock}
      onReady={(value) => { api = value; }}
    />,
  );
  await waitFor(() => expect(api).toBeTruthy());
  expect(workspaceWidth(api)).toBe(PINNED);

  // 不是拖工作区自己的分隔条（例如其他面板重排/窗口缩放触发的尺寸变化）不会改掉工作区宽度。
  act(() => api.getPanel('workspace')!.api.setSize({ width: 420 }));
  expect(workspaceWidth(api)).toBe(PINNED);
  act(() => api.getPanel('workspace')!.api.setSize({ width: 120 }));
  expect(workspaceWidth(api)).toBe(PINNED);

  view.rerender(
    <DockWorkspace
      panels={panels}
      visibleIds={withChat}
      storageKey="pinned-width"
      defaultLayout={defaultHomeDock}
    />,
  );
  expect(workspaceWidth(api)).toBe(PINNED);
  expect(Math.round(api.getPanel('chat')!.api.width)).toBeGreaterThan(0);

  view.rerender(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="pinned-width"
      defaultLayout={defaultHomeDock}
    />,
  );
  expect(api.getPanel('chat')).toBeUndefined();
  expect(workspaceWidth(api)).toBe(PINNED);
});

it('优先使用记住的宽度而不是旧布局里的宽度，重置布局后回到默认值', async () => {
  mockDockSize(1500, 800);
  let api!: DockviewApi;
  const first = render(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="pinned-restore"
      defaultLayout={defaultHomeDock}
      onReady={(value) => { api = value; }}
    />,
  );
  await waitFor(() => expect(api).toBeTruthy());
  expect(workspaceWidth(api)).toBe(PINNED);
  first.unmount();

  // 模拟旧布局里工作区被拉宽到 480，同时用户记住的宽度是 330。
  const saved = JSON.parse(localStorage.getItem('pinned-restore') ?? 'null') as {
    grid: { root: Record<string, unknown> };
  };
  const widen = (node: Record<string, unknown>): void => {
    const data = node.data as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(data)) return;
    for (const child of data) {
      const leafData = child.data as { views?: string[] } | undefined;
      if (child.type === 'leaf' && leafData?.views?.includes('workspace')) child.size = 480;
      else if (child.type === 'branch') widen(child);
    }
  };
  widen(saved.grid.root);
  localStorage.setItem('pinned-restore', JSON.stringify(saved));
  writePinnedWidth(localStorage, 'pinned-restore', 'workspace', 330);

  let restored!: DockviewApi;
  render(
    <DockWorkspace
      panels={panels}
      visibleIds={withoutChat}
      storageKey="pinned-restore"
      defaultLayout={defaultHomeDock}
      onReady={(value) => { restored = value; }}
    />,
  );
  await waitFor(() => expect(restored).toBeTruthy());
  expect(workspaceWidth(restored)).toBe(330);

  act(() => { window.dispatchEvent(new Event('gamepilot:reset-home-layout')); });
  expect(workspaceWidth(restored)).toBe(PINNED);
  expect(readPinnedWidth(localStorage, 'pinned-restore', 'workspace', PINNED)).toBe(PINNED);
});
