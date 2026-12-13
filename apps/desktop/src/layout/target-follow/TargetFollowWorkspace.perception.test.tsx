import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TargetFollowWorkspace } from './TargetFollowWorkspace';
import { useDeviceStore } from '@/stores/device.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';
import { DEVICE_ID, EMPTY_PROFILE, OBSERVATION, PROFILE, ROI, STREAM_FRAME } from './target-follow-workspace.test-fixtures';
import type { PerceptionProfile } from '@/lib/rpc/nav-perception';

const api = vi.hoisted(() => ({ capture: vi.fn(), load: vi.fn(), save: vi.fn(), observe: vi.fn() }));
vi.mock('@/lib/rpc/nav', () => ({ captureNavFrame: api.capture }));
vi.mock('@/lib/rpc/nav-perception', () => ({ loadNavPerception: api.load, saveNavPerception: api.save, observeNavPerception: api.observe }));
vi.mock('../perception/frozen-frame', () => ({ freezeCapturedFrame: (shot: { width: number; height: number }) => Promise.resolve({ ...shot, image: 'data:image/png;base64,FROZEN' }) }));
vi.mock('@/features/device/screen/screen-portal-host', () => ({ useScreenPortalHost: () => document.body }));

const requestRoiPick = useNavigationStore.getState().requestRoiPick;
const settle = () => act(async () => { await Promise.resolve(); });
const heading = () => screen.getByRole('region', { name: '方向感知' });
const load = (profile: PerceptionProfile = PROFILE) => api.load.mockResolvedValue({ profile });

/** 打开已有参考箭头的工作区，等到「重新测试」可用。 */
async function renderWithReference(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  load();
  render(<TargetFollowWorkspace projectId="default" />);
  await user.click(await screen.findByText('配置方向感知'));
  await waitFor(() => expect(within(heading()).getByRole('button', { name: '重新测试' })).toBeEnabled());
  return user;
}
async function openArrowEditor(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(within(heading()).getByRole('button', { name: '重新设置箭头' }));
  return within(heading()).findByRole('application', { name: '箭头设置画面' });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal('PointerEvent', MouseEvent);
  api.load.mockImplementation(() => Promise.resolve({ profile: EMPTY_PROFILE }));
  api.save.mockImplementation((_scope: unknown, revision: number, profile: PerceptionProfile) => Promise.resolve({ profile: { ...profile, revision: revision + 1 } }));
  api.observe.mockResolvedValue(OBSERVATION);
  api.capture.mockResolvedValue({ image: 'data:image/jpeg;base64,ROI', width: 200, height: 200 });
  useNavigationStore.getState().cancelRoiPick();
  // 画面框选在单测里直接给一个 ROI，不跑画面栏的鼠标拖拽
  useNavigationStore.setState({ requestRoiPick: vi.fn(() => Promise.resolve(ROI)) });
  useTargetScreenEditStore.setState({ deviceId: null });
  useDeviceStore.setState({ activeId: DEVICE_ID });
  useSessionStore.setState({ ready: { [DEVICE_ID]: true, 'dev-2': true }, frames: { [DEVICE_ID]: { ...STREAM_FRAME, ts: Date.now() / 1000 } } });
});

