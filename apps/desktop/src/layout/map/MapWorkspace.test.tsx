import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MapWorkspace } from './MapWorkspace';
import { LOADED, nav, perception, SUMMARY } from './map-workspace.test-fixtures';
import { clickMap, mapReady, openDocument, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 结构', () => {
  it('只有「地图」「路点与路线」两块停靠面板，没有顶栏', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const root = screen.getByTestId('map-workspace');
    expect(root).toHaveAttribute('id', 'map-workspace');
    expect(root).toHaveAccessibleName('地图工作区');
    const main = screen.getByTestId('map-main-surface');
    expect(root).toContainElement(main);

    expect(root.querySelector('header')).toBeNull();
    expect(screen.queryByRole('combobox', { name: '当前地图选择' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('当前地图', { selector: 'div' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建地图' })).not.toBeInTheDocument();
    expect(root.firstElementChild).toBe(main.parentElement);

    expect(within(main).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['地图', '路点与路线']);
    expect(within(main).getByRole('tab', { name: '路点与路线' })).toHaveAttribute('draggable', 'false');
    expect(main.querySelectorAll('.dv-sash').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('navigation-map').closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'map');
    const sidebar = screen.getByRole('complementary', { name: '当前步骤工作面' });
    expect(sidebar.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'properties');
    expect(main).toContainElement(sidebar);
    expect(sidebar).toHaveClass('bg-canvas');
    expect(screen.getByText('路点属性', { selector: 'summary' })).toHaveClass('h-5', 'bg-raised');

    const map = within(main).getByTestId('navigation-map');
    expect(within(main).getByRole('complementary', { name: '工具' })).toBeVisible();
    expect(within(main).getByRole('button', { name: '编辑通行区域' })).toBeVisible();
    expect(within(main).getByRole('button', { name: '配置朝向感知' })).toBeVisible();
    expect(within(main).getByRole('button', { name: '录制地图' })).toBeVisible();
    expect(within(main).getByLabelText('地图底栏')).toHaveClass('absolute', 'pointer-events-none');
    expect(map).toBeVisible();
    expect(screen.queryByText('2D')).not.toBeInTheDocument();
  });

  it('不再带项目头、设备画面、任务标签、退出入口与固定布局选择', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    for (const name of ['路线寻路', '目标跟随', '设备画面', '路线配置', '导航']) expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument();
    for (const name of ['地图项目', '视图布局']) expect(screen.queryByRole('combobox', { name })).not.toBeInTheDocument();
    for (const name of ['返回工作流', '关闭', '设备画面', '地图画布']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.queryByTestId('navigation-screen-pane')).not.toBeInTheDocument();
    expect(screen.queryByTestId('navigation-task-column')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '路线主画面' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '退出采集确认' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '地图工作区' })).not.toBeInTheDocument();
  });

  it('移除小地图定位与比例校准入口，没有自动行走，朝向感知独立可开', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    for (const name of ['框选寻路小地图', '测试定位（不移动）', '实时定位（不移动）', '校准比例', '开始寻路', '停止寻路']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('地图像素 / 小地图像素')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '行走属性' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑通行区域' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '配置朝向感知' }));
    expect(await screen.findByRole('button', { name: '设置角色箭头' })).toBeVisible();
    expect(nav.pose).not.toHaveBeenCalled();
  });

  it('只加载文档对应的这一张地图，无需选择', async () => {
    nav.list.mockResolvedValue({ maps: [{ ...SUMMARY, id: 'm0', name: '更早的地图' }, SUMMARY] });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(nav.list).toHaveBeenCalledWith('default');
    expect(nav.load).toHaveBeenCalledTimes(1);
    expect(nav.load).toHaveBeenCalledWith('m1');
    expect(screen.getByRole('img', { name: '导航地图' })).toHaveAttribute('src', LOADED.preview);
  });

  it('忽略保存过的标签布局：即使被标成已关闭也加载这一张', async () => {
    localStorage.setItem('gamepilot.navigation.tabs.v1.default', JSON.stringify({ closed: ['m1'], active: 'm2' }));
    nav.list.mockResolvedValue({ maps: [{ ...SUMMARY, id: 'm2', name: '璃月' }, SUMMARY] });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(nav.load).not.toHaveBeenCalledWith('m2');
  });
});

describe('地图工作区 · 地图不存在', () => {
  it('列表里没有这张地图：显示「地图不存在」，不加载也不进入编辑', async () => {
    render(<MapWorkspace documentId="gone" mapId="gone" />);
    expect(await screen.findByText('地图不存在')).toBeVisible();
    expect(nav.list).toHaveBeenCalledWith('default');
    expect(nav.load).not.toHaveBeenCalled();
    expect(screen.queryByTestId('navigation-map')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '新建地图' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑通行区域' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '配置朝向感知' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('complementary', { name: '工具' })).getByRole('button', { name: '路点' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '关闭错误' }));
    expect(screen.queryByText('地图不存在')).not.toBeInTheDocument();
  });

  it('地图库里没有任何地图时同样报「地图不存在」', async () => {
    nav.list.mockResolvedValue({ maps: [] });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    expect(await screen.findByText('地图不存在')).toBeVisible();
    expect(nav.load).not.toHaveBeenCalled();
    expect(perception.load).not.toHaveBeenCalled();
  });
});

describe('地图工作区 · 保存与卸载', () => {
  it('待保存的修改写盘失败时显示错误，可关闭，不删除数据', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    nav.save.mockRejectedValueOnce(new Error('保存失败'));
    clickMap();
    expect(await screen.findByText('保存失败', undefined, { timeout: 2000 })).toBeVisible();
    expect(nav.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '关闭错误' }));
    expect(screen.queryByText('保存失败')).not.toBeInTheDocument();
  });

  it('已存地图没有删除或关闭入口，卸载也不删除', async () => {
    openDocument();
    const view = render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.queryByRole('button', { name: '删除地图' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭地图 蒙德' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '截图' }));
    expect(screen.getByRole('region', { name: '地图创建工具' })).toBeVisible();
    view.unmount();
    expect(nav.remove).not.toHaveBeenCalled();
  });
});
