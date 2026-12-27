import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ExtensionManagerPane } from './ExtensionManagerPane';
import { useExtensionManagement } from './use-extension-manager';
import { useExtensionWorkbench } from './extension-workbench.store';
import { runExtensionCommand } from '@/lib/rpc/extensions';

vi.mock('./use-extension-manager', () => ({ useExtensionManagement: vi.fn() }));
vi.mock('./ExtensionDropZone', () => ({
  ExtensionDropZone: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/lib/rpc/extensions', () => ({
  runExtensionCommand: vi.fn().mockResolvedValue({ result: { ok: true } }),
}));

const extension = {
  id: 'e',
  name: 'Example',
  version: '1.0.0',
  installed: true,
  enabled: true,
  manifestVersion: 2,
  apiVersion: 1,
  engines: { gamepilot: '>=0.2.0' },
  platforms: ['windows-x64'],
  commands: [{ id: 'hello', title: '打招呼' }],
  views: [{ id: 'main', title: '主视图' }],
  runtime: { type: 'python' as const, status: 'inactive' as const },
};

beforeEach(() => {
  useExtensionWorkbench.setState({ panels: [], activeKey: null });
  vi.mocked(runExtensionCommand).mockClear();
  vi.mocked(useExtensionManagement).mockReturnValue({
    extensions: [extension],
    busy: false,
    error: null,
    status: '',
    source: '',
    setSource: vi.fn(),
    manual: false,
    pending: null,
    setPending: vi.fn(),
    removeId: null,
    setRemoveId: vi.fn(),
    registry: [],
    registryLoading: false,
    registryError: '',
    platform: 'windows-x64',
    refresh: vi.fn(),
    refreshRegistry: vi.fn(),
    choose: vi.fn(),
    install: vi.fn(),
    installFromRegistry: vi.fn(),
    rollback: vi.fn(),
    mutate: vi.fn(),
  });
});

it('lists contributed commands/views and runs them', async () => {
  render(<ExtensionManagerPane />);
  expect(screen.getByText('Example')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Example'));
  expect(useExtensionWorkbench.getState().panels[0]).toMatchObject({
    extensionId: 'e',
    panel: { id: 'main', title: '主视图' },
  });
  fireEvent.click(screen.getByRole('button', { name: '管理 Example' }));
  fireEvent.click(screen.getByRole('menuitem', { name: '打招呼' }));
  expect(runExtensionCommand).toHaveBeenCalledWith('e', 'hello');
  expect(await screen.findByText(/已执行/)).toBeInTheDocument();
});

it('renders the store search and installed management menu', () => {
  render(<ExtensionManagerPane />);
  expect(screen.getByPlaceholderText('搜索扩展')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '管理 Example' }));
  expect(screen.getByRole('menuitem', { name: '禁用' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: '卸载' })).toBeInTheDocument();
});
