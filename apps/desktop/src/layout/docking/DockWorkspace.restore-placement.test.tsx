import { render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';

import { DockWorkspace, type DockWorkspacePanel } from './DockWorkspace';
import { defaultHomeDock } from '../shell/home-dock-layout';

const panels: DockWorkspacePanel[] = [
  { id: 'screen', title: '画面', content: <div>screen</div>, preserveWidth: true },
  {
    id: 'editor',
    title: '工作流',
    content: <div>editor</div>,
    closable: false,
    attachTo: 'screen',
    attachDirection: 'right',
    initialWidth: 480,
    restoreWidth: true,
  },
  { id: 'workspace', title: '工作区', content: <div>workspace</div>, closable: false, pinnedWidth: 280 },
];

function mockDockSize(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'DIV' && this.parentElement ? document.body : null;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('工作流隐藏后再展开会回到画面与工作区之间，并恢复初始宽度', async () => {
  mockDockSize(1200, 800);
  let api!: DockviewApi;
  const props = { panels, storageKey: 'restore-placement', defaultLayout: defaultHomeDock };
  const view = render(
    <DockWorkspace {...props} visibleIds={['editor', 'screen', 'workspace']} onReady={(value) => { api = value; }} />,
  );
  await waitFor(() => expect(api).toBeTruthy());

  view.rerender(<DockWorkspace {...props} visibleIds={['screen', 'workspace']} />);
  expect(api.getPanel('editor')).toBeUndefined();

  view.rerender(<DockWorkspace {...props} visibleIds={['screen', 'workspace', 'editor']} />);
  const root = (api.toJSON().grid as { root: { data: Array<{ data: { views: string[] } }> } }).root;
  expect(root.data.map((node) => node.data.views[0])).toEqual(['screen', 'editor', 'workspace']);
  expect(Math.round(api.getPanel('editor')!.api.width)).toBe(480);
});
