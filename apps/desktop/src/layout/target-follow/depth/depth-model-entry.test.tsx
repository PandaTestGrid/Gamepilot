/** 没有深度模型时，开始键换成导入入口；导入成功后恢复「开始深度预览」。 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import type * as DepthRpc from '@/lib/rpc/depth';
import { useEngineStore } from '@/stores/engine.store';
import { useSessionStore } from '@/stores/session.store';

import { DepthPreview } from './DepthPreview';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  add: vi.fn(),
  pick: vi.fn(),
}));

vi.mock('@/lib/rpc/depth', async (original) => ({
  ...(await original<typeof DepthRpc>()),
  depthStatus: api.status,
  depthAddModel: api.add,
  depthRelease: vi.fn(),
}));
vi.mock('@/lib/window/native-dialog', () => ({ pickFileResult: api.pick }));

beforeEach(() => {
  vi.clearAllMocks();
  useEngineStore.setState({ status: 'ready' });
  useSessionStore.setState({ ready: { d: true }, frames: {} });
});

it('没有模型时提供导入入口，导入后回到开始预览', async () => {
  api.status.mockResolvedValue({ available: true, models: [], model: null });
  api.pick.mockResolvedValue({ kind: 'picked', path: '/models/depth-anything-v2-small.onnx' });
  api.add.mockResolvedValue({
    added: 'depth-anything-v2-small.onnx',
    available: true,
    models: ['depth-anything-v2-small.onnx'],
    model: 'depth-anything-v2-small.onnx',
  });
  render(<DepthPreview deviceId="d" active />);
  await act(async () => {});
  expect(screen.queryByRole('button', { name: '开始深度预览' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '导入深度模型' }));
  await act(async () => {});
  expect(api.pick).toHaveBeenCalledWith('选择深度模型（.onnx）', ['onnx']);
  expect(api.add).toHaveBeenCalledWith('/models/depth-anything-v2-small.onnx');
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeEnabled();
});

it('已有模型时只显示开始预览', async () => {
  api.status.mockResolvedValue({ available: true, models: ['small.onnx'], model: 'small.onnx' });
  render(<DepthPreview deviceId="d" active />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '导入深度模型' })).not.toBeInTheDocument();
});

it('引擎没有 onnxruntime 时开始键不可用并说明原因', async () => {
  api.status.mockResolvedValue({ available: false, models: [], model: null });
  render(<DepthPreview deviceId="d" active />);
  await act(async () => {});
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeDisabled();
  expect(screen.getByText('引擎缺少 onnxruntime')).toBeInTheDocument();
});

it('引擎未就绪时不去查模型，也不拦开始键', async () => {
  useEngineStore.setState({ status: 'idle' });
  render(<DepthPreview deviceId="d" active />);
  await act(async () => {});
  expect(api.status).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '开始深度预览' })).toBeInTheDocument();
});
