import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session.store';
import type * as DepthRpc from '@/lib/rpc/depth';
import type { RoutePreviewRequest } from '@/lib/rpc/nav-route';
import type { TargetRouteView } from '@/lib/rpc/nav-target';
import { DepthPreview } from './DepthPreview';
const api = vi.hoisted(() => ({ estimate: vi.fn(), frame: vi.fn(), put: vi.fn(), release: vi.fn(), preview: vi.fn(), build: vi.fn<(device: string, feet: readonly [number, number] | null, source?: string) => unknown>() }));
vi.mock('@/lib/rpc/nav-route', () => ({ navRoutePreview: api.preview }));
vi.mock('../route/route-follow-request', () => ({ buildRouteFollow: api.build }));
vi.mock('./depth-preview-frame', () => ({ depthPreviewFrame: api.frame }));
vi.mock('@/lib/rpc/depth', async (original) => ({ ...await original<typeof DepthRpc>(), depthEstimate: api.estimate, depthRelease: api.release }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ createImageData: () => ({ data: new Uint8ClampedArray(8) }), putImageData: api.put } as unknown as CanvasRenderingContext2D);
  useSessionStore.setState({ ready: { d: true }, frames: { d: { imageUrl: 'blob:latest', index: 1, ts: 1, resolution: [2, 1], node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [] } } });
  api.frame.mockResolvedValue('data:image/jpeg;base64,test');
  api.build.mockImplementation((_device, feet) => feet ? { routeFollow: { feet, groundClasses: ['nav-ground'], blockedClasses: [], segmentation: { mode: 'semantic', conf: .25, textPrompts: [], examples: [] } } } : { error: '请先在深度预览中标记人物起点' });
  api.estimate.mockResolvedValue({ width: 2, height: 1, depth: btoa(String.fromCharCode(...new Uint8Array(new Float32Array([0, 1]).buffer))), model: 'small.onnx', imageWidth: 2, imageHeight: 1 });
});
it('plans the route in the engine from the marked feet, on the same frame as the depth', async () => {
  api.preview.mockResolvedValue(engineView({ command: [0, 0] }));
  const view = render(<DepthPreview deviceId="d" active feetMarker={[.4, .9]} />);
  expect(api.preview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => {});
  expect(api.preview).toHaveBeenCalledTimes(1);
  const request = api.preview.mock.calls[0]![0] as RoutePreviewRequest;
  expect(request.image).toBe('data:image/jpeg;base64,test');
  expect(request.routeFollow).toMatchObject({ feet: [.4, .9], groundClasses: ['nav-ground'] });
  expect(request.avoidance.backend).toBe('auto');
  expect(request.avoidance.config.nearThreshold).toBe(25);
  expect(api.build).toHaveBeenCalledWith('d', [.4, .9], 'geometry');
  // One engine call returns the depth, the avoidance judgement and the route; nothing is inferred twice.
  expect(api.estimate).not.toHaveBeenCalled();
  expect(screen.getByRole('img', { name: '相对深度图，亮处近、暗处远' })).toHaveAttribute('src', 'data:image/png;base64,ENGINE');
  expect(screen.getByRole('img', { name: '避障判定：红色近障，黄色预警' })).toHaveAttribute('src', 'data:image/png;base64,JUDGE');
  expect(screen.getByLabelText('深度规划路线')).toBeInTheDocument();
  expect(screen.getByLabelText('路线终点')).toBeInTheDocument();
  expect(screen.getByLabelText('引擎耗时')).toHaveTextContent('深度 120');
  expect(screen.queryByLabelText('当前按键')).not.toBeInTheDocument(); // a preview holds no keys
  expect(screen.getByRole('button', { name: '障碍阈值' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '规划路线' }));
  expect(screen.queryByLabelText('深度规划路线')).not.toBeInTheDocument();
  view.unmount();
});
it('without marked feet it still shows depth and the avoidance judgement and says what is missing', async () => {
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => {});
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.estimate).toHaveBeenCalledWith('data:image/jpeg;base64,test', 256, undefined, 280, 'auto', 'png', expect.any(Object));
  expect(screen.getByRole('status')).toHaveTextContent('请先在深度预览中标记人物起点');
  expect(screen.queryByLabelText('深度规划路线')).not.toBeInTheDocument();
  view.unmount();
});
it('falls back to plain depth when the engine route call fails, and shows the error', async () => {
  api.preview.mockRejectedValue(new Error('分割预览忙，请稍后重试'));
  const view = render(<DepthPreview deviceId="d" active feetMarker={[.4, .9]} />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => {});
  expect(api.estimate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status')).toHaveTextContent('分割预览忙');
  view.unmount();
});
it('仅显式开始时请求深度和绘制图像', async () => {
  const view = render(<DepthPreview deviceId="d" active />);
  expect(api.estimate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(api.estimate).toHaveBeenCalledWith('data:image/jpeg;base64,test', 256, undefined, 280, 'auto', 'png', expect.objectContaining({ nearThreshold: 25, warningThreshold: 40 }));
  expect(screen.queryByLabelText('深度耗时')).not.toBeInTheDocument();
  expect(api.put).toHaveBeenCalled();
  const grid = screen.getByRole('button', { name: '距离网格' });
  expect(grid).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('img', { name: '相对距离网格，0近100远' })).not.toBeInTheDocument();
  fireEvent.click(grid);
  expect(grid).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('img', { name: '相对距离网格，0近100远' })).toBeInTheDocument();
  fireEvent.click(grid);
  expect(screen.queryByRole('img', { name: '相对距离网格，0近100远' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '停止深度预览' }));
  view.unmount();
  await act(async () => { await Promise.resolve(); });
  expect(api.release).toHaveBeenCalled();
});
it('选择 GPU 后显式传递设备，不显示推理调试指标', async () => {
  api.estimate.mockResolvedValue({ width: 2, height: 1, depth: btoa(String.fromCharCode(...new Uint8Array(new Float32Array([0, 1]).buffer))), model: 'small.onnx', provider: 'DmlExecutionProvider', backend: 'gpu', imageWidth: 2, imageHeight: 1 });
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '深度推理设备：自动' }));
  fireEvent.change(screen.getByLabelText('深度推理设备'), { target: { value: 'gpu' } });
  expect(api.estimate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(api.estimate).toHaveBeenCalledWith('data:image/jpeg;base64,test', 256, undefined, 280, 'gpu', 'png', expect.objectContaining({ nearThreshold: 25, warningThreshold: 40 }));
  expect(screen.queryByLabelText('实际推理后端')).not.toBeInTheDocument();
  expect(screen.queryByText('small.onnx')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('深度推理设备'), { target: { value: 'cpu' } });
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeInTheDocument();
  expect(screen.queryByLabelText('实际推理后端')).not.toBeInTheDocument();
  view.unmount();
});

