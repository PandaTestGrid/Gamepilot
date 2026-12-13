import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TargetFollowWorkspace } from './TargetFollowWorkspace';
import { useDeviceStore } from '@/stores/device.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';
import { DEVICE_ID, EMPTY_PROFILE, OBSERVATION, ROI, STREAM_FRAME } from './target-follow-workspace.test-fixtures';
import type { PerceptionProfile } from '@/lib/rpc/nav-perception';

const api = vi.hoisted(() => ({ capture: vi.fn(), load: vi.fn(), save: vi.fn(), observe: vi.fn() }));
vi.mock('@/lib/rpc/nav', () => ({ captureNavFrame: api.capture }));
vi.mock('@/lib/rpc/nav-perception', () => ({ loadNavPerception: api.load, saveNavPerception: api.save, observeNavPerception: api.observe }));
vi.mock('../perception/frozen-frame', () => ({ freezeCapturedFrame: (shot: { width: number; height: number }) => Promise.resolve({ ...shot, image: 'data:image/png;base64,FROZEN' }) }));
vi.mock('@/features/device/screen/screen-portal-host', () => ({ useScreenPortalHost: () => document.body }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal('PointerEvent', MouseEvent);
  api.load.mockResolvedValue({ profile: EMPTY_PROFILE });
  api.save.mockImplementation((_scope: unknown, revision: number, profile: PerceptionProfile) => Promise.resolve({ profile: { ...profile, revision: revision + 1 } }));
  api.observe.mockResolvedValue(OBSERVATION);
  api.capture.mockResolvedValue({ image: 'data:image/jpeg;base64,ROI', width: 200, height: 200 });
  useNavigationStore.getState().cancelRoiPick();
  useTargetScreenEditStore.setState({ deviceId: null });
  useNavigationStore.setState({ requestRoiPick: vi.fn(() => Promise.resolve(ROI)) });
  useDeviceStore.setState({ activeId: DEVICE_ID });
  useSessionStore.setState({ ready: { [DEVICE_ID]: true }, frames: { [DEVICE_ID]: { ...STREAM_FRAME, ts: Date.now() / 1000 } } });
});

