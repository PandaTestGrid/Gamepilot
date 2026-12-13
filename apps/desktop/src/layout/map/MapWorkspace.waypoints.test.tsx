import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MapWorkspace } from './MapWorkspace';
import { LOADED, MAP, nav, PROCESSING } from './map-workspace.test-fixtures';
import { clickMap, mapReady, openPreparation, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

const TWO_POINTS = [{ id: 'a', name: '起点', x: 1, y: 1 }, { id: 'b', name: '终点', x: 9, y: 9 }];

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 右栏「路点与路线」', () => {
  it('右栏只有路点面板，滚动区内不含采集、朝向或处理面板', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const sidebar = screen.getByRole('complementary', { name: '当前步骤工作面' });
    const scroll = screen.getByTestId('map-sidebar-scroll');
    expect(sidebar).toContainElement(scroll);
    expect(scroll).toHaveClass('overflow-y-auto');
    expect([...sidebar.querySelectorAll('[data-panel]')].map(panel => panel.getAttribute('data-panel'))).toEqual(['路点']);
    expect(sidebar.querySelector('[data-panel="采集"]')).toBeNull();
    expect(screen.queryByRole('region', { name: '朝向感知配置' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '采集属性' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('navigation-processing')).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '配置朝向感知' })).not.toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: '录制地图' })).not.toBeInTheDocument();
    const panel = sidebar.querySelector('[data-panel="路点"]')!;
    expect(panel).not.toHaveClass('rounded-sm');
    expect(panel).not.toHaveClass('border');
    expect(within(sidebar).getByRole('region', { name: '路点属性' })).toBeVisible();
  });

  it('路点属性折叠时不占位，点「路点」工具展开且高度受限', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await screen.findByTestId('navigation-map');
    const runtime = screen.getByRole('button', { name: '配置朝向感知' });
    expect(screen.getByRole('button', { name: '规划路线' })).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'waypoint');
    expect(screen.getByRole('button', { name: '规划路线' })).toBeVisible();
    expect(runtime).toBeVisible();
    expect(screen.getByTestId('navigation-waypoints').closest('[data-panel="路点"]')).toHaveClass('max-h-72', 'overflow-y-auto');
    fireEvent.click(screen.getByText('路点属性', { selector: 'summary' }));
    expect(screen.getByRole('button', { name: '规划路线' })).not.toBeVisible();
    expect(runtime).toBeVisible();
  });

  it('右栏按钮切换路点工具；没有路点时不铺空列表提示', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await screen.findByTestId('navigation-map');
    fireEvent.click(screen.getByText('路点属性', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('button', { name: '添加路点' }));
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'waypoint');
    fireEvent.click(screen.getByRole('button', { name: '选择路点' }));
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'select');
    expect(within(screen.getByTestId('navigation-waypoints')).queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByText(/还没有路点|暂无路点|0 个/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('安全边距')).toHaveValue(0);
    expect(screen.getByLabelText('寻路网格')).toHaveValue(1);
  });

  it('点「路点」后在地图上单击就加一个路点，并防抖保存', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await user.click(screen.getByRole('button', { name: '路点' }));
    clickMap();
    expect(await screen.findByRole('textbox', { name: '路点名称 1' })).toHaveValue('路点 1');
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'waypoint');
    await waitFor(() => expect(nav.save).toHaveBeenCalled(), { timeout: 2000 });
    expect(nav.save).toHaveBeenCalledWith('m1', expect.objectContaining({ waypoints: [expect.objectContaining({ name: '路点 1' })] }));
  });

  it('路点可改名、隐藏、锁定、删除，改名与删除落盘', async () => {
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: TWO_POINTS } });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    expect(screen.getByTestId('waypoint-marker-a')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '隐藏路点 1' }));
    expect(screen.queryByTestId('waypoint-marker-a')).not.toBeInTheDocument();
    expect(screen.getByTestId('waypoint-marker-b')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '显示路点 1' }));
    expect(screen.getByTestId('waypoint-marker-a')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '锁定路点 2' }));
    expect(screen.getByRole('textbox', { name: '路点名称 2' })).toBeDisabled();
    expect(nav.save).not.toHaveBeenCalled();
    const name = screen.getByRole('textbox', { name: '路点名称 1' });
    fireEvent.change(name, { target: { value: '营地' } });
    fireEvent.blur(name);
    await waitFor(() => expect(nav.save).toHaveBeenLastCalledWith('m1', expect.objectContaining({ waypoints: [expect.objectContaining({ id: 'a', name: '营地' }), expect.objectContaining({ id: 'b' })] })), { timeout: 2000 });
    fireEvent.click(screen.getByRole('button', { name: '删除路点 2' }));
    expect(screen.queryByTestId('waypoint-row-b')).not.toBeInTheDocument();
    await waitFor(() => expect(nav.save).toHaveBeenLastCalledWith('m1', expect.objectContaining({ waypoints: [expect.objectContaining({ id: 'a' })] })), { timeout: 2000 });
  });

  it('选中路点会展开路点属性', async () => {
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: TWO_POINTS } });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.getByRole('button', { name: '规划路线' })).not.toBeVisible();
    fireEvent.click(screen.getByTestId('waypoint-row-a'));
    expect(screen.getByTestId('waypoint-row-a')).toBeVisible();
    expect(screen.getByRole('button', { name: '规划路线' })).toBeVisible();
  });
});

