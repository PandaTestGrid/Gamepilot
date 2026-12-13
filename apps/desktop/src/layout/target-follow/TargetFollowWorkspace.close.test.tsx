import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TargetFollowWorkspace } from './TargetFollowWorkspace';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { completeArrowSample, DEVICE_ID, EMPTY_PROFILE, OBSERVATION, PROFILE, ROI, STREAM_FRAME } from './target-follow-workspace.test-fixtures';
import type { PerceptionProfile } from '@/lib/rpc/nav-perception';
import type { TargetSnapshot } from '@/lib/rpc/nav-target';

const api = vi.hoisted(() => ({ capture: vi.fn(), load: vi.fn(), save: vi.fn(), observe: vi.fn(), start: vi.fn(), status: vi.fn(), stop: vi.fn(), configure: vi.fn() }));
vi.mock('@/lib/rpc/nav', () => ({ captureNavFrame: api.capture }));
vi.mock('@/lib/rpc/nav-perception', () => ({ loadNavPerception: api.load, saveNavPerception: api.save, observeNavPerception: api.observe }));
vi.mock('@/lib/rpc/nav-target', () => ({ startTargetFollow: api.start, statusTargetFollow: api.status, stopTargetFollow: api.stop, configureTargetFollow: api.configure }));
vi.mock('../perception/frozen-frame', () => ({ freezeCapturedFrame: (shot: { width: number; height: number }) => Promise.resolve({ ...shot, image: 'data:image/png;base64,FROZEN' }) }));
vi.mock('@/features/device/screen/screen-portal-host', () => ({ useScreenPortalHost: () => document.body }));
vi.mock('./config/TargetReferencePicker', () => ({ TargetReferencePicker: ({ onSelect }: { onSelect: (roi: readonly [number, number, number, number]) => void }) => <button type="button" onClick={() => onSelect([.2, .2, .1, .1])}>确认目标标记</button> }));

const store = useTargetFollowProjectStore;
const requestRoiPick = useNavigationStore.getState().requestRoiPick;
const heading = () => screen.getByRole('region', { name: '方向感知' });
const close = (id = 'default') => act(() => store.getState().closeDocument(id));
/** 会弹确认框的关闭不能包在 act 里等待：确认框要由用户操作解决。 */
const closeWithPrompt = (id = 'default') => store.getState().closeDocument(id);
const running: TargetSnapshot = { runId: 'run-1', active: true, state: 'centering', error: null };
const idle: TargetSnapshot = { runId: 'run-1', active: false, state: 'stopped', error: null };
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };

async function openDocument(projectId = 'default'): Promise<void> {
  await act(async () => { await store.getState().requestProject(projectId, '默认项目'); });
}
async function renderWithReference(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  api.load.mockResolvedValue({ profile: PROFILE });
  await openDocument();
  render(<TargetFollowWorkspace projectId="default" />);
  await user.click(await screen.findByText('配置方向感知'));
  await waitFor(() => expect(within(heading()).getByRole('button', { name: '重新测试' })).toBeEnabled());
  return user;
}
async function openArrowEditor(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(within(heading()).getByRole('button', { name: '重新设置箭头' }));
  return within(heading()).findByRole('application', { name: '箭头设置画面' });
}
async function startCentering(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: '框选目标标记' }));
  await user.click(await screen.findByRole('button', { name: '确认目标标记' }));
  await user.click(screen.getByRole('button', { name: '目标居中' }));
  await screen.findByRole('button', { name: '停止居中' });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal('PointerEvent', MouseEvent);
  store.setState({ ...store.getInitialState(), projectId: 'default' });
  useWorkspaceModeStore.setState({ mode: 'target-follow' });
  api.load.mockImplementation(() => Promise.resolve({ profile: EMPTY_PROFILE }));
  api.save.mockImplementation((_scope: unknown, revision: number, profile: PerceptionProfile) => Promise.resolve({ profile: { ...profile, revision: revision + 1 } }));
  api.observe.mockResolvedValue(OBSERVATION);
  api.capture.mockResolvedValue({ image: 'data:image/jpeg;base64,ROI', width: 200, height: 200 });
  api.start.mockResolvedValue(running);
  api.status.mockResolvedValue(running);
  api.stop.mockResolvedValue(idle);
  useNavigationStore.getState().cancelRoiPick();
  useNavigationStore.setState({ requestRoiPick: vi.fn(() => Promise.resolve(ROI)) });
  useGameProfileStore.setState({ activeId: 'p', profiles: [{ id: 'p', name: '映射', packageName: '', note: '', joystick: { enabled: false, centerX: .2, centerY: .7, radius: .1 }, camera: { centerX: .8, centerY: .4 } }] });
  useDeviceStore.setState({ activeId: DEVICE_ID });
  useSessionStore.setState({ ready: { [DEVICE_ID]: true, 'dev-2': true }, frames: { [DEVICE_ID]: { ...STREAM_FRAME, ts: Date.now() / 1000 } } });
});

