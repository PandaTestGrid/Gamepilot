import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { ProjectDocumentTabs } from './ProjectDocumentTabs';

const panel = { id: 'table', title: '斗地主' };

beforeEach(() => {
  useExtensionWorkbench.setState({ panels: [], activeKey: null });
  useWorkspaceModeStore.setState({ mode: null });
});

it('扩展面板作为编辑区标签：打开即激活，点标签切换，关闭回到工作流', () => {
  render(<ProjectDocumentTabs />);
  act(() => useExtensionWorkbench.getState().open('douzero', panel));
  const tab = screen.getByText('斗地主');
  expect(useWorkspaceModeStore.getState().mode).toBe('extension');
  act(() => useWorkspaceModeStore.getState().close());
  fireEvent.click(tab);
  expect(useWorkspaceModeStore.getState().mode).toBe('extension');
  fireEvent.click(screen.getByRole('button', { name: '关闭 斗地主' }));
  expect(useExtensionWorkbench.getState().panels).toHaveLength(0);
  expect(useWorkspaceModeStore.getState().mode).toBeNull();
});

it('声明为独立窗口的面板不出现在标签条', () => {
  render(<ProjectDocumentTabs />);
  act(() => {
    useExtensionWorkbench.getState().open('douzero', panel);
    useExtensionWorkbench.getState().relocate('douzero', panel.id, 'window');
  });
  expect(screen.queryByText('斗地主')).not.toBeInTheDocument();
  expect(useExtensionWorkbench.getState().panels[0]!.location).toBe('window');
});


it('地图文档以地图名作标签，点标签切换，关闭走文档守卫', async () => {
  const { useMapDocumentsStore } = await import('@/stores/map-documents.store');
  useMapDocumentsStore.setState(useMapDocumentsStore.getInitialState());
  render(<ProjectDocumentTabs />);
  act(() => { useMapDocumentsStore.getState().openMap({ id: 'm1', name: '蒙德' }); useMapDocumentsStore.getState().openMap({ id: 'm2', name: '璃月' }); });
  expect(useWorkspaceModeStore.getState().mode).toBe('map');
  fireEvent.click(screen.getByText('蒙德'));
  expect(useMapDocumentsStore.getState().selectedId).toBe('m1');
  fireEvent.click(screen.getByRole('button', { name: '关闭地图 璃月' }));
  await act(async () => { await Promise.resolve(); });
  expect(useMapDocumentsStore.getState().documents.map(item => item.id)).toEqual(['m1']);
  act(() => useMapDocumentsStore.setState(useMapDocumentsStore.getInitialState()));
});