it('压缩预览直接显示图片，不解码或重绘 float32', async () => {
  api.estimate.mockResolvedValue({ width: 2, height: 1, image: 'data:image/png;base64,test', model: 'small.onnx', imageWidth: 2, imageHeight: 1 });
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByRole('img', { name: '相对深度图，亮处近、暗处远' })).toHaveAttribute('src', 'data:image/png;base64,test');
  expect(api.put).not.toHaveBeenCalled();
  view.unmount();
});

it('保留深度颜色判定，改参数立即隐藏旧判定，不显示方向调试文本', async () => {
  const sector = { distance: 20, blockedRatio: .3, warningRatio: .4, validRatio: .8 };
  api.estimate.mockResolvedValue({ width: 2, height: 1, image: 'data:image/png;base64,depth', avoidanceImage: 'data:image/png;base64,judgment', avoidance: { left: sector, center: sector, right: sector, decision: 'left' }, model: 'small.onnx' });
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByRole('img', { name: '避障判定：红色近障，黄色预警' })).toHaveAttribute('src', 'data:image/png;base64,judgment');
  expect(screen.getByLabelText('深度颜色图例')).toHaveTextContent('近障预警');
  expect(screen.queryByLabelText('画面避障判定')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '障碍阈值' }));
  fireEvent.keyDown(screen.getByRole('slider', { name: '近障阈值' }), { key: 'ArrowUp' });
  expect(screen.queryByRole('img', { name: '避障判定：红色近障，黄色预警' })).not.toBeInTheDocument();
  expect(screen.queryByText('等待当前参数判定')).not.toBeInTheDocument();
  view.unmount();
});
it('清除屏蔽区后传给推理，并可在停止状态重新标记', async () => {
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '角色屏蔽区' }));
  fireEvent.keyDown(screen.getByLabelText('深度区域编辑'), { key: 'Delete' });
  expect(api.estimate).not.toHaveBeenCalled();
  expect(screen.getByLabelText('深度区域编辑')).toBeInTheDocument();
  expect(screen.getByRole('img', { name: '深度区域编辑参考画面' })).toHaveAttribute('src', 'blob:latest');
  fireEvent.keyDown(screen.getByLabelText('深度区域编辑'), { key: 'Escape' });
  expect(screen.queryByLabelText('深度区域编辑')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(api.estimate).toHaveBeenCalledWith('data:image/jpeg;base64,test', 256, undefined, 280, 'auto', 'png', expect.objectContaining({ maskEnabled: false }));
  view.unmount();
});

