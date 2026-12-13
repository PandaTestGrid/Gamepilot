import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PerceptionProfile } from '@/lib/rpc/nav-perception';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { MapWorkspace } from './MapWorkspace';
import { nav, OBSERVATION, perception, ROI } from './map-workspace.test-fixtures';
import { clickMap, closeDocument, documentsState, loadedWithProfile, mapReady, openDocument, perceptionPanel, perceptionReady, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

async function startAnnotation(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await perceptionReady();
  await user.click(screen.getByRole('button', { name: '重新设置箭头' }));
  return screen.findByRole('application', { name: '箭头设置画面' });
}
async function dirtyProfile(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await waitFor(() => expect(within(perceptionPanel()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
  await user.click(within(perceptionPanel()).getByRole('button', { name: '设置角色箭头' }));
  await screen.findByRole('application', { name: '箭头设置画面' });
  await user.click(within(screen.getByRole('region', { name: '箭头方向设置' })).getByRole('button', { name: /^取消$/ }));
  expect(within(perceptionPanel()).getByText('未保存')).toBeVisible();
}

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 朝向感知配置', () => {
  it('浮层在地图画布左上，不进右栏，打开时不自动框选也不走旧轮廓检测', async () => {
    const user = userEvent.setup();
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await perceptionReady();
    const overlay = screen.getByRole('region', { name: '朝向感知配置' });
    expect(overlay).toHaveClass('absolute', 'left-2', 'top-12', 'w-80', 'overflow-hidden');
    expect(overlay.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'map');
    expect(screen.getByRole('complementary', { name: '当前步骤工作面' })).not.toContainElement(perceptionPanel());
    expect(screen.getByRole('button', { name: '配置朝向感知' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '关闭朝向感知' }));
    expect(screen.queryByRole('region', { name: '朝向感知配置' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '配置朝向感知' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: '配置朝向感知' }));
    expect(perceptionPanel()).toBeVisible();
    expect(nav.facing).not.toHaveBeenCalled();
    expect(perception.observe).not.toHaveBeenCalled();
    expect(useNavigationStore.getState().requestRoiPick).not.toHaveBeenCalled();
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'select');
  });

  it('未设置区域和参考前不能检测，不显示目标管理列表', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.queryByRole('textbox', { name: '新目标名称' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    await waitFor(() => { perceptionPanel(); expect(screen.getByRole('button', { name: '设置角色箭头' })).toBeEnabled(); });
    expect(screen.queryByRole('button', { name: '识别一次' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '连续识别' })).toBeDisabled();
    expect(perception.load).toHaveBeenCalledWith('m1');
    expect(perception.save).not.toHaveBeenCalled();
    expect(nav.facing).not.toHaveBeenCalled();
  });

  it('朝向资料只按这张地图加载', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await waitFor(() => expect(perception.load).toHaveBeenCalledWith('m1'));
    expect(perception.load).toHaveBeenCalledTimes(1);
  });

  it('已配置方向只保留指南针，悬停和键盘焦点展开且不重做检测', async () => {
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await screen.findByTestId('navigation-map');
    perceptionPanel();
    fireEvent.click(await screen.findByRole('button', { name: '识别一次' }));
    await screen.findByText('已识别 · 画面朝向 90.0°');
    const overlay = screen.getByRole('region', { name: '朝向感知配置' });
    fireEvent.pointerLeave(overlay);
    expect(screen.getByRole('img', { name: '朝向指南针' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '识别一次' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '配置朝向感知' })).not.toBeInTheDocument();
    expect(screen.getByTestId('compass-needle')).toHaveAttribute('transform', 'rotate(90 72 72)');
    fireEvent.pointerEnter(overlay);
    expect(screen.getByRole('button', { name: '识别一次' })).toBeVisible();
    fireEvent.pointerLeave(overlay);
    const compact = screen.getByLabelText('展开朝向配置');
    fireEvent.focus(compact);
    const test = screen.getByRole('button', { name: '识别一次' });
    fireEvent.focus(test);
    fireEvent.pointerLeave(overlay);
    expect(test).toBeVisible();
    fireEvent.keyDown(test, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: '识别一次' })).not.toBeInTheDocument();
    expect(compact).toHaveFocus();
    expect(perception.observe).toHaveBeenCalledTimes(1);
  });

  it.each([['not_found', '未找到箭头'], ['ambiguous', '方向不明确'], ['unconfigured', '']] as const)('识别变为 %s 仍保留空指南针，悬停才展开且不额外识别', async (status, label) => {
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await screen.findByTestId('navigation-map');
    perceptionPanel();
    fireEvent.click(await screen.findByRole('button', { name: '识别一次' }));
    await screen.findByText('已识别 · 画面朝向 90.0°');
    perception.observe.mockResolvedValueOnce({ ...OBSERVATION, status, selected: null, candidates: [] });
    fireEvent.click(screen.getByRole('button', { name: '识别一次' }));
    await waitFor(() => expect(screen.queryByTestId('perception-direction')).not.toBeInTheDocument());
    const overlay = screen.getByRole('region', { name: '朝向感知配置' });
    fireEvent.pointerLeave(overlay);
    const compass = screen.getByRole('img', { name: '朝向指南针' });
    expect(compass).toBeVisible();
    expect(compass.querySelector('[data-testid="compass-needle"]')).toBeNull();
    expect(compass.closest('figure')?.querySelector('figcaption')).toBeNull();
    expect(screen.queryByRole('button', { name: '识别一次' })).not.toBeInTheDocument();
    fireEvent.pointerEnter(overlay);
    expect(screen.getByRole('button', { name: '识别一次' })).toBeVisible();
    if (label) expect(within(overlay).getByText(label)).toBeVisible();
    expect(perception.observe).toHaveBeenCalledTimes(2);
  });

  it('检测使用已保存资料，显示同帧快照与人工样本方向，不走 nav.facing', async () => {
    const user = userEvent.setup();
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await perceptionReady();
    await user.click(screen.getByRole('button', { name: '识别一次' }));
    expect(await within(perceptionPanel()).findByText('已识别 · 画面朝向 90.0°')).toBeVisible();
    expect(perception.observe).toHaveBeenCalledWith('m1', { deviceId: 'dev-1' });
    expect(within(perceptionPanel()).getByRole('img', { name: '检测快照' }).querySelector('image')).toHaveAttribute('href', OBSERVATION.image);
    expect(within(perceptionPanel()).getByTestId('perception-direction')).toHaveAttribute('x2', '140');
    expect(nav.facing).not.toHaveBeenCalled();
    expect(screen.queryByRole('spinbutton', { name: '手动角度数值' })).toBeNull();
  });

  it.each([['ambiguous', '方向不明确'], ['not_found', '未找到箭头']] as const)('检测%s不显示旧成功角度', async (status, label) => {
    const user = userEvent.setup();
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await perceptionReady();
    await user.click(screen.getByRole('button', { name: '识别一次' }));
    await within(perceptionPanel()).findByText('已识别 · 画面朝向 90.0°');
    perception.observe.mockResolvedValue({ ...OBSERVATION, status, selected: null, candidates: [] });
    await user.click(screen.getByRole('button', { name: '识别一次' }));
    expect(await within(perceptionPanel()).findByText(label)).toBeVisible();
    expect(within(perceptionPanel()).queryByText(/画面朝向/)).toBeNull();
    expect(within(perceptionPanel()).queryByTestId('perception-direction')).toBeNull();
    expect(within(perceptionPanel()).getByRole('img', { name: '检测快照' })).toBeVisible();
  });

  it('设备未连接时不能识别', async () => {
    useSessionStore.setState({ ready: {}, frames: {} });
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '配置朝向感知' }));
    await waitFor(() => expect(perception.load).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: '识别一次' })).toBeDisabled();
    expect(perception.observe).not.toHaveBeenCalled();
  });
});

