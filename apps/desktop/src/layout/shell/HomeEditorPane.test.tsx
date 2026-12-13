import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { HomeEditorPane } from './HomeEditorPane';
import { useUiStore } from '@/stores/ui.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useMapDocumentsStore as mapStore } from '@/stores/map-documents.store';
import { useTargetFollowProjectStore as targetStore } from '@/stores/target-follow-project.store';
import { useTrainingProjectSelectionStore as training } from '@/layout/training/training-project-selection.store';
vi.mock('../training/ModelTrainingDialog', () => ({ ModelTrainingDialog: ({ embedded, deviceId, datasetId }: { embedded?: boolean; deviceId: string; datasetId?: string }) => <div data-testid="training-editor" data-embedded={String(embedded)} data-device={deviceId}><input aria-label={`Training draft ${datasetId}`} /></div> }));
vi.mock('../map/MapWorkspace', () => ({ MapWorkspace: ({ documentId, mapId }: { documentId: string; mapId: string | null }) => <div data-testid="map-editor" data-map={String(mapId)}><input aria-label={`Map draft ${documentId}`} /></div> }));
vi.mock('../target-follow/TargetFollowWorkspace', () => ({ TargetFollowWorkspace: ({ projectId }: { projectId: string }) => <div data-testid="target-follow-editor"><input aria-label={`Target draft ${projectId}`} /></div> }));
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';

vi.mock('@/layout/graph-pane/GraphPane', () => ({
  GraphPane: ({ detachedRunLog }: { detachedRunLog?: boolean }) => (
    <div data-testid="graph-pane" data-detached={String(detachedRunLog)}>
      <input aria-label="Graph draft" />
    </div>
  ),
}));
vi.mock('@/layout/ai/AiDocumentPane', () => ({
  AiDocumentPane: ({ label, active }: { deviceId: string; label: string | null; active: boolean }) => (
    <div data-testid={`ai-${label ?? 'new'}`} data-active={String(active)}>
      <input aria-label={`Draft ${label ?? 'new'}`} />
    </div>
  ),
}));

beforeEach(() => {
  mapStore.setState({ documents: [], selectedId: null });
  targetStore.setState({ documents: [], projectId: 'default' });
  training.setState({ documents: [], selectedId: null });
  useWorkspaceModeStore.setState({ mode: null });
  useDeviceStore.setState({ activeId: 'dev-1' });
  useSessionStore.setState({ currentWorkflow: null });
  useUiStore.setState({ aiEditor: null, aiEditorTabs: [], aiEditorActive: false });
});

it('opens project editors only in the central slot and preserves the workflow draft', async () => {
  render(<HomeEditorPane />);
  fireEvent.change(screen.getByLabelText('Graph draft'), { target: { value: 'retained' } });
  act(() => { training.setState({ documents: [{ id: 'one', name: '项目一' }], selectedId: 'one' }); useWorkspaceModeStore.getState().open('training'); });
  expect(await screen.findByTestId('training-editor')).toHaveAttribute('data-embedded', 'true');
  expect(screen.getByTestId('training-editor')).toHaveAttribute('data-device', 'dev-1');
  expect(screen.getByTestId('graph-pane').parentElement).toHaveClass('hidden');
  act(() => { mapStore.setState({ documents: [{ id: 'm0', name: '蒙德', projectId: 'default', draft: false }], selectedId: 'm0' }); useWorkspaceModeStore.getState().open('map'); });
  expect(await screen.findByTestId('map-editor')).toBeInTheDocument();
  expect(screen.getByTestId('training-editor').parentElement).toHaveClass('hidden');
  const map = screen.getByTestId('map-editor');
  act(() => useWorkspaceModeStore.getState().close());
  expect(map.parentElement).toHaveClass('hidden');
  act(() => { mapStore.setState({ documents: [{ id: 'm0', name: '蒙德', projectId: 'default', draft: false }], selectedId: 'm0' }); useWorkspaceModeStore.getState().open('map'); });
  expect(screen.getByTestId('map-editor')).toBe(map);
  act(() => useWorkspaceModeStore.getState().close());
  expect(screen.getByLabelText('Graph draft')).toHaveValue('retained');
  expect(screen.getByTestId('graph-pane').parentElement).not.toHaveClass('hidden');
});

