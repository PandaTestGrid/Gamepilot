import { useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import { DockWorkspace, type DockWorkspacePanel } from './DockWorkspace';
import { useDockExpand } from './dock-expand-context';
import { sanitizeWorkspaceLayout } from './workspace-layout';
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });
const mounts = vi.fn();
function Counter({ id }: { id: string }) {
  const [count, setCount] = useState(0);
  useEffect(() => { mounts(id); return () => { mounts(`unmount-${id}`); }; }, [id]);
  return <button onClick={() => setCount(count + 1)}>{id}:{count}</button>;
}
const panels: DockWorkspacePanel[] = ['screen', 'editor', 'debug', 'chat'].map(id => ({ id, title: id, content: <Counter id={id} />, closable: id !== 'editor' }));
function ExpandProbe({ id }: { id: string }) {
  const { expandedPanelId, toggleExpand } = useDockExpand();
  return <button onClick={() => toggleExpand(id)}>{expandedPanelId === id ? `还原-${id}` : `展开-${id}`}</button>;
}
function renderDock(visibleIds = ['screen', 'editor', 'debug']) {
  let api!: DockviewApi;
  const close = vi.fn();
  const view = render(<DockWorkspace panels={panels} visibleIds={visibleIds} storageKey="home-test" onReady={value => { api = value; }} onPanelClose={close} />);
  return { api, view, close };
}
it('freely nests splits and merges tabs while retaining exact connected content and local state', () => {
  mounts.mockClear(); const { api, view } = renderDock();
  const screenButton = screen.getByRole('button', { name: 'screen:0' });
  const editorButton = screen.getByRole('button', { name: 'editor:0' });
  fireEvent.click(screenButton); fireEvent.click(editorButton);
  act(() => api.getPanel('screen')!.api.moveTo({ group: api.getPanel('editor')!.group, position: 'center' }));
  expect(api.getPanel('editor')!.group.panels.map(panel => panel.id)).toContain('screen');
  expect(screen.getByRole('button', { name: 'screen:1' })).toBe(screenButton);
  act(() => api.getPanel('debug')!.api.moveTo({ group: api.getPanel('editor')!.group, position: 'bottom' }));
  act(() => api.getPanel('screen')!.api.moveTo({ group: api.getPanel('debug')!.group, position: 'right' }));
  expect(screen.getByRole('button', { name: 'screen:1' })).toBe(screenButton);
  expect(mounts.mock.calls.map(call => String(call[0]))).toEqual(['screen', 'editor', 'debug', 'chat']);
  expect(api.dndCapabilities).toMatchObject({ pointer: true });
  expect(view.container.querySelector('.dv-sash')).not.toBeNull();
  expect(sanitizeWorkspaceLayout(api.toJSON(), panels)).not.toBeNull();
});

it('calls onLayoutApplied after the restored panels exist', () => {
  const seen: string[][] = [];
  render(
    <DockWorkspace
      panels={panels}
      visibleIds={['screen', 'editor', 'debug']}
      storageKey="home-test"
      onLayoutApplied={(api) => seen.push(api.panels.map(panel => panel.id))}
    />,
  );
  expect(seen.length).toBeGreaterThan(0);
  expect(seen[0]).toEqual(expect.arrayContaining(['screen', 'editor', 'debug']));
});
it('parks hidden panels without remounting and incrementally restores them without resetting surviving topology', () => {
  const { api, view } = renderDock();
  fireEvent.click(screen.getByRole('button', { name: 'screen:0' }));
  const original = screen.getByRole('button', { name: 'screen:1' });
  const restore = vi.spyOn(api, 'fromJSON');
  act(() => api.getPanel('debug')!.api.moveTo({ group: api.getPanel('editor')!.group, position: 'center' }));
  const group = api.getPanel('editor')!.group.id;
  view.rerender(<DockWorkspace panels={panels} visibleIds={['editor', 'debug', 'chat']} storageKey="home-test" />);
  expect(api.getPanel('screen')).toBeUndefined(); expect(original.isConnected).toBe(true); expect(original).not.toBeVisible();
  expect(api.getPanel('editor')!.group.id).toBe(group);
  view.rerender(<DockWorkspace panels={panels} visibleIds={['screen', 'editor', 'debug', 'chat']} storageKey="home-test" />);
  expect(screen.getByRole('button', { name: 'screen:1' })).toBe(original);
  expect(restore).not.toHaveBeenCalled();
});
it('persists merged tabs, migrates registered additions/removals and ignores unknown content components', async () => {
  const first = renderDock();
  act(() => first.api.getPanel('screen')!.api.moveTo({ group: first.api.getPanel('editor')!.group, position: 'center' }));
  const saved = first.api.toJSON();
  await waitFor(() => expect(sanitizeWorkspaceLayout(JSON.parse(localStorage.getItem('home-test')!), panels)).toEqual(sanitizeWorkspaceLayout(saved, panels))) ;
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  first.view.unmount();
  const second = renderDock(['screen', 'editor', 'chat']);
  expect(second.api.getPanel('screen')!.group.id).toBe(second.api.getPanel('editor')!.group.id);
  expect(second.api.getPanel('chat')).toBeDefined(); expect(second.api.getPanel('debug')).toBeUndefined();
  second.view.unmount();
  const corrupt = { ...saved, panels: { ...saved.panels, screen: { ...saved.panels.screen, contentComponent: 'foreign' } } };
  localStorage.setItem('home-test', JSON.stringify(corrupt));
  const third = renderDock();
  expect(third.api.panels).toHaveLength(3);
  expect(third.api.getPanel('screen')!.group.id).not.toBe(third.api.getPanel('editor')!.group.id);
});
it('applies declared location changes once without overriding subsequent manual docking', () => {
  const { api, view } = renderDock();
  const descriptors = panels.map(panel => panel.id === 'chat' ? { ...panel, location: 'bottom' as const } : panel);
  view.rerender(<DockWorkspace panels={descriptors} visibleIds={['screen', 'editor', 'debug', 'chat']} storageKey="home-test" />);
  const chat = api.getPanel('chat')!;
  act(() => chat.api.moveTo({ group: api.getPanel('screen')!.group, position: 'center' }));
  const group = chat.group.id;
  view.rerender(<DockWorkspace panels={[...descriptors]} visibleIds={['screen', 'editor', 'debug', 'chat']} storageKey="home-test" />);
  expect(chat.group.id).toBe(group);
  view.rerender(<DockWorkspace panels={descriptors.map(panel => panel.id === 'chat' ? { ...panel, location: 'center' as const } : panel)} visibleIds={['screen', 'editor', 'debug', 'chat']} storageKey="home-test" />);
  expect(chat.group.id).toBe(api.getPanel('editor')!.group.id);
});
it('closes only requested closable panels and resets on event without losing portal state', () => {
  const { api, close } = renderDock();
  expect(screen.queryByRole('button', { name: '关闭 editor' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '关闭 screen' }));
  expect(close).toHaveBeenCalledWith('screen'); expect(api.getPanel('screen')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'screen:0' }));
  act(() => api.getPanel('screen')!.api.moveTo({ group: api.getPanel('editor')!.group, position: 'center' }));
  const merged = api.toJSON();
  act(() => { window.dispatchEvent(new Event('gamepilot:reset-home-layout')); });
  expect(api.groups).toHaveLength(3);
  expect(screen.getByRole('button', { name: 'screen:1' })).toBeInTheDocument();
  act(() => { window.dispatchEvent(new CustomEvent('gamepilot:restore-home-layout', { detail: merged })); });
  expect(api.getPanel('screen')!.group.id).toBe(api.getPanel('editor')!.group.id);
  expect(screen.getByRole('button', { name: 'screen:1' })).toBeInTheDocument();
});