it('快照尚未返回时停止，不再提交模型推理', async () => {
  let resolve: (value: string) => void = () => {};
  api.frame.mockReturnValueOnce(new Promise<string>((done) => { resolve = done; }));
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('button', { name: '停止深度预览' }));
  await act(async () => { resolve('data:image/jpeg;base64,old'); await Promise.resolve(); });
  expect(api.estimate).not.toHaveBeenCalled();
  view.unmount();
});

it('浮动工具按组显示，配置按需展开且不自动启动', () => {
  const parentPointer = vi.fn();
  const view = render(<div onPointerDown={parentPointer}><DepthPreview deviceId="d" active /></div>);
  expect(screen.getByRole('toolbar', { name: '深度预览工具' })).toBeInTheDocument();
  for (const name of ['深度运行', '推理设备', '深度配置']) expect(screen.getByRole('group', { name })).toBeInTheDocument();
  expect(screen.queryByLabelText('自动避障配置')).not.toBeInTheDocument();
  const settings = screen.getByRole('button', { name: '障碍阈值' });
  fireEvent.pointerDown(settings);
  fireEvent.click(settings);
  expect(parentPointer).not.toHaveBeenCalled();
  expect(settings).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('region', { name: '障碍阈值菜单' })).toHaveClass('absolute', 'right-11', 'overflow-auto');
  expect(screen.getAllByRole('slider')).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: '前方检测区' }));
  expect(within(screen.getByRole('region', { name: '前方检测区菜单' })).getByRole('slider', { name: '检测上边界' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '角色屏蔽区' }));
  expect(screen.getByRole('slider', { name: '屏蔽下边界' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '清除角色屏蔽区' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '标记角色屏蔽区' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('深度区域编辑')).toHaveFocus();
  fireEvent.keyDown(screen.getByLabelText('深度区域编辑'), { key: 'Backspace' });
  expect(screen.queryByLabelText('屏蔽区左上角')).not.toBeInTheDocument();
  fireEvent.click(settings);
  expect(screen.queryByRole('button', { name: /试运行|急停|恢复默认/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/摇杆|运行时长|障碍检测详情/)).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('slider', { name: '近障阈值' }), { key: 'ArrowUp' });
  expect(api.estimate).not.toHaveBeenCalled();
  fireEvent.click(settings);
  expect(screen.queryByLabelText('自动避障配置')).not.toBeInTheDocument();
  view.unmount();
});

