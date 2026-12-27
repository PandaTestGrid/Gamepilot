import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { RightSidebar } from './RightSidebar';
import { DEFAULT_SIDEBAR_ORDER, SIDEBAR_ORDER_STORAGE_KEY, useSidebarViewStore } from '@/stores/sidebar-view.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';
vi.mock('@/features/library/WorkspaceLibraryPane', () => ({ WorkspaceLibraryPane: () => <div>工作流列表</div> }));
vi.mock('@/features/extensions/ExtensionManagerPane', () => ({ ExtensionManagerPane: () => <div>扩展列表</div> }));
vi.mock('../training/TrainingProjectList', () => ({ TrainingProjectList: () => <div>训练项目列表</div> }));
vi.mock('../target-follow/TargetFollowProjectList', () => ({ TargetFollowProjectList: () => <div>目标跟随项目列表</div> }));
vi.mock('../map/MapList', () => ({ MapList: () => <div>地图列表</div> }));
vi.mock('./ContentBrowserPane', () => ({ ContentBrowserPane: () => <div>素材网格</div> }));
beforeEach(() => { window.localStorage.clear(); useSidebarViewStore.setState({ view: 'workspace', order: [...DEFAULT_SIDEBAR_ORDER] }); useWorkspaceModeStore.setState({ mode: null }); useExtensionManager.getState().hide(); });
it('overlays the expanded picker without consuming content space and dismisses it', () => {
  render(<RightSidebar />);
  const panel = screen.getByRole('tabpanel');
  fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
  expect(document.getElementById('right-panel-list')).toHaveClass('absolute', 'top-9', 'z-50');
  expect(screen.getByRole('tabpanel')).toBe(panel);
  expect(screen.getByRole('button', { name: '工作区' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.getElementById('right-panel-list')).toBeNull();
  expect(screen.getByRole('button', { name: '展开面板列表' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
  fireEvent.pointerDown(panel);
  expect(document.getElementById('right-panel-list')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
  fireEvent.click(screen.getByRole('button', { name: '扩展' }));
  expect(document.getElementById('right-panel-list')).toBeNull();
  expect(screen.getByRole('tab', { name: '扩展' })).toHaveAttribute('aria-selected', 'true');
});

it('switches sidebar lists without selecting or closing central documents', async () => {
  render(<RightSidebar />);
  const training = screen.getByRole('tab', { name: '模型训练' });
  expect(training).toHaveAttribute('title', '模型训练');
  expect(training.textContent).toBe('');
  fireEvent.click(training);
  expect(await screen.findByText('训练项目列表')).toBeInTheDocument();
  expect(useWorkspaceModeStore.getState().mode).toBeNull();
  act(() => useWorkspaceModeStore.getState().open('training'));
  fireEvent.keyDown(training, { key: 'ArrowRight' });
  expect(await screen.findByText('目标跟随项目列表')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '目标跟随' })).toHaveFocus();
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
  fireEvent.keyDown(screen.getByRole('tab', { name: '目标跟随' }), { key: 'ArrowRight' });
  expect(await screen.findByText('地图列表')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '地图' })).toHaveFocus();
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
  fireEvent.keyDown(screen.getByRole('tab', { name: '地图' }), { key: 'ArrowRight' });
  expect(await screen.findByText('工作流列表')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '工作区' })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole('tab', { name: '工作区' }), { key: 'ArrowRight' });
  expect(await screen.findByText('素材网格')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '素材' })).toHaveFocus();
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
  fireEvent.click(screen.getByRole('tab', { name: '扩展' }));
  expect(screen.getByText('扩展列表')).toBeInTheDocument();
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
  fireEvent.click(screen.getByRole('tab', { name: '工作区' }));
  expect(useWorkspaceModeStore.getState().mode).toBe('training');
  expect(screen.getByText('工作流列表')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: '工作区' })).toHaveAttribute('aria-selected', 'true');
});

it('右栏图标栏包含素材页签，展开列表也能切到素材', async () => {
  render(<RightSidebar />);
  const materials = screen.getByRole('tab', { name: '素材' });
  expect(materials).toHaveAttribute('title', '素材');
  expect(materials.textContent).toBe('');
  expect(materials).toHaveAttribute('aria-selected', 'false');
  fireEvent.click(materials);
  expect(await screen.findByText('素材网格')).toBeInTheDocument();
  expect(materials).toHaveAttribute('aria-selected', 'true');

  fireEvent.click(screen.getByRole('tab', { name: '工作区' }));
  expect(screen.getByText('工作流列表')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
  fireEvent.click(screen.getByRole('button', { name: '素材' }));
  expect(await screen.findByText('素材网格')).toBeInTheDocument();
  expect(document.getElementById('right-panel-list')).toBeNull();
});

it('默认顺序素材排第二；展开列表与图标栏顺序一致', () => {
  render(<RightSidebar />);
  const labels = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'));
  expect(labels()).toEqual(['工作区', '素材', '扩展', '模型训练', '目标跟随', '地图']);

  fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
  const rows = [...document.querySelectorAll('#right-panel-list button')].map((row) => row.textContent?.trim());
  expect(rows).toEqual(['工作区', '素材', '扩展', '模型训练', '目标跟随', '地图']);
});

it('展开列表可拖动排序：图标栏同步新顺序并写入本地存储', () => {
  render(<RightSidebar />);
  fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
  const list = document.getElementById('right-panel-list')!;
  const mockRowRects = (): void => {
    [...list.querySelectorAll('button')].forEach((row, index) => {
      row.getBoundingClientRect = () => ({
        left: 0,
        right: 200,
        top: index * 32,
        bottom: index * 32 + 32,
        width: 200,
        height: 32,
        x: 0,
        y: index * 32,
        toJSON: () => ({}),
      });
    });
  };
  mockRowRects();
  const materialsRow = screen.getByRole('button', { name: '素材' });
  const mapRow = screen.getByRole('button', { name: '地图' });
  // 素材在第 2 行（y 32..64），地图在第 6 行（y 160..192），落在其下半区 → 移到地图后面。
  fireEvent.pointerDown(materialsRow, { button: 0, clientX: 100, clientY: 48 });
  fireEvent.pointerMove(window, { clientX: 100, clientY: 60 });
  fireEvent.pointerMove(window, { clientX: 100, clientY: 188 });
  expect(materialsRow).toHaveClass('cursor-grabbing');
  expect(mapRow.style.boxShadow).toContain('inset 0 -2px');
  fireEvent.pointerUp(window, { clientX: 100, clientY: 188 });

  const moved = ['workspace', 'extensions', 'training', 'target-follow', 'map', 'materials'];
  expect(useSidebarViewStore.getState().order).toEqual(moved);
  expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([
    '工作区',
    '扩展',
    '模型训练',
    '目标跟随',
    '地图',
    '素材',
  ]);
  expect([...list.querySelectorAll('button')].map((row) => row.textContent?.trim())).toEqual([
    '工作区',
    '扩展',
    '模型训练',
    '目标跟随',
    '地图',
    '素材',
  ]);
  expect(JSON.parse(window.localStorage.getItem(SIDEBAR_ORDER_STORAGE_KEY) ?? 'null')).toEqual(moved);
  expect(useSidebarViewStore.getState().view).toBe('workspace');
});