describe('目标跟随工作区 · 文档关闭守卫', () => {
  it('每个项目文档各自注册守卫，卸载后注销', async () => {
    const view = render(<><TargetFollowWorkspace projectId="a" /><TargetFollowWorkspace projectId="b" active={false} /></>);
    expect(Object.keys(store.getState().documentGuards).sort()).toEqual(['a', 'b']);
    view.rerender(<TargetFollowWorkspace projectId="a" />);
    expect(Object.keys(store.getState().documentGuards)).toEqual(['a']);
    view.unmount();
    expect(store.getState().documentGuards).toEqual({});
    await act(async () => { await Promise.resolve(); });
  });

  it('空闲时允许关闭并移除文档', async () => {
    await openDocument();
    render(<TargetFollowWorkspace projectId="default" />);
    await screen.findByRole('complementary', { name: '目标跟随配置' });
    expect(await close()).toBe(true);
    expect(store.getState().documents).toEqual([]);
  });

  it('只守卫自己的文档，另一份运行中的文档不被关闭连累', async () => {
    const user = userEvent.setup();
    await openDocument('a'); await openDocument('b');
    render(<><div data-testid="a"><TargetFollowWorkspace projectId="a" /></div><div data-testid="b"><TargetFollowWorkspace projectId="b" active={false} /></div></>);
    const first = within(screen.getByTestId('a'));
    await user.click(await first.findByRole('button', { name: '框选目标标记' }));
    await user.click(await screen.findByRole('button', { name: '确认目标标记' }));
    await user.click(first.getByRole('button', { name: '目标居中' }));
    await first.findByRole('button', { name: '停止居中' });
    expect(await close('a')).toBe(false);
    expect(await close('b')).toBe(true);
    expect(store.getState().documents).toEqual([{ id: 'a', name: '默认项目' }]);
  });

  it('目标跟随运行中阻止关闭，停止后可关闭', async () => {
    const user = userEvent.setup();
    await openDocument();
    render(<TargetFollowWorkspace projectId="default" />);
    await startCentering(user);
    expect(api.start).toHaveBeenCalledOnce();
    expect(await close()).toBe(false);
    expect(store.getState().documents).toEqual([{ id: 'default', name: '默认项目' }]);
    await user.click(screen.getByRole('button', { name: '停止居中' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '目标居中' })).toBeInTheDocument());
    expect(api.stop).toHaveBeenCalledWith('run-1');
    expect(await close()).toBe(true);
    expect(store.getState().documents).toEqual([]);
  });

  it('启动请求尚在途中也算运行中', async () => {
    const user = userEvent.setup();
    const pending = deferred<TargetSnapshot>();
    api.start.mockReturnValue(pending.promise);
    await openDocument();
    render(<TargetFollowWorkspace projectId="default" />);
    await user.click(screen.getByRole('button', { name: '框选目标标记' }));
    await user.click(await screen.findByRole('button', { name: '确认目标标记' }));
    await user.click(screen.getByRole('button', { name: '目标居中' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledOnce());
    expect(await close()).toBe(false);
    await act(async () => { pending.resolve(idle); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByRole('button', { name: '目标居中' })).toBeEnabled());
    expect(await close()).toBe(true);
  });

  it('引擎侧运行自行结束后不再阻止关闭', async () => {
    const user = userEvent.setup();
    await openDocument();
    render(<TargetFollowWorkspace projectId="default" />);
    await startCentering(user);
    expect(await close()).toBe(false);
    api.status.mockResolvedValue({ ...idle, state: 'lost' });
    await waitFor(() => expect(screen.queryByRole('button', { name: '停止居中' })).not.toBeInTheDocument(), { timeout: 2000 });
    await waitFor(async () => expect(await close()).toBe(true));
  });

  it('切换设备后旧设备的运行记录不再阻止关闭', async () => {
    const user = userEvent.setup();
    await openDocument();
    render(<TargetFollowWorkspace projectId="default" />);
    await startCentering(user);
    expect(await close()).toBe(false);
    await act(async () => { useDeviceStore.setState({ activeId: 'dev-2' }); await Promise.resolve(); });
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith('run-1'));
    expect(await close()).toBe(true);
  });

  it('感知标注中阻止关闭，取消标注后可关闭', async () => {
    const user = await renderWithReference();
    await openArrowEditor(user);
    expect(await close()).toBe(false);
    expect(screen.getByRole('application', { name: '箭头设置画面' })).toBeVisible();
    await user.click(within(screen.getByRole('region', { name: '箭头方向设置' })).getByRole('button', { name: /^取消$/ }));
    expect(await close()).toBe(true);
    expect(api.save).not.toHaveBeenCalled();
  });

  it('截取箭头画面中阻止关闭', async () => {
    const user = await renderWithReference();
    const shot = deferred<{ image: string; width: number; height: number }>();
    api.capture.mockReturnValueOnce(shot.promise);
    await user.click(within(heading()).getByRole('button', { name: '重新设置箭头' }));
    await waitFor(() => expect(within(heading()).getByText('正在截取')).toBeVisible());
    expect(await close()).toBe(false);
    await act(async () => { shot.resolve({ image: 'data:image/jpeg;base64,ROI', width: 200, height: 200 }); await Promise.resolve(); });
    await within(heading()).findByRole('application', { name: '箭头设置画面' });
    expect(await close()).toBe(false);
  });

  it('保存与观察进行中都阻止关闭，完成且无未保存修改后可关闭', async () => {
    const user = await renderWithReference();
    const saving = deferred<{ profile: PerceptionProfile }>();
    const observing = deferred<typeof OBSERVATION>();
    api.save.mockReturnValueOnce(saving.promise);
    api.observe.mockReturnValueOnce(observing.promise);
    await completeArrowSample(user, await openArrowEditor(user));
    await waitFor(() => expect(within(heading()).getByText('保存中')).toBeVisible());
    expect(await close()).toBe(false);
    await act(async () => { saving.resolve({ profile: { ...PROFILE, revision: 4 } }); await Promise.resolve(); });
    await waitFor(() => expect(api.observe).toHaveBeenCalledOnce());
    expect(await close()).toBe(false);
    await act(async () => { observing.resolve(OBSERVATION); await Promise.resolve(); });
    await waitFor(() => expect(within(heading()).getByRole('button', { name: '重新测试' })).toBeEnabled());
    expect(await close()).toBe(true);
  });

  describe('未保存的目标配置', () => {
    /** 保存失败后留下 dirty 资料。 */
    async function leaveDirty(): Promise<ReturnType<typeof userEvent.setup>> {
      const user = await renderWithReference();
      api.save.mockRejectedValueOnce(new Error('落盘失败'));
      await completeArrowSample(user, await openArrowEditor(user));
      await waitFor(() => expect(within(heading()).getByRole('alert')).toHaveTextContent('落盘失败'));
      expect(within(heading()).getByText('未保存')).toBeVisible();
      return user;
    }

    it('确认前保留文档与修改，取消后仍可再次关闭', async () => {
      const user = await leaveDirty();
      const closing = closeWithPrompt();
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('当前目标配置尚未保存，关闭将丢弃修改。');
      await user.click(within(dialog).getByRole('button', { name: '取消' }));
      expect(await closing).toBe(false);
      expect(store.getState().documents).toEqual([{ id: 'default', name: '默认项目' }]);
      expect(within(heading()).getByText('未保存')).toBeVisible();
      expect(api.load).toHaveBeenCalledOnce();
      expect(api.save).toHaveBeenCalledTimes(1);
    });

    it('确认放弃后关闭文档，不保存也不重新加载', async () => {
      const user = await leaveDirty();
      const closing = closeWithPrompt();
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '放弃修改并继续' }));
      expect(await closing).toBe(true);
      expect(store.getState().documents).toEqual([]);
      expect(api.save).toHaveBeenCalledTimes(1);
      expect(api.load).toHaveBeenCalledOnce();
    });

    it('干净资料关闭时不弹确认', async () => {
      await renderWithReference();
      expect(await close()).toBe(true);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('同时有标注进行中时不弹确认，直接拒绝', async () => {
      const user = await leaveDirty();
      await openArrowEditor(user);
      expect(await close()).toBe(false);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
  });

  it('框选箭头区域尚未完成时守卫不拦截关闭', async () => {
    useNavigationStore.setState({ requestRoiPick });
    const user = await renderWithReference();
    await user.click(within(heading()).getByRole('button', { name: '重新设置箭头' }));
    expect(useNavigationStore.getState().roiPickActive).toBe(true);
    expect(await close()).toBe(true);
  });
});