it('不可用时禁用所有入口，恢复后仍须显式开始', async () => {
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  view.rerender(<DepthPreview deviceId="d" active={false} />);
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '障碍阈值' })).toBeDisabled();
  view.rerender(<DepthPreview deviceId="d" active />);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeEnabled();
  expect(api.estimate).toHaveBeenCalledTimes(1);
  expect(api.release).toHaveBeenCalledTimes(1);
  view.unmount();
});

it('未连接设备时禁用启动', () => {
  useSessionStore.setState({ ready: {} });
  render(<DepthPreview deviceId="d" active />);
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeDisabled();
});
it('切出工作区后丢弃尚未完成的结果', async () => {
  let resolve: (value: unknown) => void = () => {};
  api.estimate.mockReturnValue(new Promise((done) => { resolve = done; }));
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  view.rerender(<DepthPreview deviceId="d" active={false} />);
  await act(async () => { resolve({}); await Promise.resolve(); });
  expect(screen.queryByLabelText('深度耗时')).not.toBeInTheDocument();
  expect(api.put).not.toHaveBeenCalled();
});


const sector = { distance: 50, blockedRatio: 0, warningRatio: 0, validRatio: 1 };
const engineView = (over: Partial<TargetRouteView> = {}): TargetRouteView => ({
  status: 'ok', reason: '', goal: [.5, .2], points: [[.5, .9], [.5, .55], [.5, .2]], startConnector: null, perspective: [.8, .5, .3], grid: null, groundMesh: '', inferredGroundMesh: '',
  size: [640, 360], depthSize: [256, 144], command: [1, -1], ageMs: 120, latencyMs: 300, timings: { depthMs: 120, segmentationMs: 340, segmentationWaitMs: 0, planMs: 8, cycleMs: 520 }, control: null, depthImage: 'data:image/png;base64,ENGINE', avoidanceImage: 'data:image/png;base64,JUDGE',
  avoidance: { left: sector, center: sector, right: sector, decision: 'forward', reason: 'center_clear' }, ...over,
});

it('while the engine runs it shows the engine frame and route and infers nothing itself', async () => {
  const view = render(<DepthPreview deviceId="d" active engine={engineView()} feetMarker={[.4, .9]} />);
  await act(async () => {});
  expect(screen.getByRole('img', { name: '相对深度图，亮处近、暗处远' })).toHaveAttribute('src', 'data:image/png;base64,ENGINE');
  expect(screen.getByRole('img', { name: '避障判定：红色近障，黄色预警' })).toHaveAttribute('src', 'data:image/png;base64,JUDGE');
  expect(screen.getByLabelText('深度规划路线')).toBeInTheDocument();
  expect(screen.getByLabelText('路线终点')).toBeInTheDocument();
  expect(screen.getByLabelText('人物起点标记')).toBeInTheDocument();
  expect(screen.getByLabelText('当前按键')).toHaveTextContent('↗');
  expect(screen.getByText('引擎运行')).toBeInTheDocument();
  expect(screen.getByLabelText('引擎耗时')).toHaveTextContent('深度 120 · 分割 340 · 规划 8 · 周期 520 ms');
  // One user of the workers: no local depth/segmentation request, and no way to start one.
  expect(api.estimate).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '规划路线' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '角色屏蔽区' })).toBeDisabled();
  view.unmount();
});

it('does not draw a route older than the steering window and says so', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ ageMs: 9000 })} />);
  expect(screen.queryByLabelText('深度规划路线')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('路线感知已过期');
});

it('shows why the engine has no route instead of leaving the screen blank', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ status: 'blocked', reason: '人物脚底前方未识别到路面', points: [], goal: null })} />);
  expect(screen.getByRole('status')).toHaveTextContent('人物脚底前方未识别到路面');
  expect(screen.queryByLabelText('路线终点')).not.toBeInTheDocument();
});