describe('地图工作区 · 箭头标注', () => {
  it('关闭浮层的未完成标注先确认，拒绝后保留编辑与未保存资料', async () => {
    loadedWithProfile();
    vi.mocked(useNavigationStore.getState().requestRoiPick).mockResolvedValueOnce([0.1, 0.1, 0.2, 0.2]);
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await screen.findByTestId('navigation-map');
    perceptionPanel();
    fireEvent.click(await screen.findByRole('button', { name: '重新设置箭头' }));
    const editor = await screen.findByRole('application', { name: '箭头设置画面' });
    expect(screen.getAllByTestId('perception-inline-reference')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '关闭朝向感知' }));
    const confirmation = within(await screen.findByRole('alertdialog'));
    fireEvent.click(confirmation.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('application', { name: '箭头设置画面' })).toBe(editor);
    expect(perception.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '关闭朝向感知' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '放弃标注' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '朝向感知配置' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '配置朝向感知' }));
    expect(await screen.findByText('未保存')).toBeVisible();
    expect(perception.save).not.toHaveBeenCalled();
  });

  it('标注使用冻结画面，取消不写盘且恢复地图', async () => {
    const user = userEvent.setup();
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    const editor = await startAnnotation(user);
    expect(editor.querySelector('image')).toHaveAttribute('href', 'data:image/png;base64,FROZEN');
    expect(screen.getByTestId('navigation-map')).toBeVisible();
    expect(within(perceptionPanel()).getByRole('application', { name: '箭头设置画面' })).toBe(editor);
    expect(screen.getAllByRole('application', { name: '箭头设置画面' })).toHaveLength(1);
    expect(nav.capture).toHaveBeenCalledExactlyOnceWith('dev-1', ROI);
    expect(screen.queryByRole('button', { name: '识别一次' })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole('region', { name: '箭头方向设置' })).getByRole('button', { name: /^取消$/ }));
    expect(screen.queryByRole('application', { name: '箭头设置画面' })).toBeNull();
    expect(screen.getByTestId('navigation-map')).toBeVisible();
    expect(perception.save).not.toHaveBeenCalled();
    expect(nav.save).not.toHaveBeenCalled();
  });

  it('标注期间工具条收起，画布点击无效', async () => {
    const user = userEvent.setup();
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await startAnnotation(user);
    const map = screen.getByTestId('navigation-map');
    expect(map).toHaveAttribute('data-tool', 'select');
    expect(screen.queryByRole('complementary', { name: '工具' })).not.toBeInTheDocument();
    clickMap();
    expect(screen.queryByRole('textbox', { name: '路点名称 1' })).not.toBeInTheDocument();
    expect(nav.pixel).not.toHaveBeenCalled();
  });

  it('保存人工样本绑定冻结帧并显式 CAS 保存资料，不重抓或改地图', async () => {
    const user = userEvent.setup();
    loadedWithProfile();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    const editor = await startAnnotation(user);
    vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.load(editor.querySelector('image')!);
    const drag = (x: number, y: number, tx: number, ty: number): void => {
      fireEvent.pointerDown(editor, { clientX: x, clientY: y, pointerId: 1, button: 0 });
      fireEvent.pointerMove(editor, { clientX: tx, clientY: ty, pointerId: 1, button: 0 });
      fireEvent.pointerUp(editor, { clientX: tx, clientY: ty, pointerId: 1, button: 0 });
    };
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    expect(editor.querySelector('polygon')).toBeNull();
    expect(perception.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '矩形' }));
    drag(40, 40, 120, 120);
    expect(screen.getByRole('button', { name: '方向' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '方向' }));
    fireEvent.pointerDown(editor, { clientX: 140, clientY: 80, pointerId: 2, button: 0 });
    await user.click(screen.getByRole('button', { name: '确认并测试' }));
    expect(screen.queryByRole('application', { name: '箭头设置画面' })).toBeNull();
    expect(screen.queryByText('样本 2')).toBeNull();
    await waitFor(() => expect(perception.save).toHaveBeenCalledTimes(1));
    expect(within(perceptionPanel()).getByRole('button', { name: '识别一次' })).toBeEnabled();
    const [id, expectedRevision, saved] = perception.save.mock.calls[0] as [string, number, PerceptionProfile];
    expect(id).toBe('m1');
    expect(expectedRevision).toBe(3);
    expect(saved.targets[0]?.samples[0]).toMatchObject({ image: 'data:image/png;base64,FROZEN', width: 200, height: 200, polygon: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] });
    expect(saved.targets[0]?.samples[0]?.center[0]).toBeCloseTo(0.4);
    expect(saved.targets[0]?.samples[0]?.center[1]).toBeCloseTo(0.4);
    expect(saved.targets[0]?.samples[0]?.tip[0]).toBeCloseTo(0.7);
    expect(saved.targets[0]?.samples[0]?.tip[1]).toBeCloseTo(0.4);
    expect(nav.capture).toHaveBeenCalledTimes(1);
    expect(nav.save).not.toHaveBeenCalled();
    await perceptionReady();
  });

  it('目标区域独立保存到感知资料，不改采集 ROI 或旧朝向配置', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await waitFor(() => expect(within(perceptionPanel()).getByRole('button', { name: '设置角色箭头' })).toBeEnabled());
    await user.click(within(perceptionPanel()).getByRole('button', { name: '设置角色箭头' }));
    expect(await within(perceptionPanel()).findByRole('application', { name: '箭头设置画面' })).toBeVisible();
    expect(nav.capture).toHaveBeenCalledWith('dev-1', ROI);
    expect(perception.save).not.toHaveBeenCalled();
    expect(nav.save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('minimap-roi-preview')).toBeNull();
  });
});

