import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { DockviewApi } from 'dockview-react';
import { DockWorkspace } from './DockWorkspace';
import { PanelShell } from '@/layout/shell/PanelShell';
afterEach(() => { cleanup(); localStorage.clear(); });
function Action({ id }: { id: string }) {
  const [value, setValue] = useState(0);
  return <button onClick={() => setValue(value + 1)}>{id} action:{value}</button>;
}
it('keeps standalone title and actions inline', () => {
  const view = render(<PanelShell title="AI" actions={<Action id="ai" />}>content</PanelShell>);
  expect(screen.getByText('AI')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'ai action:0' }).closest('section')).toBe(view.container.querySelector('section'));
});
it('uses the original complete header as native drag surface without changing controls', async () => {
  let api!: DockviewApi;
  const panels = ['AI', 'Workspace'].map(id => ({ id, title: id, content: <PanelShell title={id} actions={<Action id={id} />}>{id} body</PanelShell> }));
  const view = render(<DockWorkspace panels={panels} visibleIds={['AI', 'Workspace']} storageKey="chrome" onReady={value => { api = value; }} />);
  await waitFor(() => expect(screen.getAllByText('AI')).toHaveLength(1));
  await waitFor(() => expect(screen.getAllByText('Workspace')).toHaveLength(1));
  const title = screen.getByText('AI');
  expect(title.closest('.min-h-7')).not.toBeNull();
  expect(title.closest('.dv-tab')).not.toBeNull();
  const action = screen.getByRole('button', { name: 'AI action:0' });
  expect(action.closest('.workspace-dock-header-host')?.getAttribute('data-workspace-dock-header')).toBe('AI');
  expect(action.closest('section')).toBeNull();
  fireEvent.click(action);
  act(() => api.getPanel('AI')!.api.moveTo({ group: api.getPanel('Workspace')!.group, position: 'center' }));
  expect(screen.getByRole('button', { name: 'AI action:1' })).toBe(action);
  act(() => api.getPanel('Workspace')!.api.setActive());
  expect(action.isConnected).toBe(true); // Original headers remain in their native tabs, including inactive tabs.
  expect(screen.getByRole('button', { name: 'Workspace action:0' })).toBeVisible();
  act(() => api.getPanel('AI')!.api.setActive());
  expect(screen.getByRole('button', { name: 'AI action:1' })).toBe(action);
  act(() => { window.dispatchEvent(new Event('gamepilot:reset-home-layout')); });
  expect(screen.getByRole('button', { name: 'AI action:1' })).toBe(action);
  expect(view.container.querySelectorAll('section > .border-b')).toHaveLength(0);
});
it('keeps original document tabs and actions together in the native header and preserves nested chrome', async () => {
  const panels = [{ id: 'workflow', title: '工作流', content: <PanelShell title="工作流" tabs={<div role="tablist">document.flow</div>} actions={<button>保存</button>}><PanelShell title="嵌套" actions={<button>nested action</button>}>nested body</PanelShell></PanelShell> }];
  render(<DockWorkspace panels={panels} visibleIds={['workflow']} storageKey="chrome-tabs" />);
  await waitFor(() => expect(screen.queryByText('工作流')).not.toBeInTheDocument());
  expect(screen.getByText('document.flow').closest('.min-h-7')).not.toBeNull();
  expect(screen.getByText('document.flow').closest('.dv-tab')).not.toBeNull();
  expect(screen.getByRole('button', { name: '保存' }).closest('.dv-tab')).not.toBeNull();
  expect(screen.getByText('嵌套')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'nested action' }).closest('.workspace-dock-header-host')).toBeNull();
});
it('retains the original workflow title once in the native header without an inner row', async () => {
  const view = render(<DockWorkspace panels={[{ id: 'workflow', title: '工作流', content: <PanelShell title="工作流">empty</PanelShell> }]} visibleIds={['workflow']} storageKey="empty-workflow" />);
  await waitFor(() => expect(screen.getAllByText('工作流')).toHaveLength(1));
  expect(screen.getByText('工作流').closest('.min-h-7')).not.toBeNull();
  expect(view.container.querySelector('section > .border-b')).toBeNull();
});