it('shows a stop when the engine holds no direction key', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ command: [0, 0] })} />);
  expect(screen.getByLabelText('当前按键')).toHaveTextContent('停');
});

it('waits for the first engine plan without drawing a stale local result', () => {
  render(<DepthPreview deviceId="d" active engine={null} />);
  expect(screen.getByText('引擎运行')).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: '相对深度图，亮处近、暗处远' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('当前按键')).not.toBeInTheDocument();
});

it('uses the caller feet marker so the run and the preview agree on where the character is', () => {
  render(<DepthPreview deviceId="d" active feetMarker={[.3, .8]} />);
  expect(screen.getByLabelText('人物起点标记')).toBeInTheDocument();
});
it('hands the depth worker to the engine without releasing it', async () => {
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(api.estimate).toHaveBeenCalledTimes(1);
  view.rerender(<DepthPreview deviceId="d" active engine={engineView()} />);
  await act(async () => { await Promise.resolve(); });
  // The release that normally follows a stop would kill the process the engine is starting to use.
  expect(api.release).not.toHaveBeenCalled();
  expect(api.estimate).toHaveBeenCalledTimes(1);
  view.unmount();
  await act(async () => { await Promise.resolve(); });
  expect(api.release).not.toHaveBeenCalled();
});

it('still releases the depth worker on an ordinary stop', async () => {
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('button', { name: '停止深度预览' }));
  await act(async () => { await Promise.resolve(); });
  expect(api.release).toHaveBeenCalled();
  view.unmount();
});

it.each([
  ['stale_depth', { latencyMs: 2650 }, '不前进：深度已过期（延迟 2650 ms，上限 800 ms）'],
  ['no_route', { routeReason: '前方无可行路线' }, '不前进：前方无可行路线'],
  ['awaiting_depth', {}, '等待深度和分割结果'],
])('tells why the character is not moving while the engine is in %s', (state, extra, text) => {
  render(<DepthPreview deviceId="d" active engine={engineView({ control: { state, reason: null, routeReason: null, latencyMs: null, ...extra }, command: [0, 0] })} />);
  expect(screen.getByRole('status')).toHaveTextContent(text);
});

it('shows no reason line while the engine is moving the character', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ control: { state: 'route', reason: 'route_ok', routeReason: '', latencyMs: 300 } })} />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('draws the perspective ground grid and the inferred grid through the character from the engine view', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ groundMesh: 'M0.1,0.5L0.9,0.5', inferredGroundMesh: 'M0.4,0.8L0.6,0.8' })} />);
  expect(screen.getByLabelText('深度透视地面网格')).toHaveAttribute('d', 'M0.1,0.5L0.9,0.5');
  expect(screen.getByLabelText('自身遮挡推测地面')).toHaveAttribute('d', 'M0.4,0.8L0.6,0.8');
});

it('draws the perspective grid in the route preview too, not only in a run', async () => {
  api.preview.mockResolvedValue(engineView({ command: [0, 0], groundMesh: 'M0.2,0.6L0.8,0.6' }));
  const view = render(<DepthPreview deviceId="d" active feetMarker={[.4, .9]} />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => {});
  expect(screen.getByLabelText('深度透视地面网格')).toHaveAttribute('d', 'M0.2,0.6L0.8,0.6');
  view.unmount();
});

it('draws no ground grid when the engine sent none', () => {
  render(<DepthPreview deviceId="d" active engine={engineView()} />);
  expect(screen.queryByLabelText('深度透视地面网格')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('自身遮挡推测地面')).not.toBeInTheDocument();
});

it('shows the segmentation compute time and the time it waited in line as separate numbers', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ timings: { depthMs: 60, segmentationMs: 69, segmentationWaitMs: 123, planMs: 8, cycleMs: 300 } })} />);
  expect(screen.getByLabelText('引擎耗时')).toHaveTextContent('深度 60 · 分割 69 (+123 排队) · 规划 8 · 周期 300 ms');
});

