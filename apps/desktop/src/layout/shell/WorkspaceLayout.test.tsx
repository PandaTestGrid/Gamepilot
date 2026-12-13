import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { WorkspaceLayout } from './WorkspaceLayout';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
vi.mock('@/features/graph/flow/flow-module-pointer-drag', () => ({
  FlowModulePointerDragProvider: ({ children }: { children: ReactNode }) => <div data-testid="flow-drag-provider">{children}</div>,
}));
vi.mock('./HomeDockWorkspace', () => ({
  HomeDockWorkspace: () => <div data-testid="home-workspace"><input aria-label="Home draft" /><div data-testid="main-screen" /></div>,
}));
it('keeps the main layout and its single device viewport mounted across project modes', () => {
  render(<WorkspaceLayout />);
  fireEvent.change(screen.getByLabelText('Home draft'), { target: { value: 'draft' } });
  for (const mode of ['training', 'target-follow', 'map'] as const) {
    act(() => useWorkspaceModeStore.getState().open(mode));
    expect(screen.getByLabelText('Home draft')).toHaveValue('draft');
    expect(screen.getAllByTestId('main-screen')).toHaveLength(1);
    expect(screen.getByTestId('home-workspace').parentElement).not.toHaveClass('hidden');
  }
  act(() => useWorkspaceModeStore.getState().close());
  expect(screen.getAllByTestId('flow-drag-provider')).toHaveLength(1);
});
