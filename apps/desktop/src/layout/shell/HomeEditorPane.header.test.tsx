import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { HomeEditorPane } from './HomeEditorPane';
import { DockPanelHeader } from '@/layout/docking/DockPanelChrome';
import { DockPanelChromeContext } from '@/layout/docking/dock-panel-chrome-context';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useMapDocumentsStore as mapStore } from '@/stores/map-documents.store';

vi.mock('../map/MapWorkspace', () => ({ MapWorkspace: () => <div /> }));
vi.mock('../target-follow/TargetFollowWorkspace', () => ({ TargetFollowWorkspace: () => <div /> }));
vi.mock('@/layout/graph-pane/GraphPane', () => ({
  GraphPane: () => <DockPanelHeader><span data-testid="header-graph">工作流标签</span></DockPanelHeader>,
}));
vi.mock('@/layout/ai/AiDocumentPane', () => ({
  AiDocumentPane: ({ active }: { active: boolean }) => (
    <DockPanelHeader><span data-testid="header-ai">{active ? 'AI 标签' : 'AI 识别'}</span></DockPanelHeader>
  ),
}));

function renderDocked() {
  const target = document.createElement('div');
  document.body.append(target);
  render(
    <DockPanelChromeContext.Provider value={{ docked: true, headerTarget: target }}>
      <HomeEditorPane />
    </DockPanelChromeContext.Provider>,
  );
  return target;
}

beforeEach(() => {
  document.body.innerHTML = '';
  mapStore.setState({ documents: [], selectedId: null });
  useWorkspaceModeStore.setState({ mode: null });
  useDeviceStore.setState({ activeId: 'dev-1' });
  useSessionStore.setState({ currentWorkflow: null });
  useUiStore.setState({ aiEditor: null, aiEditorTabs: [], aiEditorActive: false });
});

it('keeps exactly one docked tab header while switching workflow, AI and project documents', () => {
  const target = renderDocked();
  expect(target.children).toHaveLength(1);
  expect(screen.getByTestId('header-graph')).toBeInTheDocument();

  act(() => useUiStore.getState().openAiEditor('dev-1', null, ''));
  expect(target.textContent).toBe('AI 标签');

  act(() => {
    mapStore.setState({ documents: [{ id: 'one', name: '地图', projectId: 'default', draft: false }], selectedId: 'one' });
    useWorkspaceModeStore.getState().open('map');
  });
  expect(target.textContent).toBe('工作流标签');

  act(() => {
    useWorkspaceModeStore.getState().close();
    useUiStore.getState().activateAiEditor();
  });
  expect(target.textContent).toBe('AI 标签');

  act(() => useUiStore.getState().activateWorkflowDocument());
  expect(target.textContent).toBe('工作流标签');
});