describe('目标跟随工作区 · 方向感知', () => {
  it('按设备加载资料；未设置箭头前只给设置入口，不出现识别与目标管理', async () => {
    render(<TargetFollowWorkspace projectId="default" />);
    const panel = heading();
    await waitFor(() => expect(within(panel).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
    expect(api.load).toHaveBeenCalledWith({ deviceId: DEVICE_ID });
    expect(within(panel).queryByRole('button', { name: '重新测试' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '识别一次' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('checkbox', { name: '连续识别' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: '开启方向感知' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '新目标名称' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(api.save).not.toHaveBeenCalled();
    expect(api.observe).not.toHaveBeenCalled();
  });

  it('设置角色箭头先框选区域再截取该区域，区域独立保存前不写盘', async () => {
    const user = userEvent.setup();
    render(<TargetFollowWorkspace projectId="default" />);
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
    await user.click(within(heading()).getByRole('button', { name: '设置角色箭头' }));
    expect(useNavigationStore.getState().requestRoiPick).toHaveBeenCalledOnce();
    expect(await within(heading()).findByRole('application', { name: '箭头设置画面' })).toBeVisible();
    expect(api.capture).toHaveBeenCalledExactlyOnceWith(DEVICE_ID, ROI);
    expect(api.save).not.toHaveBeenCalled();
    expect(api.observe).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'commit'] as const)('框选箭头区域期间保持框选状态，%s 后恢复', async outcome => {
    useNavigationStore.setState({ requestRoiPick });
    const user = userEvent.setup();
    render(<TargetFollowWorkspace projectId="default" />);
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
    await user.click(within(heading()).getByRole('button', { name: '设置角色箭头' }));
    expect(useNavigationStore.getState().roiPickActive).toBe(true);
    expect(within(heading()).getByRole('button', { name: '取消框选' })).toBeVisible();
    expect(within(heading()).getByText('框住角色箭头，尽量贴近边缘')).toBeVisible();
    expect(screen.getAllByRole('complementary', { name: '目标跟随配置' })).toHaveLength(1);
    await act(async () => {
      if (outcome === 'cancel') useNavigationStore.getState().cancelRoiPick();
      else useNavigationStore.getState().commitRoi(ROI);
      await Promise.resolve();
    });
    expect(useNavigationStore.getState().roiPickActive).toBe(false);
    if (outcome === 'commit') {
      await waitFor(() => expect(api.capture).toHaveBeenCalledWith(DEVICE_ID, ROI));
      expect(await within(heading()).findByRole('application', { name: '箭头设置画面' })).toBeVisible();
    } else {
      expect(api.capture).not.toHaveBeenCalled();
      expect(within(heading()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled();
      expect(within(heading()).queryByText('框住角色箭头，尽量贴近边缘')).not.toBeInTheDocument();
    }
    expect(api.save).not.toHaveBeenCalled();
  });

  it('框选途中切换设备，旧设备的框选结果不再截取', async () => {
    useNavigationStore.setState({ requestRoiPick });
    const user = userEvent.setup();
    render(<TargetFollowWorkspace projectId="default" />);
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
    await user.click(within(heading()).getByRole('button', { name: '设置角色箭头' }));
    await act(async () => { useDeviceStore.setState({ activeId: 'dev-2' }); await Promise.resolve(); });
    await act(async () => { useNavigationStore.getState().commitRoi(ROI); await Promise.resolve(); });
    await settle();
    expect(api.capture).not.toHaveBeenCalled();
    expect(api.load).toHaveBeenLastCalledWith({ deviceId: 'dev-2' });
  });

  it('已有参考箭头时重新框选区域，同样只截取新区域', async () => {
    const user = await renderWithReference();
    await openArrowEditor(user);
    expect(api.capture).toHaveBeenCalledExactlyOnceWith(DEVICE_ID, ROI);
    expect(useNavigationStore.getState().requestRoiPick).toHaveBeenCalledOnce();
  });

  it('标注使用冻结画面且占用设备屏幕，取消后释放且不写盘', async () => {
    const user = await renderWithReference();
    expect(useTargetScreenEditStore.getState().deviceId).toBeNull();
    const editor = await openArrowEditor(user);
    expect(editor.querySelector('image')).toHaveAttribute('href', 'data:image/png;base64,FROZEN');
    expect(screen.getAllByRole('application', { name: '箭头设置画面' })).toHaveLength(1);
    expect(screen.getAllByTestId('perception-inline-reference')).toHaveLength(1);
    expect(within(heading()).queryByRole('button', { name: '重新测试' })).not.toBeInTheDocument();
    await waitFor(() => expect(useTargetScreenEditStore.getState().deviceId).toBe(DEVICE_ID));
    expect(screen.getByLabelText('目标跟随画面')).toHaveClass('pointer-events-auto');
    expect(within(heading()).getByText('标注参考箭头')).toBeVisible();
    await user.click(within(screen.getByRole('region', { name: '箭头方向设置' })).getByRole('button', { name: /^取消$/ }));
    expect(screen.queryByRole('application', { name: '箭头设置画面' })).toBeNull();
    await waitFor(() => expect(useTargetScreenEditStore.getState().deviceId).toBeNull());
    expect(screen.getByLabelText('目标跟随画面')).toHaveClass('pointer-events-none');
    expect(api.save).not.toHaveBeenCalled();
    expect(within(heading()).getByRole('button', { name: '重新测试' })).toBeEnabled();
  });

  it('标注中目标标记、目标居中与屏蔽区域都被锁住', async () => {
    const user = await renderWithReference();
    await openArrowEditor(user);
    const config = screen.getByRole('complementary', { name: '目标跟随配置' });
    expect(within(config).getByRole('button', { name: '框选目标标记' })).toBeDisabled();
    expect(within(config).getByRole('button', { name: '目标居中' })).toBeDisabled();
    expect(within(config).getByRole('button', { name: '框选屏蔽区域' })).toBeDisabled();
  });

  it('设备断开会放弃进行中的标注并释放屏幕', async () => {
    const user = await renderWithReference();
    await openArrowEditor(user);
    await waitFor(() => expect(useTargetScreenEditStore.getState().deviceId).toBe(DEVICE_ID));
    await act(async () => { useSessionStore.setState({ ready: { [DEVICE_ID]: false } }); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByRole('application', { name: '箭头设置画面' })).toBeNull());
    expect(useTargetScreenEditStore.getState().deviceId).toBeNull();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('保存人工样本绑定冻结帧并以设备作用域显式CAS保存，不重新截取', async () => {
    const user = await renderWithReference();
    const editor = await openArrowEditor(user);
    vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.load(editor.querySelector('image')!);
    const drag = (x: number, y: number, tx: number, ty: number): void => {
      fireEvent.pointerDown(editor, { clientX: x, clientY: y, pointerId: 1, button: 0 });
      fireEvent.pointerMove(editor, { clientX: tx, clientY: ty, pointerId: 1, button: 0 });
      fireEvent.pointerUp(editor, { clientX: tx, clientY: ty, pointerId: 1, button: 0 });
    };
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    expect(api.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '矩形' }));
    drag(40, 40, 120, 120);
    await user.click(screen.getByRole('button', { name: '方向' }));
    fireEvent.pointerDown(editor, { clientX: 140, clientY: 80, pointerId: 2, button: 0 });
    await user.click(screen.getByRole('button', { name: '确认并测试' }));
    expect(screen.queryByRole('application', { name: '箭头设置画面' })).toBeNull();
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    const [scope, expectedRevision, saved] = api.save.mock.calls[0] as [unknown, number, PerceptionProfile];
    expect(scope).toEqual({ deviceId: DEVICE_ID });
    expect(expectedRevision).toBe(3);
    expect(saved.targets[0]?.samples).toHaveLength(1);
    expect(saved.targets[0]?.samples[0]).toMatchObject({ image: 'data:image/png;base64,FROZEN', width: 200, height: 200, polygon: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] });
    expect(saved.targets[0]?.samples[0]?.center[0]).toBeCloseTo(0.4);
    expect(saved.targets[0]?.samples[0]?.tip[0]).toBeCloseTo(0.7);
    expect(saved.roi).toEqual(ROI);
    expect(api.capture).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.observe).toHaveBeenCalledWith({ deviceId: DEVICE_ID }, { deviceId: DEVICE_ID }));
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '重新测试' })).toBeEnabled());
    await waitFor(() => expect(useTargetScreenEditStore.getState().deviceId).toBeNull());
  });

  it('重新测试使用已保存资料，显示同帧快照与样本方向', async () => {
    const user = await renderWithReference();
    expect(within(heading()).getByRole('img', { name: '已设置的箭头' })).toBeVisible();
    await user.click(within(heading()).getByRole('button', { name: '重新测试' }));
    expect(await within(heading()).findByText('已识别 · 画面朝向 90.0°')).toBeVisible();
    expect(api.observe).toHaveBeenCalledExactlyOnceWith({ deviceId: DEVICE_ID }, { deviceId: DEVICE_ID });
    expect(within(heading()).getByRole('img', { name: '检测快照' }).querySelector('image')).toHaveAttribute('href', OBSERVATION.image);
    expect(within(heading()).getByTestId('perception-direction')).toHaveAttribute('x2', '140');
    expect(api.save).not.toHaveBeenCalled();
    expect(screen.queryByRole('spinbutton', { name: '手动角度数值' })).toBeNull();
  });

  it.each([['ambiguous', '方向不明确'], ['not_found', '未找到箭头']] as const)('检测%s不显示旧成功角度', async (status, label) => {
    const user = await renderWithReference();
    await user.click(within(heading()).getByRole('button', { name: '重新测试' }));
    await within(heading()).findByText('已识别 · 画面朝向 90.0°');
    api.observe.mockResolvedValue({ ...OBSERVATION, status, selected: null, candidates: [] });
    await user.click(within(heading()).getByRole('button', { name: '重新测试' }));
    expect(await within(heading()).findByText(label)).toBeVisible();
    expect(within(heading()).queryByText(/画面朝向/)).toBeNull();
    expect(within(heading()).queryByTestId('perception-direction')).toBeNull();
    expect(within(heading()).getByRole('img', { name: '检测快照' })).toBeVisible();
  });

  it('检测资料版本与当前设备不符时报错且不采用结果', async () => {
    const user = await renderWithReference();
    api.observe.mockResolvedValue({ ...OBSERVATION, deviceId: 'dev-2' });
    await user.click(within(heading()).getByRole('button', { name: '重新测试' }));
    expect(await within(heading()).findByRole('alert')).toHaveTextContent('检测资料版本已失效');
    expect(within(heading()).queryByText(/画面朝向/)).toBeNull();
  });

  it('开启方向感知后持续观察并显示指南针，停止后不再观察', async () => {
    const user = await renderWithReference();
    expect(within(heading().querySelector('header')!).getByRole('status')).toHaveTextContent('未开启');
    await user.click(within(heading()).getByRole('button', { name: '开启方向感知' }));
    await waitFor(() => expect(api.observe).toHaveBeenCalledWith({ deviceId: DEVICE_ID }, { deviceId: DEVICE_ID }));
    expect(await screen.findByTestId('compass-needle')).toHaveAttribute('transform', 'rotate(90 72 72)');
    expect(within(heading().querySelector('header')!).getByRole('status')).toHaveTextContent('感知中');
    await user.click(within(heading()).getByRole('button', { name: '停止方向感知' }));
    await settle();
    const calls = api.observe.mock.calls.length;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    expect(api.observe).toHaveBeenCalledTimes(calls);
  });

  it('工作区不活动时方向感知暂停', async () => {
    load();
    const user = userEvent.setup();
    const view = render(<TargetFollowWorkspace projectId="default" />);
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '开启方向感知' })).toBeEnabled());
    await user.click(within(heading()).getByRole('button', { name: '开启方向感知' }));
    await waitFor(() => expect(api.observe).toHaveBeenCalled());
    view.rerender(<TargetFollowWorkspace projectId="default" active={false} />);
    await settle();
    expect(within(heading().querySelector('header')!).getByRole('status')).toHaveTextContent('已暂停');
    expect(screen.queryByTestId('compass-needle')).toBeNull();
    const calls = api.observe.mock.calls.length;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
    expect(api.observe).toHaveBeenCalledTimes(calls);
  });

  it('两台设备各自按设备保存方向资料，切换后重新加载', async () => {
    load();
    render(<TargetFollowWorkspace projectId="default" />);
    await waitFor(() => expect(api.load).toHaveBeenLastCalledWith({ deviceId: DEVICE_ID }));
    api.load.mockResolvedValue({ profile: { ...EMPTY_PROFILE, deviceId: 'dev-2' } });
    await act(async () => { useDeviceStore.setState({ activeId: 'dev-2' }); await Promise.resolve(); });
    await waitFor(() => expect(api.load).toHaveBeenLastCalledWith({ deviceId: 'dev-2' }));
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
    expect(within(heading()).queryByRole('button', { name: '重新测试' })).not.toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();
  });
});