describe('目标跟随工作区', () => {
  it('以单个根区域挂载三块停靠面板，且不再带任务标签与地图控件', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    const root = screen.getByRole('region', { name: '目标跟随工作区' });
    expect(root).toHaveAttribute('data-testid', 'target-follow-workspace');
    for (const name of ['运行配置', '分割预览', '深度预览']) expect(within(root).getByRole('tab', { name })).toBeVisible();
    expect(within(root).getAllByRole('tab')).toHaveLength(3);
    expect(screen.queryByRole('tab', { name: '目标跟随' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '路线寻路' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '地图' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '当前地图选择' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '当前步骤工作面' })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '工具' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '开始寻路' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建地图' })).not.toBeInTheDocument();
    await act(async () => { await Promise.resolve(); });
  });

  it('配置列占满运行配置面板，目标配置与方向感知各只出现一份', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    const center = screen.getByTestId('target-follow-workspace');
    const column = screen.getByTestId('target-follow-config-column');
    const config = within(column).getByRole('complementary', { name: '目标跟随配置' });
    expect(column.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'properties');
    expect(column).toHaveClass('flex-col', 'overflow-hidden', 'bg-canvas');
    expect(center).toContainElement(config);
    expect(config).toBeVisible();
    expect(screen.getAllByRole('button', { name: '框选目标标记' })).toHaveLength(1);
    expect(within(column).getByRole('region', { name: '方向感知' })).toBeVisible();
    expect(within(column).getByRole('checkbox', { name: '跟随时使用避障' })).toBeVisible();
    expect(center.querySelectorAll('.dv-sash').length).toBeGreaterThanOrEqual(1);
    await act(async () => { await Promise.resolve(); });
  });

  it('目标标记与角色箭头入口同在配置面板，不出现视角拖动区域或去配置路线', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    const column = screen.getByTestId('target-follow-config-column');
    expect(within(column).getByRole('button', { name: '框选目标标记' })).toBeVisible();
    expect(await within(column).findByRole('button', { name: '设置角色箭头' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '框选视角拖动区域' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '去配置路线' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '寻路模式' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('移动跟随'));
    fireEvent.change(screen.getByRole('spinbutton', { name: '目标跟随时限' }), { target: { value: '90' } });
    expect(screen.getByRole('spinbutton', { name: '目标跟随时限' })).toHaveValue(90);
  });

  it('深度预览宿主独立于配置列，只承载深度预览面板', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    const column = screen.getByTestId('target-follow-config-column');
    const depthPanel = screen.getByTestId('target-follow-depth-panel');
    expect(depthPanel.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'depth');
    expect(depthPanel).toBeVisible();
    expect(depthPanel).toHaveClass('flex-1', 'overflow-hidden', 'bg-canvas');
    expect(column).not.toContainElement(depthPanel);
    const depth = within(depthPanel).getByRole('region', { name: '深度预览面板' });
    expect(within(depth).getByRole('button', { name: '开始深度预览' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(depthPanel).queryByRole('button', { name: '开启深度预览' })).not.toBeInTheDocument();
    const settings = within(depthPanel).getByRole('group', { name: '深度配置' });
    for (const name of ['障碍阈值', '前方检测区', '角色屏蔽区']) expect(within(settings).getByRole('button', { name })).toBeVisible();
    expect(screen.getByRole('complementary', { name: '目标跟随配置' })).not.toContainElement(depth);
    expect(screen.getAllByRole('region', { name: '深度预览面板' })).toHaveLength(1);
    expect(within(column).queryByRole('button', { name: /深度预览/ })).not.toBeInTheDocument();
    await act(async () => { await Promise.resolve(); });
  });

  it('分割预览面板在独立停靠位，不与配置或深度预览混放', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    const segmentation = screen.getByTestId('target-follow-segmentation-panel');
    expect(segmentation.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'segmentation');
    expect(screen.getByTestId('target-follow-config-column')).not.toContainElement(segmentation);
    expect(screen.getByTestId('target-follow-depth-panel')).not.toContainElement(segmentation);
    expect(segmentation).toHaveClass('h-full', 'min-h-0', 'min-w-0');
    expect(segmentation).not.toBeEmptyDOMElement();
    await act(async () => { await Promise.resolve(); });
  });

  it('未连接设备时只提示未连接，不挂载配置、分割与深度内容', async () => {
    useDeviceStore.setState({ activeId: '' });
    render(<TargetFollowWorkspace projectId="default" />);
    const column = screen.getByTestId('target-follow-config-column');
    expect(within(column).getByRole('status')).toHaveTextContent('未连接设备');
    expect(screen.queryByRole('complementary', { name: '目标跟随配置' })).not.toBeInTheDocument();
    expect(screen.getByTestId('target-follow-segmentation-panel')).toBeEmptyDOMElement();
    expect(screen.getByTestId('target-follow-depth-panel')).toBeEmptyDOMElement();
    expect(screen.queryByRole('region', { name: '深度预览面板' })).not.toBeInTheDocument();
    expect(api.load).not.toHaveBeenCalled();
    await act(async () => { await Promise.resolve(); });
  });

  it('设备从无到有后挂载配置，切换设备时按设备重建配置', async () => {
    useDeviceStore.setState({ activeId: '' });
    useSessionStore.setState({ ready: { [DEVICE_ID]: true, 'dev-2': true } });
    render(<TargetFollowWorkspace projectId="default" />);
    expect(screen.queryByRole('complementary', { name: '目标跟随配置' })).not.toBeInTheDocument();
    await act(async () => { useDeviceStore.setState({ activeId: DEVICE_ID }); await Promise.resolve(); });
    expect(await screen.findByRole('complementary', { name: '目标跟随配置' })).toBeVisible();
    await vi.waitFor(() => expect(api.load).toHaveBeenLastCalledWith({ deviceId: DEVICE_ID }));
    fireEvent.click(screen.getByText('移动跟随'));
    fireEvent.change(screen.getByRole('spinbutton', { name: '目标跟随时限' }), { target: { value: '90' } });
    await act(async () => { useDeviceStore.setState({ activeId: 'dev-2' }); await Promise.resolve(); });
    await vi.waitFor(() => expect(api.load).toHaveBeenLastCalledWith({ deviceId: 'dev-2' }));
    expect(screen.getAllByRole('complementary', { name: '目标跟随配置' })).toHaveLength(1);
    fireEvent.click(screen.getByText('移动跟随'));
    expect(screen.getByRole('spinbutton', { name: '目标跟随时限' })).toHaveValue(60);
  });

  it('框选目标标记占用设备屏幕，取消后释放', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    await act(async () => { await Promise.resolve(); });
    expect(useTargetScreenEditStore.getState().deviceId).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '框选目标标记' }));
    await screen.findByRole('img', { name: '目标参考帧' });
    expect(api.capture).toHaveBeenCalledWith(DEVICE_ID);
    await vi.waitFor(() => expect(useTargetScreenEditStore.getState().deviceId).toBe(DEVICE_ID));
    expect(screen.getByLabelText('目标跟随画面')).toHaveClass('pointer-events-auto');
    fireEvent.click(screen.getByRole('button', { name: '取消框选' }));
    await vi.waitFor(() => expect(useTargetScreenEditStore.getState().deviceId).toBeNull());
    expect(screen.getByLabelText('目标跟随画面')).toHaveClass('pointer-events-none');
  });

  it('设备断开时配置保留，但需要设备的操作不可用', async () => {
    useSessionStore.setState({ ready: { [DEVICE_ID]: false } });
    render(<TargetFollowWorkspace projectId="default" />);
    const config = screen.getByRole('complementary', { name: '目标跟随配置' });
    expect(within(config).getByRole('button', { name: '框选目标标记' })).toBeDisabled();
    expect(within(config).getByRole('button', { name: '目标居中' })).toBeDisabled();
    await act(async () => { await Promise.resolve(); });
  });

  it('焦点在停靠标签上的方向键不冒泡到外层', async () => {
    const outer = vi.fn();
    render(<div onKeyDown={outer}><TargetFollowWorkspace projectId="default" /></div>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.keyDown(screen.getByRole('tab', { name: '运行配置' }), { key: 'ArrowRight' });
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('complementary', { name: '目标跟随配置' }), { key: 'a' });
    expect(outer).toHaveBeenCalled();
    await act(async () => { await Promise.resolve(); });
  });
});
