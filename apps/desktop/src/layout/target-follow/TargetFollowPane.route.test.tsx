vi.mock('@/features/device/screen/screen-portal-host', () => ({ useScreenPortalHost: () => document.body }));
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import type { TargetForwardOnlyConfig, TargetRouteView } from '@/lib/rpc/nav-target';
import { defaultAvoidance, type AvoidanceConfig } from '../../lib/rpc/avoidance-types';
import { loadSegmentationConfig } from './segmentation/segmentation-config-storage';
import type { SegmentationConfig } from './segmentation/use-segmentation-preview';
import { TargetFollowPane } from './TargetFollowPane';

const api = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), snapshot: null as Record<string, unknown> | null }));
vi.mock('./config/use-target-follow', () => ({ useTargetFollow: () => ({ start: api.start, stop: api.stop, busy: false, snapshot: api.snapshot, error: '' }) }));
vi.mock('./segmentation/segmentation-config-storage', () => ({ loadSegmentationConfig: vi.fn() }));
// The real panel is covered elsewhere; this stand-in lets a test do what the user does in it.
vi.mock('./route/TargetDepthPanel', () => ({
  TargetDepthPanel: (props: { onAvoidanceConfigChange?: (config: AvoidanceConfig) => void; onFeetChange?: (feet: readonly [number, number]) => void; engine?: TargetRouteView | null; backend?: string; groundSource?: string }) => <div role="region" aria-label="深度预览面板">
    <button onClick={() => props.onAvoidanceConfigChange?.({ ...defaultAvoidance, nearThreshold: 31 })}>配置避障</button>
    <button onClick={() => props.onFeetChange?.([.4, .9])}>标记起点</button>
    <output aria-label="预览地面来源">{props.groundSource}</output><output aria-label="引擎状态">{props.engine === undefined ? '本地' : props.engine === null ? '等待' : '引擎'}</output>
  </div>,
}));

const segmentation = (over: Partial<SegmentationConfig> = {}): SegmentationConfig => ({
  mode: 'yoloe', conf: .25, textPrompts: [{ label: 'nav-ground', text: 'stone ground' }], examples: [],
  categories: [{ id: 'nav-ground', name: '地面', purpose: 'walkable' }, { id: 'wall', name: '墙', purpose: 'obstacle' }], ...over,
});
const view = (): TargetRouteView => ({
  status: 'ok', reason: '', goal: [.5, .2], points: [[.5, .9], [.5, .2]], startConnector: null, perspective: null, grid: null, groundMesh: '', inferredGroundMesh: '',
  size: [640, 360], depthSize: [256, 144], command: [0, -1], ageMs: 50, latencyMs: 200, timings: { depthMs: 120, segmentationMs: 340, segmentationWaitMs: 0, planMs: 8, cycleMs: 520 }, control: null, depthImage: 'data:image/png;base64,D', avoidanceImage: 'data:image/png;base64,A',
  avoidance: { left: { distance: 1, blockedRatio: 0, warningRatio: 0, validRatio: 1 }, center: { distance: 1, blockedRatio: 0, warningRatio: 0, validRatio: 1 }, right: { distance: 1, blockedRatio: 0, warningRatio: 0, validRatio: 1 }, decision: 'forward', reason: 'center_clear' },
});
const routeButton = () => screen.getByRole('button', { name: '沿路线前进' });
const open = () => { render(<TargetFollowPane deviceId="d" />); fireEvent.click(screen.getByText('移动跟随')); };
const choose = (value: string) => fireEvent.change(screen.getByLabelText('地面来源'), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks(); api.snapshot = null; localStorage.clear();
  useSessionStore.setState({ ready: { d: true } });
  useGameProfileStore.setState({ activeId: 'p', profiles: [{ id: 'p', name: '映射', packageName: '', note: '', joystick: { enabled: true, centerX: .2, centerY: .7, radius: .1 }, camera: { centerX: .8, centerY: .4 } }] });
  vi.mocked(loadSegmentationConfig).mockReturnValue({ config: segmentation(), error: null });
});

