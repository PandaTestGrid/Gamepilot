import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GraphPane } from './GraphPane';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';

vi.mock('@/features/graph/flow/FlowGlobalSettingsDrawer', () => ({ FlowGlobalSettingsDrawer: () => null }));
vi.mock('@/features/graph/flow/WorkflowWorkspace', () => ({ WorkflowWorkspace: () => null }));
vi.mock('@/features/graph/GraphStartPage', () => ({ GraphStartPage: () => null }));
vi.mock('@/features/graph/GraphTabs', () => ({ GraphTabs: () => null }));
vi.mock('@/features/graph/GraphToolbar', () => ({ GraphToolbar: () => null }));
vi.mock('@/features/jev/JevPanel', () => ({ JevPanel: () => null }));
vi.mock('@/features/policy/PolicyPanel', () => ({ PolicyPanel: () => null }));
vi.mock('@/layout/run/FlowRunLogPanel', () => ({ FlowRunLogPanel: () => null }));
vi.mock('@/layout/run/WorkflowRunControl', () => ({ WorkflowRunControl: () => null }));
vi.mock('@/layout/run/WorkflowToolbarActions', () => ({ WorkflowToolbarActions: () => null }));

afterEach(() => {
  useMapDocumentsStore.setState({ documents: [], selectedId: null });
  useTargetFollowProjectStore.setState({ documents: [], projectId: 'default' });
});

// Opening a project document used to change the number of hooks GraphPane ran, which crashed React.
it('keeps rendering while map and target-follow documents open and close', () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  render(<GraphPane />);
  act(() => useMapDocumentsStore.setState({ documents: [{ id: 'a', name: '甲', projectId: 'default', draft: false }] }));
  act(() => useTargetFollowProjectStore.setState({ documents: [{ id: 'a', name: '甲' }] }));
  act(() => useMapDocumentsStore.setState({ documents: [] }));
  act(() => useTargetFollowProjectStore.setState({ documents: [] }));
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});
