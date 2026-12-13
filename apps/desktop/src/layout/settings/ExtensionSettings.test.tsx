import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { ExtensionSettings } from './ExtensionSettings';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';
import { useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import { useUiStore } from '@/stores/ui.store';

beforeEach(() => {
  localStorage.clear();
  useExtensionManager.setState({ open: false, side: 'left' });
  useExtensionWorkbench.setState({ panels: [] });
  useUiStore.setState({ settingsOpen: true });
});

it('opens the dockable extension manager and closes settings without adding a tool panel', () => {
  render(<ExtensionSettings />);
  fireEvent.click(screen.getByRole('button', { name: '打开扩展管理' }));
  expect(useExtensionManager.getState()).toMatchObject({ open: true, side: 'left' });
  expect(useUiStore.getState().settingsOpen).toBe(false);
  expect(useExtensionWorkbench.getState().panels).toHaveLength(0);
});

it('keeps the preferred manager side and contains no duplicate management interface', () => {
  useExtensionManager.setState({ side: 'right' });
  render(<ExtensionSettings />);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: '安装 ZIP…' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '禁用' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '卸载' })).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '打开扩展管理' }));
  expect(useExtensionManager.getState()).toMatchObject({ open: true, side: 'right' });
});