it('does not start until direction is confirmed, avoidance is configured and the feet are marked', () => {
  open();
  const hint = () => screen.getByLabelText('沿路线前进条件');
  expect(routeButton()).toBeDisabled();
  expect(hint()).toHaveTextContent('请确认控制方向');
  fireEvent.click(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' }));
  expect(hint()).toHaveTextContent('请先在深度预览中配置避障参数');
  fireEvent.click(screen.getByText('配置避障'));
  expect(hint()).toHaveTextContent('请先在深度预览中标记人物起点');
  expect(routeButton()).toBeDisabled();
  fireEvent.click(screen.getByText('标记起点'));
  expect(routeButton()).toBeEnabled();
  expect(screen.queryByLabelText('沿路线前进条件')).not.toBeInTheDocument();
  expect(api.start).not.toHaveBeenCalled();
});

it('starts with the user own feet, categories and avoidance settings, not defaults', () => {
  open(); choose('segmentation');
  fireEvent.click(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' }));
  fireEvent.click(screen.getByText('配置避障'));
  fireEvent.click(screen.getByText('标记起点'));
  fireEvent.click(routeButton());
  expect(api.start).toHaveBeenCalledTimes(1);
  const config = api.start.mock.calls[0]![0] as TargetForwardOnlyConfig;
  expect(config).toMatchObject({ deviceId: 'd', forwardOnly: true, calibrated: true });
  expect(config.avoidance).toMatchObject({ backend: 'auto', config: { nearThreshold: 31 } });
  expect(config.routeFollow).toMatchObject({ feet: [.4, .9], groundClasses: ['nav-ground'], blockedClasses: ['wall'] });
  expect(config.routeFollow?.segmentation).toMatchObject({ mode: 'yoloe', textPrompts: [{ label: 'nav-ground', text: 'stone ground' }] });
  expect(config).not.toHaveProperty('targetRoi');
});

it('refuses to start and says why when the saved segmentation config is unusable', () => {
  vi.mocked(loadSegmentationConfig).mockReturnValue({ config: segmentation({ textPrompts: [{ label: 'nav-ground', text: '' }] }), error: null });
  open(); choose('segmentation');
  fireEvent.click(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' }));
  fireEvent.click(screen.getByText('配置避障'));
  fireEvent.click(screen.getByText('标记起点'));
  fireEvent.click(routeButton());
  expect(api.start).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('请先配置分割地面类别');
});

it('hands the depth panel the engine route only while a route run is active', () => {
  open();
  expect(screen.getByLabelText('引擎状态')).toHaveTextContent('本地');
  fireEvent.click(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' }));
  fireEvent.click(screen.getByText('配置避障'));
  fireEvent.click(screen.getByText('标记起点'));
  api.snapshot = { runId: 'r', active: true, state: 'following', error: null, route: view() };
  fireEvent.click(routeButton());
  expect(screen.getByLabelText('引擎状态')).toHaveTextContent('引擎');
});

it('offers the three ground sources and defaults to geometry', () => {
  open();
  const select = screen.getByLabelText<HTMLSelectElement>('地面来源');
  expect([...select.options].map(option => option.textContent)).toEqual(['分割', '几何', '融合']);
  expect(select.value).toBe('geometry');
});

it('starts with no segmentation involved by default: no model configuration is read or sent', () => {
  open();
  fireEvent.click(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' }));
  fireEvent.click(screen.getByText('配置避障'));
  fireEvent.click(screen.getByText('标记起点'));
  vi.mocked(loadSegmentationConfig).mockClear();
  fireEvent.click(routeButton());
  const config = api.start.mock.calls[0]![0] as TargetForwardOnlyConfig;
  expect(config.routeFollow).toEqual({ feet: [.4, .9], groundSource: 'geometry' });
  expect(loadSegmentationConfig).not.toHaveBeenCalled();
});

it('geometry starts even when the segmentation configuration is unusable', () => {
  vi.mocked(loadSegmentationConfig).mockReturnValue({ config: segmentation({ textPrompts: [{ label: 'nav-ground', text: '' }] }), error: null });
  open();
  fireEvent.click(screen.getByRole('checkbox', { name: '已确认画面前向与摇杆方向' }));
  fireEvent.click(screen.getByText('配置避障'));
  fireEvent.click(screen.getByText('标记起点'));
  fireEvent.click(routeButton());
  expect(api.start).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('remembers the chosen ground source across reloads', () => {
  const first = render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  choose('fused');
  first.unmount();
  render(<TargetFollowPane deviceId="d" />);
  fireEvent.click(screen.getByText('移动跟随'));
  expect(screen.getByLabelText<HTMLSelectElement>('地面来源').value).toBe('fused');
});

it('falls back to geometry when the remembered value is not a ground source', () => {
  localStorage.setItem('gamepilot.nav.groundSource.v1', 'magic');
  open();
  expect(screen.getByLabelText<HTMLSelectElement>('地面来源').value).toBe('geometry');
});

it('hands the chosen ground source to the depth preview so it shows what the run will use', () => {
  open();
  fireEvent.change(screen.getByLabelText('地面来源'), { target: { value: 'fused' } });
  expect(screen.getByLabelText('预览地面来源')).toHaveTextContent('fused');
});