describe('地图工作区 · 关闭文档时的朝向感知配置', () => {
  it('有未保存配置时关闭前先保存，成功后关闭，不弹丢弃确认', async () => {
    const user = userEvent.setup();
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await dirtyProfile(user);
    expect(await closeDocument('m1')).toBe(true);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(perception.save).toHaveBeenCalledTimes(1);
    const [id, revision, saved] = perception.save.mock.calls[0] as [string, number, PerceptionProfile];
    expect(id).toBe('m1');
    expect(revision).toBe(0);
    expect(saved.roi).toEqual(ROI);
    expect(documentsState().documents).toEqual([]);
  });

  it('保存失败时保留文档与未保存配置，修好后再关闭', async () => {
    const user = userEvent.setup();
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await dirtyProfile(user);
    perception.save.mockRejectedValueOnce(new Error('资料保存失败'));
    expect(await closeDocument('m1')).toBe(false);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(documentsState().documents).toHaveLength(1);
    expect(within(perceptionPanel()).getByText('未保存')).toBeVisible();
    expect(await closeDocument('m1')).toBe(true);
    expect(perception.save).toHaveBeenCalledTimes(2);
    expect(documentsState().documents).toEqual([]);
  });

  it('没有改动时直接关闭，不写感知资料', async () => {
    loadedWithProfile();
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await perceptionReady();
    expect(await closeDocument('m1')).toBe(true);
    expect(perception.save).not.toHaveBeenCalled();
  });

  it('标注未完成时拒绝关闭，保留标注与未保存资料', async () => {
    const user = userEvent.setup();
    loadedWithProfile();
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    const editor = await startAnnotation(user);
    expect(await closeDocument('m1')).toBe(false);
    expect(screen.getByRole('application', { name: '箭头设置画面' })).toBe(editor);
    expect(perception.save).not.toHaveBeenCalled();
    expect(documentsState().documents).toHaveLength(1);
  });
});