it('retains separate project editor drafts while switching named training documents', async () => {
  training.setState({ documents: [{ id: 'one', name: '项目一' }, { id: 'two', name: '项目二' }], selectedId: 'one' });
  useWorkspaceModeStore.getState().open('training');
  render(<HomeEditorPane />);
  fireEvent.change(await screen.findByLabelText('Training draft one'), { target: { value: 'first frame edits' } });
  const first = screen.getByLabelText('Training draft one');
  act(() => training.setState({ selectedId: 'two' }));
  expect(screen.getByTestId('training-document-one')).toHaveClass('hidden');
  fireEvent.change(screen.getByLabelText('Training draft two'), { target: { value: 'second edits' } });
  act(() => training.setState({ selectedId: 'one' }));
  expect(screen.getByLabelText('Training draft one')).toBe(first);
  expect(first).toHaveValue('first frame edits');
  expect(screen.getByLabelText('Training draft two')).toHaveValue('second edits');
  expect(screen.getByTestId('training-document-two')).toHaveClass('hidden');
});

it('keeps map project drafts independent and mounted across tab switches', async () => {
  mapStore.setState({ documents: [{ id: 'one', name: '地图甲', projectId: 'default', draft: false }, { id: 'two', name: '地图乙', projectId: 'default', draft: true }], selectedId: 'one' });
  useWorkspaceModeStore.getState().open('map');
  render(<HomeEditorPane />);
  const first = await screen.findByLabelText('Map draft one');
  fireEvent.change(first, { target: { value: 'route one' } });
  act(() => mapStore.setState({ selectedId: 'two' }));
  fireEvent.change(screen.getByLabelText('Map draft two'), { target: { value: 'route two' } });
  expect(screen.getByTestId('map-document-one')).toHaveClass('hidden');
  act(() => mapStore.setState({ selectedId: 'one' }));
  expect(screen.getByLabelText('Map draft one')).toBe(first);
  expect(first).toHaveValue('route one');
  expect(screen.getByLabelText('Map draft two')).toHaveValue('route two');
  expect(screen.getByTestId('map-document-two')).toHaveClass('hidden');
});

it('keeps map and target-follow documents as separate families, each mounted only in its own mode', async () => {
  mapStore.setState({ documents: [{ id: 'demo', name: 'demo', projectId: 'default', draft: false }], selectedId: 'demo' });
  targetStore.setState({ documents: [{ id: 'demo', name: 'demo' }], projectId: 'demo' });
  useWorkspaceModeStore.getState().open('target-follow');
  render(<HomeEditorPane />);
  const target = await screen.findByTestId('target-follow-editor');
  fireEvent.change(screen.getByLabelText('Target draft demo'), { target: { value: 'follow edits' } });
  expect(screen.getByTestId('target-follow-document-demo')).not.toHaveClass('hidden');
  expect(screen.getByTestId('map-document-demo')).toHaveClass('hidden');
  act(() => useWorkspaceModeStore.getState().open('map'));
  expect(screen.getByTestId('map-document-demo')).not.toHaveClass('hidden');
  expect(screen.getByTestId('target-follow-document-demo')).toHaveClass('hidden');
  act(() => useWorkspaceModeStore.getState().open('target-follow'));
  expect(screen.getByTestId('target-follow-editor')).toBe(target);
  expect(screen.getByLabelText('Target draft demo')).toHaveValue('follow edits');
});