it('展开面板：占满停靠区、其他面板让位但不卸载，再点还原', () => {
  const expandable: DockWorkspacePanel[] = ['screen', 'editor', 'chat'].map(id => ({ id, title: id, content: <ExpandProbe id={id} /> }));
  let api!: DockviewApi;
  render(<DockWorkspace panels={expandable} visibleIds={['screen', 'editor', 'chat']} storageKey="expand-test" onReady={value => { api = value; }} />);
  // 三个面板都在；展开 screen 后它占满停靠区（Dockview maximized group）
  fireEvent.click(screen.getByRole('button', { name: '展开-screen' }));
  expect(api.hasMaximizedGroup()).toBe(true);
  expect(api.getPanel('screen')!.api.isMaximized()).toBe(true);
  expect(screen.getByRole('button', { name: '还原-screen' })).toBeInTheDocument();
  // 其他面板让位（不可见）但实例与内容都还在，没有卸载
  expect(api.getPanel('editor')).toBeDefined();
  expect(api.getPanel('chat')).toBeDefined();
  expect(screen.getByRole('button', { name: '展开-chat', hidden: true })).toBeInTheDocument();
  // 再点还原：退出最大化，其他面板回来
  fireEvent.click(screen.getByRole('button', { name: '还原-screen' }));
  expect(api.hasMaximizedGroup()).toBe(false);
  expect(api.getPanel('screen')!.api.isMaximized()).toBe(false);
  expect(screen.getByRole('button', { name: '展开-screen' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '展开-chat' })).toBeInTheDocument();
});
it('展开后重置布局、隐藏被展开面板都会退出展开，重新显示后不会误显示「还原」', () => {
  const expandable: DockWorkspacePanel[] = ['screen', 'editor', 'chat'].map(id => ({ id, title: id, content: <ExpandProbe id={id} /> }));
  let api!: DockviewApi;
  const view = render(<DockWorkspace panels={expandable} visibleIds={['screen', 'editor', 'chat']} storageKey="expand-reset-test" onReady={value => { api = value; }} />);
  fireEvent.click(screen.getByRole('button', { name: '展开-screen' }));
  expect(screen.getByRole('button', { name: '还原-screen' })).toBeInTheDocument();
  // 重置布局：Dockview 退出最大化，按钮状态跟着回来
  act(() => { window.dispatchEvent(new Event('gamepilot:reset-home-layout')); });
  expect(api.hasMaximizedGroup()).toBe(false);
  expect(screen.getByRole('button', { name: '展开-screen' })).toBeInTheDocument();
  // 再次展开后隐藏画面面板：自动退出展开；重新显示后是「展开画面」而不是残留的「还原」
  fireEvent.click(screen.getByRole('button', { name: '展开-screen' }));
  expect(screen.getByRole('button', { name: '还原-screen' })).toBeInTheDocument();
  view.rerender(<DockWorkspace panels={expandable} visibleIds={['editor', 'chat']} storageKey="expand-reset-test" />);
  expect(screen.queryByRole('button', { name: '还原-screen' })).toBeNull();
  view.rerender(<DockWorkspace panels={expandable} visibleIds={['screen', 'editor', 'chat']} storageKey="expand-reset-test" />);
  expect(screen.getByRole('button', { name: '展开-screen' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '还原-screen' })).toBeNull();
});