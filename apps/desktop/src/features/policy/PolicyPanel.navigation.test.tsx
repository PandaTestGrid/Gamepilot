import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/policy/policy-rpc', () => ({
  policyGet: vi.fn(), policySave: vi.fn(), policyRunStart: vi.fn(),
  policyRunStop: vi.fn(), policyRunStatus: vi.fn(),
}));
const maps = vi.hoisted(() => ({ list: vi.fn(), load: vi.fn() }));
vi.mock('@/lib/rpc/nav', () => ({ listNavMaps: maps.list, loadNavMap: maps.load }));
import { PolicyPanel } from './PolicyPanel';
import { WorkflowRunControl } from '@/layout/run/WorkflowRunControl';
import { policyGet, policySave, policyRunStart, policyRunStatus, policyRunStop } from '@/lib/policy/policy-rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useEventStore } from '@/stores/event.store';
import { useToastStore } from '@/stores/toast.store';
import type { PolicyDoc, PolicyNode } from '@/lib/policy/types';

const mapId = 'a'.repeat(32);
const tracking = { roi: [0.1, 0.1, 0.2, 0.2], anchor: [0.5, 0.5], scale: 1, minScore: 0.65, rotating: false };
const locate = { type: 'nav_locate', map_id: mapId, tracking, timeout_ms: 10000 };
const move = { type: 'nav_move_to', map_id: mapId, waypoint_id: 'destination', tracking,
  joystick: { center: [0.2, 0.8], radius: 0.1 },
  follow: { tolerance: 12, lookahead: 30, stuckSeconds: 5, maxSeconds: 120, steeringMode: 'north-up', directionOffset: 0 },
  calibrated: true, margin: 2, grid_size: 4, timeout_ms: 30000 };
const leaf = (id: string, action: Record<string, unknown>): PolicyNode => ({ id, type: 'skill', label: '', claim: [], params: { action }, children: [] });
function documentFixture(calibrated = true): PolicyDoc {
  return { version: 1, name: '导航验收', meta: {}, root: { id: 'root', type: 'sequence', label: '定位后移动', claim: [], params: {}, children: [leaf('locate', locate), leaf('move', { ...move, calibrated })] } };
}
let saved: unknown;
const idle = { running: false, workflowRoot: '/navigation', runId: '', status: 'idle' };
const toastText = (): string => useToastStore.getState().toasts.map(item => item.message).join('\n');
async function selectNode(id: string) {
  await act(async () => {
    fireEvent.keyDown(screen.getByTestId(`policy-node-${id}`), { key: 'Enter' });
    await Promise.resolve();
  });
  return within(screen.getByTestId('policy-inspector'));
}
function savedAction(id: string): Record<string, unknown> {
  const doc = saved as { root: PolicyNode };
  const find = (node: PolicyNode): PolicyNode | undefined => node.id === id ? node : node.children?.map(find).find(Boolean);
  return find(doc.root)!.params.action as Record<string, unknown>;
}
function panel() {
  return render(<><PolicyPanel /><WorkflowRunControl kind="policy" /></>);
}
beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  saved = documentFixture();
  useDeviceStore.setState({ activeId: 'mock-device' });
  useSessionStore.setState({ currentWorkflow: { root: '/navigation', name: '导航验收' } as never });
  useEventStore.setState({ events: {}, filter: 'all', seq: 0 });
  useToastStore.setState({ toasts: [] });
  vi.mocked(policyGet).mockImplementation(() => Promise.resolve({ exists: true, path: '/navigation/policy.json', policy: saved }));
  vi.mocked(policySave).mockImplementation(policy => {
    saved = policy;
    return Promise.resolve({ ok: true, path: '/navigation/policy.json', policy });
  });
  vi.mocked(policyRunStatus).mockResolvedValue(idle);
  vi.mocked(policyRunStart).mockResolvedValue({ ...idle, running: true, runId: 'navigation-run', status: 'running' });
  vi.mocked(policyRunStop).mockResolvedValue(idle);
  maps.list.mockResolvedValue({ maps: [{ id: mapId, name: '已保存地图' }] });
  maps.load.mockResolvedValue({ map: { id: mapId, name: '已保存地图', waypoints: [{ id: 'destination', name: '已保存终点' }] } });
});