it('does not mention a queue when the wait is negligible', () => {
  render(<DepthPreview deviceId="d" active engine={engineView({ timings: { depthMs: 60, segmentationMs: 69, segmentationWaitMs: 5, planMs: 8, cycleMs: 300 } })} />);
  expect(screen.getByLabelText('引擎耗时')).toHaveTextContent('深度 60 · 分割 69 · 规划 8 · 周期 300 ms');
});

it('plans the preview route from the ground source it is given, and follows a change', async () => {
  api.preview.mockResolvedValue(engineView({ command: [0, 0] }));
  const view = render(<DepthPreview deviceId="d" active feetMarker={[.4, .9]} groundSource="geometry" />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => {});
  expect(api.build).toHaveBeenLastCalledWith('d', [.4, .9], 'geometry');
  view.rerender(<DepthPreview deviceId="d" active feetMarker={[.4, .9]} groundSource="fused" />);
  // The loop plans per new frame; the next one is planned with the new source.
  await act(async () => {
    useSessionStore.setState({ frames: { d: { ...useSessionStore.getState().frames['d']!, index: 2, ts: 2 } } });
    await new Promise(resolve => setTimeout(resolve, 400));
  });
  expect(api.build).toHaveBeenLastCalledWith('d', [.4, .9], 'fused');
  view.unmount();
});

it('a busy depth worker drops that frame and the preview keeps running without an error', async () => {
  api.estimate.mockRejectedValueOnce(new Error('深度推理忙，请稍后重试'));
  const view = render(<DepthPreview deviceId="d" active />);
  fireEvent.click(screen.getByRole('button', { name: '开始深度预览' }));
  await act(async () => {});
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '停止深度预览' })).toBeInTheDocument();      // still running
  await act(async () => {
    useSessionStore.setState({ frames: { d: { ...useSessionStore.getState().frames['d']!, index: 2, ts: 2 } } });
    await new Promise(resolve => setTimeout(resolve, 400));
  });
  expect(api.estimate).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('路线默认开启，只有一个右侧图标按钮；没有起点时点它进入标记', () => {
  const view = render(<DepthPreview deviceId="d" active />);
  const toolbar = screen.getByRole('toolbar', { name: '深度预览工具' });
  const route = within(toolbar).getByRole('button', { name: '规划路线' });
  expect(route).toHaveAttribute('aria-pressed', 'true');
  expect(route.textContent).toBe('');
  expect(screen.queryByRole('button', { name: '标记人物脚底' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('人物脚底标记画面')).not.toBeInTheDocument();
  fireEvent.click(route);
  expect(screen.getByLabelText('人物脚底标记画面')).toBeInTheDocument();
  fireEvent.click(route);
  expect(screen.queryByLabelText('人物脚底标记画面')).not.toBeInTheDocument();
  view.unmount();
});
it('起点标记可在画面上拖动，位置交给调用方', () => {
  const onFeet = vi.fn();
  render(<DepthPreview deviceId="d" active feetMarker={[.4, .9]} onFeetChange={onFeet} />);
  const handle = screen.getByLabelText('拖动人物起点') as unknown as SVGCircleElement;
  const captured = new Set<number>();
  Object.assign(handle, { setPointerCapture: (id: number) => captured.add(id), releasePointerCapture: (id: number) => captured.delete(id), hasPointerCapture: (id: number) => captured.has(id) });
  vi.spyOn(handle.ownerSVGElement as SVGSVGElement, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 100 } as DOMRect);
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 50, clientY: 50 });
  expect(onFeet).not.toHaveBeenCalled();
  fireEvent.pointerDown(handle, { pointerId: 1 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 50, clientY: 50 });
  expect(onFeet).toHaveBeenLastCalledWith([.25, .5]);
  fireEvent.pointerUp(handle, { pointerId: 1 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 100, clientY: 50 });
  expect(onFeet).toHaveBeenCalledTimes(1);
});
