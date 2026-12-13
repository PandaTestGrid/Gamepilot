import { fireEvent, render, screen, within } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { WorkspaceChrome } from './WorkspaceChrome';
import type { WorkspacePanelModel } from './use-workspace-panel';

const chrome = vi.hoisted(() => ({ docked: true, target: null as HTMLElement | null }));
vi.mock('@/layout/docking/DockPanelChrome', () => ({
  DockPanelHeader: ({ children }: { children: ReactNode }) => chrome.docked && chrome.target ? createPortal(children, chrome.target) : children,
}));

const beginAdd = vi.fn();

function Fixture({ busy = false }: { busy?: boolean }) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [confirming, setConfirming] = useState('delete:/workspace');
  const panel: WorkspacePanelModel = {
    workspaces: [], workflows: [], busy, dropping: false, query, searchOpen, settingsOpen,
    addStep: 'closed', dir: '', dirProblem: '', sessionIn: '', renamingWs: '', confirming,
    collapsed: new Set(), current: '', currentName: '', rows: [], emptyRegion: true,
    workflowsFor: () => [], setQuery, setSearchOpen, setSettingsOpen, setConfirming,
    setAddStep: vi.fn(), setDir: vi.fn(), setSessionIn: vi.fn(), setRenamingWs: vi.fn(),
    setCollapsed: vi.fn(), addDirectory: () => Promise.resolve(true), beginAdd,
    beginSession: () => Promise.resolve(undefined), submitSession: vi.fn(), remove: () => Promise.resolve(undefined),
    toggle: vi.fn(), openWorkspace: vi.fn(), openWorkflow: () => Promise.resolve(undefined),
    ensureCurrentWorkspace: () => Promise.resolve(true), refreshAll: vi.fn(), renameWorkspace: vi.fn(),
  };
  return <div data-testid="workspace-body"><WorkspaceChrome panel={panel} /><output data-testid="confirming">{confirming}</output></div>;
}

beforeEach(() => {
  chrome.docked = true;
  chrome.target = document.createElement('div');
  chrome.target.setAttribute('data-testid', 'dock-header-host');
  document.body.appendChild(chrome.target);
  beginAdd.mockReset();
});
afterEach(() => {
  chrome.target?.remove();
  chrome.target = null;
});

it('moves the entire original header into the native drag tab without restyling or duplicate titles', () => {
  render(<Fixture />);
  const body = screen.getByTestId('workspace-body');
  const host = within(chrome.target!);
  const title = host.getByText('工作区', { exact: true });
  expect(screen.getAllByText('工作区', { exact: true })).toHaveLength(1);
  expect(title.parentElement).toHaveClass('@container', 'flex', 'h-7', 'shrink-0', 'items-center', 'gap-1', 'overflow-hidden', 'border-b', 'border-line', 'px-2');
  expect(within(body).queryByText('工作区', { exact: true })).not.toBeInTheDocument();
  expect(within(body).queryByRole('button')).not.toBeInTheDocument();
  expect(host.getByTitle('搜索工作区与工作流（⌘F）')).toBeInTheDocument();
  expect(host.getByTitle('工作区设置（路径、重命名、刷新列表）')).toBeInTheDocument();
  fireEvent.click(host.getByTestId('workspace-add'));
  expect(beginAdd).toHaveBeenCalledOnce();
  expect(host.getAllByRole('button')).toHaveLength(3);
});

it('keeps search and settings content in the panel body while dock-header actions remain functional', () => {
  render(<Fixture />);
  const host = within(chrome.target!);
  const body = within(screen.getByTestId('workspace-body'));
  fireEvent.click(host.getByTitle('搜索工作区与工作流（⌘F）'));
  const search = body.getByPlaceholderText('搜索工作区 / 工作流');
  fireEvent.change(search, { target: { value: 'workflow' } });
  expect(search).toHaveValue('workflow');
  expect(host.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(host.getByTitle('工作区设置（路径、重命名、刷新列表）'));
  expect(body.getByText('还没有当前工作区')).toBeInTheDocument();
  expect(body.getByTestId('confirming')).toBeEmptyDOMElement();
  fireEvent.click(host.getByTitle('搜索工作区与工作流（⌘F）'));
  expect(body.queryByPlaceholderText('搜索工作区 / 工作流')).not.toBeInTheDocument();
  expect(host.getAllByRole('button')).toHaveLength(3);
});

it('preserves disabled add state when the toolbar is portaled', () => {
  render(<Fixture busy />);
  const add = within(chrome.target!).getByTestId('workspace-add');
  expect(add).toBeDisabled();
  fireEvent.click(add);
  expect(beginAdd).not.toHaveBeenCalled();
});

it('retains its own title and local toolbar outside a dock context', () => {
  chrome.docked = false;
  render(<Fixture />);
  const body = within(screen.getByTestId('workspace-body'));
  expect(body.getByText('工作区', { exact: true })).toBeInTheDocument();
  expect(body.getAllByRole('button')).toHaveLength(3);
  expect(chrome.target).toBeEmptyDOMElement();
});
