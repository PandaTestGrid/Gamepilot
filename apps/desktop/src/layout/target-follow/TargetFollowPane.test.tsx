vi.mock('@/features/device/screen/screen-portal-host', () => ({ useScreenPortalHost: () => document.body }));
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session.store';
import { TargetFollowPane } from './TargetFollowPane';
const api = vi.hoisted(() => ({ capture: vi.fn(), start: vi.fn(), status: vi.fn(), stop: vi.fn(), pick: vi.fn() }));
vi.mock('@/lib/rpc/nav', () => ({ captureNavFrame: api.capture }));
vi.mock('@/lib/rpc/nav-target', () => ({ startTargetFollow: api.start, statusTargetFollow: api.status, stopTargetFollow: api.stop }));
vi.mock('@/stores/navigation.store', () => ({ useNavigationStore: { getState: () => ({ requestRoiPick: api.pick }) } }));
beforeEach(() => { vi.clearAllMocks(); useSessionStore.setState({ ready: { d: true } }); api.capture.mockResolvedValue({ image: 'data:image/png;base64,FROZEN', width: 800, height: 450 }); });
it('target following needs no map or route and binds selection to a frozen frame', async () => {
  render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  expect(screen.getByRole('button', { name: '开始目标跟随' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '框选目标标记' }));
  await screen.findByRole('img', { name: '目标参考帧' });
  expect(api.capture).toHaveBeenCalledWith('d');
  expect(api.pick).not.toHaveBeenCalled();
  expect(api.start).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '确认目标标记' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '取消框选' }));
  await waitFor(() => expect(screen.queryByRole('img', { name: '目标参考帧' })).not.toBeInTheDocument());
});
it('groups controls separately and gives one actionable readiness reason', () => {
  render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  expect(screen.getByRole('region', { name: '目标跟踪模块' })).toBeInTheDocument();
  expect(screen.getByText('识别设置').closest('details')).not.toHaveAttribute('open');
  expect(within(screen.getByRole('region', { name: '目标跟踪模块' })).getByRole('status')).toHaveTextContent('未选择目标标记');
  expect(screen.queryByText(/^目标区域/)).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' })).toBeDisabled();
});
it('uses keyboard mapping without manual joystick or camera selection', () => {
  render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  expect(screen.getByLabelText('当前键盘映射')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '目标居中' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: '选取对齐目标' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '框选摇杆区域' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '框选视角拖动区域' })).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: '视角横向反转' })).not.toBeInTheDocument();
  expect(api.pick).not.toHaveBeenCalled();
});
it('keeps the standalone depth panel outside configuration and the live screen portal', () => {
  useSessionStore.setState({ frames: { d: { imageUrl: 'blob:live', index: 1, ts: 1, resolution: [800, 450], node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [] } } });
  render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  const config = screen.getByRole('complementary', { name: '目标跟随配置' });
  expect(within(config).getByRole('button', { name: '框选目标标记' })).toBeInTheDocument();
  expect(screen.getByLabelText('目标跟随画面')).toHaveClass('absolute', 'pointer-events-none');
  expect(screen.queryByRole('img', { name: '目标跟随实时画面' })).not.toBeInTheDocument();
  const depth = screen.getByRole('region', { name: '深度预览面板' });
  expect(config).not.toContainElement(depth);
  expect(screen.getByLabelText('目标跟随画面')).not.toContainElement(depth);
  expect(within(depth).getByRole('button', { name: '开始深度预览' })).toBeInTheDocument();
  expect(within(config).queryByRole('button', { name: /深度预览/ })).not.toBeInTheDocument();
});
it('opens depth on the supplied central work surface rather than over configuration', () => {
  const host = document.createElement('div'); document.body.append(host);
  const view = render(<TargetFollowPane deviceId="d" depthHost={host} />);
  expect(host).toContainElement(screen.getByRole('region', { name: '深度预览面板' }));
  expect(screen.getByRole('complementary', { name: '目标跟随配置' })).not.toContainElement(screen.getByRole('region', { name: '深度预览面板' }));
  view.unmount(); host.remove();
});
it('uses compact black configuration surfaces without resizing the depth dock', () => {
  render(<TargetFollowPane deviceId="d" />);
  const config = screen.getByRole('complementary', { name: '目标跟随配置' });
  expect(config).toHaveClass('bg-canvas');
  expect(config).not.toHaveClass('bg-panel');
  expect(screen.getByText('目标跟踪').closest('header')).toHaveClass('h-5', 'bg-raised', 'border-b');
  for (const name of ['识别设置', '移动跟随']) {
    expect(screen.getByText(name)).toHaveClass('min-h-5', 'bg-raised', 'focus-visible:outline-brand');
  }
  for (const name of ['框选目标标记', '目标居中', '监控自动校正']) {
    expect(screen.getByRole('button', { name })).toHaveClass('h-6', 'focus-visible:outline-brand');
  }
  fireEvent.click(screen.getByText('移动跟随'));
  expect(screen.getByRole('spinbutton', { name: '目标跟随时限' })).toHaveClass('h-6', 'bg-canvas');
  expect(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: '跟随时使用避障' }).closest('label')).toHaveClass('min-h-6');
  fireEvent.click(screen.getByText('识别设置'));
  expect(screen.getByRole('button', { name: '框选屏蔽区域' })).toHaveClass('h-6');
  for (const input of screen.getAllByRole('spinbutton')) expect(input).toHaveClass('h-6');
  expect(screen.getByRole('region', { name: '深度预览面板' })).toHaveClass('bg-canvas');
});
it('does not start before the target and mapped controls are ready', () => {
  render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  expect(screen.getByRole('button', { name: '开始目标跟随' })).toBeDisabled();
});