describe('地图工作区 · 路线规划', () => {
  it('规划路线后显示格数，不提供定位', async () => {
    const user = userEvent.setup();
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: TWO_POINTS } });
    nav.routePlan.mockResolvedValue({ mapId: 'm1', route: [[1, 1], [5, 5], [9, 9]], length: 3 });
    nav.pose.mockResolvedValue({ mapId: 'm1', found: true, x: 123.4, y: 56.7, score: 0.9 });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await user.click(screen.getByRole('button', { name: '路点' }));
    await user.click(screen.getByRole('button', { name: '规划路线' }));
    expect(await screen.findByTestId('nav-route-length')).toHaveTextContent('3 格');
    expect(screen.getByTestId('nav-route')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '路点属性' })).queryByRole('button', { name: '定位' })).not.toBeInTheDocument();
    expect(nav.pose).not.toHaveBeenCalled();
    await openPreparation('采集地图');
    expect(screen.getByRole('button', { name: '规划路线' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '清除路线与定位' }));
    expect(screen.queryByTestId('nav-route-length')).not.toBeInTheDocument();
  });

  it('少于两个路点不能规划', async () => {
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: TWO_POINTS.slice(0, 1) } });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    expect(screen.getByRole('button', { name: '规划路线' })).toBeDisabled();
  });

  it('规划失败时显示引擎的中文错误', async () => {
    const user = userEvent.setup();
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: TWO_POINTS } });
    nav.routePlan.mockRejectedValue(new Error('两点之间没有可走路线'));
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await user.click(screen.getByRole('button', { name: '路点' }));
    await user.click(screen.getByRole('button', { name: '规划路线' }));
    expect(await within(screen.getByRole('region', { name: '路点属性' })).findByRole('alert')).toHaveTextContent('两点之间没有可走路线');
    await openPreparation('采集地图');
    expect(screen.getByText('两点之间没有可走路线')).toBeVisible();
  });
});

describe('地图工作区 · 画布工具与取色器', () => {
  it('画布工具条只有画布操作，处理、采集、截图各开各的浮层', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const rail = screen.getByRole('complementary', { name: '工具' });
    expect(within(rail).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['选择', '路点', '取色器', '处理', '截图', '显示路点']);
    for (const name of ['朝向', '采集', '目标跟随', '开始寻路']) expect(within(rail).queryByRole('button', { name })).not.toBeInTheDocument();
    const editWalkability = screen.getByRole('button', { name: '编辑通行区域' });
    expect(editWalkability).toHaveTextContent('编辑通行区域');
    expect(editWalkability).toHaveClass('rounded-full', 'size-5', 'w-auto');
    expect(editWalkability.parentElement).toHaveClass('right-2', 'top-2', 'rounded-full', 'bg-panel/75');
    expect(screen.queryByTestId('navigation-processing')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    expect(screen.getByTestId('navigation-waypoints')).toBeVisible();
    await openPreparation('采集地图');
    expect(screen.getByTestId('capture-panel')).toBeVisible();
    expect(screen.queryByRole('complementary', { name: '画布工具' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: '导航配置' })).not.toBeInTheDocument();
    await openPreparation('图像处理');
    expect(screen.getByRole('group', { name: '图片操作' })).toBeVisible();
    expect(screen.queryByRole('region', { name: '采集属性' })).not.toBeInTheDocument();
    await openPreparation('采集地图');
    expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('navigation-processing')).not.toBeInTheDocument();
  });

  it('取色器只保留左侧一个入口，取色不改朝向配置', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.getAllByRole('button', { name: '取色器' })).toHaveLength(1);
    expect(screen.queryByRole('complementary', { name: '画布工具' })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole('complementary', { name: '工具' })).getByRole('button', { name: '取色器' }));
    const sampler = screen.getByRole('region', { name: '取色器属性' });
    expect(sampler).toBeVisible();
    expect(screen.getByTestId('map-main-surface')).toContainElement(sampler);
    expect(screen.getByRole('complementary', { name: '当前步骤工作面' })).not.toContainElement(sampler);
    clickMap(60, 40);
    await waitFor(() => expect(nav.pixel).toHaveBeenCalled());
    expect(nav.save).not.toHaveBeenCalled();
    expect(nav.facing).not.toHaveBeenCalled();
  });

  it('取色器取原图像素，可直接设为二值化阈值', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await user.click(within(screen.getByRole('complementary', { name: '工具' })).getByRole('button', { name: '取色器' }));
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'color');
    expect(screen.getByRole('region', { name: '取色器属性' })).toBeVisible();
    clickMap(60, 40);
    await waitFor(() => expect(nav.pixel).toHaveBeenCalled());
    expect(await screen.findByText('#c8781e')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '设为阈值' }));
    await waitFor(() => expect(nav.save).toHaveBeenCalledWith('m1', expect.objectContaining({ processing: { ...PROCESSING, threshold: 134 } })));
  });

  it('取色失败时在顶部显示错误，可关闭', async () => {
    const user = userEvent.setup();
    nav.pixel.mockRejectedValueOnce(new Error('读取像素失败'));
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await user.click(within(screen.getByRole('complementary', { name: '工具' })).getByRole('button', { name: '取色器' }));
    clickMap(60, 40);
    expect(await screen.findByText('读取像素失败')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '关闭错误' }));
    expect(screen.queryByText('读取像素失败')).not.toBeInTheDocument();
  });

  it('「显示路点」只切换画布显示，不改路点数据', async () => {
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: TWO_POINTS } });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.getByTestId('waypoint-marker-a')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '显示路点' }));
    expect(screen.queryByTestId('waypoint-marker-a')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    expect(screen.getByTestId('waypoint-row-a')).toBeVisible();
    expect(nav.save).not.toHaveBeenCalled();
  });
});