describe('PolicyPanel navigation acceptance', () => {
  it('renders locate → move, autosaves inspector edits and restores structured configuration on remount', async () => {
    const view = panel();
    await screen.findByTestId('policy-node-locate');
    expect(screen.getByTestId('policy-node-move')).toBeInTheDocument();
    let inspector = await selectNode('locate');
    expect(inspector.getByLabelText('动作类型')).toHaveValue('nav_locate');
    expect(await inspector.findByRole('option', { name: '已保存地图' })).toBeInTheDocument();
    fireEvent.change(inspector.getByLabelText('地图比例'), { target: { value: '1.25' } });
    await waitFor(() => expect(savedAction('locate').tracking).toEqual({ ...tracking, scale: 1.25 }));

    inspector = await selectNode('move');
    expect(inspector.getByLabelText('动作类型')).toHaveValue('nav_move_to');
    expect(await inspector.findByRole('option', { name: '已保存终点' })).toBeInTheDocument();
    expect(inspector.getByLabelText('已验证摇杆方向')).toBeChecked();
    fireEvent.change(inspector.getByLabelText('摇杆半径'), { target: { value: '0.12' } });
    expect(inspector.getByLabelText('已验证摇杆方向')).not.toBeChecked();
    await waitFor(() => expect(savedAction('move')).toMatchObject({ joystick: { center: [0.2, 0.8], radius: 0.12 }, calibrated: false }));
    fireEvent.click(inspector.getByLabelText('已验证摇杆方向'));
    await waitFor(() => expect(savedAction('move').calibrated).toBe(true));
    const persistedMove = savedAction('move');
    view.unmount();

    panel();
    await screen.findByTestId('policy-node-move');
    inspector = await selectNode('move');
    expect(inspector.getByLabelText('摇杆半径')).toHaveValue(0.12);
    expect(inspector.getByLabelText('已验证摇杆方向')).toBeChecked();
    expect(inspector.getByLabelText('方向模式')).toHaveValue('north-up');
    expect(savedAction('move')).toEqual(persistedMove);
    inspector = await selectNode('locate');
    expect(inspector.getByLabelText('地图比例')).toHaveValue(1.25);
    expect(policyGet).toHaveBeenCalledTimes(2);
    expect(policyRunStart).not.toHaveBeenCalled();
  });

  it('rejects uncalibrated run, then flushes the confirmed structured draft before starting', async () => {
    saved = documentFixture(false);
    panel();
    await screen.findByTestId('policy-node-move');
    const start = screen.getByRole('button', { name: '运行策略' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(toastText()).toContain('请先验证摇杆方向并确认校准'));
    expect(policyRunStart).not.toHaveBeenCalled();
    expect(policySave).not.toHaveBeenCalled();

    const inspector = await selectNode('move');
    expect(await inspector.findByRole('option', { name: '已保存终点' })).toBeInTheDocument();
    fireEvent.change(inspector.getByLabelText('导航超时（毫秒）'), { target: { value: '45000' } });
    fireEvent.click(inspector.getByLabelText('已验证摇杆方向'));
    fireEvent.click(start);
    await screen.findByRole('button', { name: '停止策略' });
    expect(policyRunStart).toHaveBeenCalledWith({ deviceId: 'mock-device', workflowRoot: '/navigation' });
    expect(savedAction('move')).toEqual({ ...move, timeout_ms: 45000 });
    const saveOrder = vi.mocked(policySave).mock.invocationCallOrder.at(-1)!;
    expect(saveOrder).toBeLessThan(vi.mocked(policyRunStart).mock.invocationCallOrder[0]!);
    expect(inspector.getByLabelText('摇杆半径')).toBeDisabled();
  });
});
