import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NavProjectList } from './NavProjectList';
import { LIST_ROW } from '@/features/library/workspace/constants';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/rpc/nav-project', () => ({ listNavProjects: api.list, createNavProject: api.create }));

describe.each([
  ['目标跟随', 'target-follow', useTargetFollowProjectStore],
] as const)('%s项目列表', (title, kind, store) => {
  const noun = `${title}项目`;
  beforeEach(() => {
    vi.resetAllMocks();
    store.setState(store.getInitialState());
    api.list.mockResolvedValue({ projects: [{ id: 'default', name: '默认项目' }, { id: 'game', name: '烟云' }] });
    api.create.mockResolvedValue({ project: { id: 'new', name: '新游戏' } });
  });
  it('opens multiple named project documents from the sidebar without replacing prior editors', async () => {
    render(<NavProjectList store={store} kind={kind} title={title} />);
    fireEvent.click(await screen.findByRole('button', { name: '烟云' }));
    fireEvent.click(screen.getByRole('button', { name: '默认项目' }));
    fireEvent.click(screen.getByRole('button', { name: '烟云' }));
    await waitFor(() => expect(store.getState().documents).toEqual([{ id: 'game', name: '烟云' }, { id: 'default', name: '默认项目' }]));
    expect(store.getState().projectId).toBe('game');
  });
  it('marks the open project and names its controls after the workspace', async () => {
    const onSelect = vi.fn();
    render(<NavProjectList store={store} kind={kind} title={title} onSelect={onSelect} />);
    expect(screen.getByRole('region', { name: noun })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `刷新${noun}` })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '烟云' }));
    await waitFor(() => expect(store.getState().projectId).toBe('game'));
    expect(onSelect).toHaveBeenCalledWith('game');
    const row = screen.getByRole('button', { name: '烟云' });
    expect(row).toHaveAttribute('aria-current', 'page');
    expect(row).toHaveClass(...LIST_ROW.split(' '));
    expect(row).toHaveClass('bg-active', 'text-dim');
    expect(row).not.toHaveClass('text-brand');
    expect(row.querySelector('svg')).toHaveClass('text-brand');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
  it('creates a project once then opens it', async () => {
    const onSelect = vi.fn();
    render(<NavProjectList store={store} kind={kind} title={title} onSelect={onSelect} />);
    await screen.findByRole('button', { name: '烟云' });
    fireEvent.click(screen.getByRole('button', { name: `新建${noun}` }));
    fireEvent.change(screen.getByRole('textbox', { name: '项目名称' }), { target: { value: ' 新游戏 ' } });
    fireEvent.click(screen.getByRole('button', { name: '确认新建' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('new'));
    expect(api.create).toHaveBeenCalledExactlyOnceWith('新游戏', kind);
    expect(store.getState().documents.map(item => item.id)).toContain('new');
  });
  it('lists only its own registry', async () => {
    render(<NavProjectList store={store} kind={kind} title={title} />);
    await screen.findByRole('button', { name: '烟云' });
    expect(api.list).toHaveBeenCalledWith(kind);
  });
  it('shows list errors and keeps the sidebar usable', async () => {
    api.list.mockRejectedValue(new Error('引擎未就绪'));
    render(<NavProjectList store={store} kind={kind} title={title} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('引擎未就绪');
  });
});