it('keeps workflow and AI document instances mounted across document selection', () => {
  render(<HomeEditorPane />);
  fireEvent.change(screen.getByLabelText('Graph draft'), { target: { value: 'graph draft' } });
  expect(screen.getByTestId('graph-pane')).toHaveAttribute('data-detached', 'true');
  act(() => useUiStore.getState().openAiEditor('dev-1', 'detector', ''));
  expect(screen.getByTestId('graph-pane').parentElement).toHaveClass('hidden');
  expect(screen.getByTestId('ai-detector')).toHaveAttribute('data-active', 'true');
  fireEvent.change(screen.getByLabelText('Draft detector'), { target: { value: 'unsaved AI draft' } });
  act(() => useUiStore.getState().activateWorkflowDocument());
  expect(screen.getByTestId('graph-pane').parentElement).not.toHaveClass('hidden');
  expect(screen.getByLabelText('Graph draft')).toHaveValue('graph draft');
  expect(screen.getByTestId('ai-detector').parentElement).toHaveClass('hidden');
  expect(screen.getByTestId('ai-detector')).toHaveAttribute('data-active', 'false');
  act(() => useUiStore.getState().activateAiEditor());
  expect(screen.getByLabelText('Draft detector')).toHaveValue('unsaved AI draft');
  expect(screen.getByTestId('graph-pane')).toBeInTheDocument();
});

it('keeps independent new and existing AI document drafts and honors explicit close', () => {
  render(<HomeEditorPane />);
  act(() => useUiStore.getState().openAiEditor('dev-1', null, ''));
  fireEvent.change(screen.getByLabelText('Draft new'), { target: { value: 'new draft' } });
  act(() => useUiStore.getState().openAiEditor('dev-1', 'detector', ''));
  expect(screen.getByTestId('ai-new').parentElement).toHaveClass('hidden');
  expect(screen.getAllByTestId('ai-document-slot')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Draft detector'), { target: { value: 'existing draft' } });
  act(() => useUiStore.getState().openAiEditor('dev-1', null, ''));
  expect(screen.getByLabelText('Draft new')).toHaveValue('new draft');
  expect(screen.getByLabelText('Draft detector')).toHaveValue('existing draft');
  act(() => useUiStore.getState().closeAiEditor());
  expect(screen.queryByTestId('ai-new')).not.toBeInTheDocument();
  expect(screen.getByTestId('ai-detector')).toBeInTheDocument();
});

it('separates AI new documents by workflow and falls back without changing pane preferences', () => {
  const workflow = (root: string) => ({
    root,
    graphPath: `${root}/graph.json`,
    nodes: 0,
    edges: 0,
    recognizers: 0,
    templates: 0,
  });
  useSessionStore.setState({ currentWorkflow: workflow('/project/one') });
  useUiStore.setState({ leftPaneOpen: false, rightPaneOpen: false });
  render(<HomeEditorPane />);
  act(() => useUiStore.getState().openAiEditor('dev-1', null, '/project/one'));
  expect(screen.getAllByTestId('ai-document-slot')).toHaveLength(1);
  act(() => useSessionStore.setState({ currentWorkflow: workflow('/project/two') }));
  expect(screen.queryAllByTestId('ai-document-slot')).toHaveLength(0);
  expect(screen.getByTestId('graph-pane').parentElement).not.toHaveClass('hidden');
  expect(useUiStore.getState().aiEditorActive).toBe(true);
  act(() => useUiStore.getState().openAiEditor('dev-1', null, '/project/two'));
  expect(screen.getAllByTestId('ai-document-slot')).toHaveLength(1);
  expect(useUiStore.getState().aiEditorTabs).toHaveLength(2);
  expect(useUiStore.getState()).toMatchObject({ leftPaneOpen: false, rightPaneOpen: false });
});

it('falls back to workflow for stale selection and closes documents from the previous device', () => {
  useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'stale', root: '' }, aiEditorActive: true });
  render(<HomeEditorPane />);
  expect(screen.getByTestId('graph-pane').parentElement).not.toHaveClass('hidden');
  act(() => useUiStore.getState().openAiEditor('dev-1', 'detector', ''));
  act(() => useDeviceStore.setState({ activeId: 'dev-2' }));
  expect(screen.queryByTestId('ai-detector')).not.toBeInTheDocument();
  expect(useUiStore.getState().aiEditorTabs).toHaveLength(0);
  expect(screen.getByTestId('graph-pane').parentElement).not.toHaveClass('hidden');
});
