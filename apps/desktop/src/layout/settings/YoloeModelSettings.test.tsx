import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { YoloeModelSettings } from './YoloeModelSettings';

const mocks = vi.hoisted(() => ({ models: vi.fn(), add: vi.fn(), pick: vi.fn(), inspect: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ yoloModels: mocks.models, yoloAddModel: mocks.add, yoloInspectModel: mocks.inspect }));
vi.mock('@/lib/window/native-dialog', () => ({ pickFileResult: mocks.pick }));
const payload = { models: ['visual.pt'], model: 'visual.pt', dir: 'models',
  details: { 'visual.pt': { modelType: 'prompt', sizeMb: 12 } } };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.models.mockResolvedValue(payload);
  mocks.inspect.mockResolvedValue({ model: 'visual.pt', modelType: 'prompt', details: payload.details });
  mocks.pick.mockResolvedValue({ kind: 'picked', path: 'C:/model.pt' });
  mocks.add.mockResolvedValue({ added: ['new.pt'], models: ['visual.pt', 'new.pt'] });
});
it('shows imported model names, type and size', async () => {
  render(<YoloeModelSettings />);
  expect(await screen.findByText('visual.pt')).toBeVisible();
  expect(screen.getByText('YOLOE · 视觉提示')).toBeVisible();
  expect(screen.getByText('12.0 MB')).toBeVisible();
});
it('imports native weights then refreshes list and notifies open editors', async () => {
  const changed = vi.fn();
  window.addEventListener('gamepilot:yolo-models-changed', changed);
  render(<YoloeModelSettings />);
  await screen.findByText('visual.pt');
  mocks.models.mockResolvedValue({ ...payload, models: ['visual.pt', 'new.pt'] });
  fireEvent.click(screen.getByRole('button', { name: '导入模型…' }));
  expect(await screen.findByText('new.pt')).toBeVisible();
  expect(mocks.pick).toHaveBeenCalledWith('导入本地 YOLOE 模型', ['pt', 'zip']);
  expect(mocks.add).toHaveBeenCalledWith('C:/model.pt');
  expect(changed).toHaveBeenCalledOnce();
  window.removeEventListener('gamepilot:yolo-models-changed', changed);
});
it('cancelling import does not call engine', async () => {
  mocks.pick.mockResolvedValue({ kind: 'cancelled' });
  render(<YoloeModelSettings />);
  await screen.findByText('visual.pt');
  fireEvent.click(screen.getByRole('button', { name: '导入模型…' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '导入模型…' })).toBeEnabled());
  expect(mocks.add).not.toHaveBeenCalled();
});
it('shows import errors in warning yellow and keeps existing models', async () => {
  mocks.add.mockRejectedValue(new Error('权重无效'));
  render(<YoloeModelSettings />);
  await screen.findByText('visual.pt');
  fireEvent.click(screen.getByRole('button', { name: '导入模型…' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('导入失败：权重无效');
  expect(screen.getByRole('alert')).toHaveClass('text-pending');
  expect(screen.getByText('visual.pt')).toBeVisible();
});
it('automatically inspects existing unregistered weights without importing again', async () => {
  mocks.models.mockResolvedValue({ ...payload, details: { 'visual.pt': { registered: false, sizeMb: 12 } } });
  render(<YoloeModelSettings />);
  expect(await screen.findByText('YOLOE · 视觉提示')).toBeVisible();
  expect(mocks.inspect).toHaveBeenCalledExactlyOnceWith('visual.pt');
  expect(mocks.add).not.toHaveBeenCalled();
  expect(screen.queryByText('未登记')).not.toBeInTheDocument();
});
it('keeps failed weights and exposes a yellow error, with refresh retrying inspection', async () => {
  mocks.models.mockResolvedValue({ ...payload, details: { 'visual.pt': { registered: false, sizeMb: 12 } } });
  mocks.inspect.mockRejectedValueOnce(new Error('组件缺少依赖'));
  render(<YoloeModelSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('visual.pt 检查失败：组件缺少依赖');
  expect(screen.getByRole('alert')).toHaveClass('text-pending');
  expect(screen.getByText('visual.pt')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '刷新' }));
  expect(await screen.findByText('YOLOE · 视觉提示')).toBeVisible();
  expect(mocks.inspect).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
it('shows model-list failures rather than treating them as empty', async () => {
  mocks.models.mockRejectedValue(new Error('引擎未连接'));
  render(<YoloeModelSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('读取模型失败：引擎未连接');
  expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled();
});
