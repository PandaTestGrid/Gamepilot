import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import { DockWorkspace } from './DockWorkspace';

afterEach(() => { cleanup(); localStorage.clear(); });

it('keeps the materials title bar and restores its height without closing or losing content state', () => {
  let api!: DockviewApi;
  const close = vi.fn();
  render(<DockWorkspace panels={[
    { id: 'materials', title: '素材', collapsible: true, closable: false, content: <input aria-label="素材搜索" defaultValue="宝箱" /> },
    { id: 'editor', title: '工作流', content: <div>编辑器</div> },
  ]} visibleIds={['materials', 'editor']} storageKey="collapse-test" onReady={value => { api = value; }} onPanelClose={close} />);
  act(() => {
    api.getPanel('materials')!.api.moveTo({ group: api.getPanel('editor')!.group, position: 'bottom' });
    api.layout(1000, 800);
  });
  const panel = api.getPanel('materials')!;
  const height = panel.api.height;
  const content = screen.getByRole('textbox', { name: '素材搜索' });
  expect(screen.queryByRole('button', { name: '关闭 素材' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '收起 素材' }));
  expect(screen.getByRole('button', { name: '展开 素材' })).toHaveAttribute('aria-expanded', 'false');
  expect(panel.group.height).toBe(28);
  expect(api.getPanel('materials')).toBe(panel);
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '展开 素材' }));
  expect(screen.getByRole('button', { name: '收起 素材' })).toHaveAttribute('aria-expanded', 'true');
  expect(panel.api.height).toBe(height);
  expect(screen.getByRole('textbox', { name: '素材搜索' })).toBe(content);
  expect(content).toHaveValue('宝箱');
});
