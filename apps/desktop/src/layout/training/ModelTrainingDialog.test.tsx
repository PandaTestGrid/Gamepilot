import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { ModelTrainingDialog } from './ModelTrainingDialog';
import { TrainingProjectList } from './TrainingProjectList';
import { useTrainingProjectSelectionStore as projects } from './training-project-selection.store';
const mocks = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), load: vi.fn(), observe: vi.fn(), save: vi.fn(), editor: vi.fn() }));
vi.mock('@/lib/rpc/training-datasets', () => ({ listTrainingDatasets: mocks.list, createTrainingDataset: mocks.create, loadTrainingDataset: mocks.load, observeTrainingDatasetLoad: mocks.observe, saveTrainingDataset: mocks.save }));
vi.mock('@/features/device/annotate/DatasetEditor', () => ({
  DatasetEditor: (props: {
    header?: (dialog: unknown, tabs: ReactNode) => ReactNode;
  }) => {
    mocks.editor(props);
    const dialog = { recording: false, running: false, assistBusy: false, projectBusy: false, saving: false };
    return <div data-testid="editor-body">{props.header?.(dialog, null)}</div>;
  },
}));
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});
beforeEach(() => { projects.setState(projects.getInitialState()); vi.clearAllMocks(); mocks.observe.mockResolvedValue(vi.fn()); localStorage.clear(); mocks.list.mockResolvedValue({ datasets: [] }); mocks.save.mockResolvedValue({ recordingsSaved: true }); });
afterEach(() => { vi.useRealTimers(); });
it('first visit asks for a name and creates only on confirmation', async () => {
  const user = userEvent.setup();
  mocks.create.mockResolvedValue({ id: 'dataset-1', name: '图标训练' });
  mocks.load.mockResolvedValue({ id: 'dataset-1', name: '图标训练', mediaSessionId: 'dataset-media:new', annotationSnapshot: { images: [], annotations: [] } });
  render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  const input = await screen.findByRole('textbox', { name: '数据集名称' });
  expect(mocks.create).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '创建' })).toBeDisabled();
  await user.type(input, '  图标训练  ');
  await user.click(screen.getByRole('button', { name: '创建' }));
  await screen.findByTestId('editor-body');
  expect(mocks.create).toHaveBeenCalledWith('图标训练');
  expect(screen.queryByRole('textbox', { name: '数据集名称' })).not.toBeInTheDocument();
  expect(mocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({
    datasetId: 'dataset-1', datasetName: '图标训练', deviceId: '', mediaSessionId: 'dataset-media:new',
  }));
  expect(screen.getByRole('combobox', { name: '当前数据集' })).toHaveValue('dataset-1');
  expect(screen.getByRole('button', { name: '新建' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '返回工作流' })).toBeInTheDocument();
});
it('new opens a naming dialog and cancelling leaves the current dataset untouched', async () => {
  const user = userEvent.setup();
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '原数据', images: 0, boxes: 0 }] });
  mocks.load.mockResolvedValue({ id: 'one', name: '原数据', mediaSessionId: 'dataset-media:one', annotationSnapshot: { images: [], annotations: [] } });
  render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  await user.click(await screen.findByRole('button', { name: '新建' }));
  expect(await screen.findByRole('textbox', { name: '数据集名称' })).toHaveValue('');
  expect(mocks.create).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: '当前数据集' })).toHaveValue('one');
  expect(mocks.create).not.toHaveBeenCalled();
});
it('automatically resumes last dataset rather than the list homepage', async () => {
  localStorage.setItem('gamepilot.training.lastDataset', 'one');
  mocks.list.mockResolvedValue({ datasets: [{ id: 'two', name: '较新数据', images: 0, boxes: 0 }, { id: 'one', name: '独立数据', images: 1, boxes: 1 }] });
  mocks.load.mockResolvedValue({ id: 'one', name: '独立数据', mediaSessionId: 'dataset-media:one', annotationSnapshot: { images: ['own-image'], annotations: [{ imageId: 0, label: '目标', rect: [0, 0, 1, 1], width: 10, height: 10 }] } });
  render(<ModelTrainingDialog deviceId="dev" onClose={() => undefined} />);
  await screen.findByTestId('editor-body');
  expect(mocks.load).toHaveBeenCalledWith('one', undefined, expect.any(String));
  expect((mocks.editor.mock.lastCall![0] as Record<string, unknown>).initialDatasetMarks).toEqual([expect.objectContaining({ sample: false, image: 'own-image', label: '目标' })]);
  expect(screen.getByRole('combobox', { name: '当前数据集' })).toHaveValue('one');
});
it('switches datasets from header after flushing current edits', async () => {
  const user = userEvent.setup();
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '一', images: 0, boxes: 0 }, { id: 'two', name: '二', images: 0, boxes: 0 }] });
  mocks.load.mockImplementation((id: string) => Promise.resolve({ id, name: id, mediaSessionId: `dataset-media:${id}`, annotationSnapshot: { images: [], annotations: [] } }));
  render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  const selector = await screen.findByRole('combobox', { name: '当前数据集' });
  const editorProps = mocks.editor.mock.lastCall![0] as Record<string, unknown>;
  const changedMark = { id: 'edited', sample: false, enabled: true, label: '目标', rect: [0, 0, 1, 1], image: 'image', width: 10, height: 10, color: '#fff' };
  act(() => (editorProps.onDatasetMarksChange as (marks: unknown[], recordings: unknown[]) => void)([changedMark], []));
  await user.selectOptions(selector, 'two');
  expect(mocks.save).toHaveBeenCalledWith('one', expect.objectContaining({ images: ['image'] }), [null], { deviceId: 'dataset-media:one', recordings: [] });
  await waitFor(() => expect(screen.getByRole('combobox', { name: '当前数据集' })).toHaveValue('two'));
  expect(mocks.load).toHaveBeenCalledWith('two', undefined, undefined);
  expect(localStorage.getItem('gamepilot.training.lastDataset')).toBe('two');
});
it('embedded sidebar waits for autosave before switching and removes duplicate header controls', async () => {
  const user = userEvent.setup();
  let finish!: (value: { recordingsSaved: true }) => void;
  mocks.save.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '一', images: 0, boxes: 0 }, { id: 'two', name: '二', images: 0, boxes: 0 }] });
  mocks.load.mockImplementation((id: string) => Promise.resolve({ id, name: id, mediaSessionId: `dataset-media:${id}`, annotationSnapshot: { images: [], annotations: [] } }));
  render(<><ModelTrainingDialog embedded deviceId="" onClose={() => undefined} /><TrainingProjectList /></>);
  const first = await screen.findByRole('button', { name: '一' });
  await waitFor(() => expect(first).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.queryByRole('button', { name: '返回工作流' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: '当前数据集' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '新建' })).not.toBeInTheDocument();
  const editorProps = mocks.editor.mock.lastCall![0] as { onDatasetMarksChange: (marks: unknown[], recordings: unknown[]) => void };
  act(() => editorProps.onDatasetMarksChange([{ id: 'm', sample: false, enabled: true, label: '目标', image: 'image', rect: [0, 0, 1, 1], width: 10, height: 10, color: '#fff' }], []));
  await user.click(screen.getByRole('button', { name: '二' }));
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(first).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '二' })).toBeDisabled();
  expect(screen.getByTestId('editor-body').parentElement).toHaveAttribute('inert');
  await act(async () => { finish({ recordingsSaved: true }); await Promise.resolve(); });
  await waitFor(() => expect(screen.getByRole('button', { name: '二' })).toHaveAttribute('aria-pressed', 'true'));
  await user.click(screen.getByRole('button', { name: '新建训练项目' }));
  expect(await screen.findByRole('textbox', { name: '数据集名称' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(screen.getByRole('button', { name: '二' })).toHaveAttribute('aria-pressed', 'true');
});

it.each(['二', '新建训练项目'])('embedded sidebar preserves selection when flush fails before %s', async (action) => {
  const user = userEvent.setup();
  mocks.save.mockRejectedValue(new Error('磁盘已满'));
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '一', images: 0, boxes: 0 }, { id: 'two', name: '二', images: 0, boxes: 0 }] });
  mocks.load.mockImplementation((id: string) => Promise.resolve({ id, name: id, mediaSessionId: `dataset-media:${id}`, annotationSnapshot: { images: [], annotations: [] } }));
  render(<><ModelTrainingDialog embedded deviceId="" onClose={() => undefined} /><TrainingProjectList /></>);
  await waitFor(() => expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'true'));
  const editorProps = mocks.editor.mock.lastCall![0] as { onDatasetMarksChange: (marks: unknown[], recordings: unknown[]) => void };
  act(() => editorProps.onDatasetMarksChange([{ id: 'm', sample: false, enabled: true, label: '目标', image: 'image', rect: [0, 0, 1, 1], width: 10, height: 10, color: '#fff' }], []));
  await user.click(screen.getByRole('button', { name: action }));
  expect(await screen.findByRole('alert')).toHaveTextContent('磁盘已满');
  expect(screen.queryByRole('textbox', { name: '数据集名称' })).not.toBeInTheDocument();
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '二' })).toBeEnabled();
});

it('embedded sidebar retains the previous project after a failed load', async () => {
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '一', images: 0, boxes: 0 }, { id: 'two', name: '二', images: 0, boxes: 0 }] });
  mocks.load.mockResolvedValueOnce({ id: 'one', name: '一', mediaSessionId: 'dataset-media:one', annotationSnapshot: { images: [], annotations: [] } }).mockRejectedValueOnce(new Error('读取失败'));
  render(<><ModelTrainingDialog embedded deviceId="" onClose={() => undefined} /><TrainingProjectList /></>);
  await waitFor(() => expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'true'));
  await userEvent.click(screen.getByRole('button', { name: '二' }));
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '二' })).toBeEnabled();
  expect(localStorage.getItem('gamepilot.training.lastDataset')).toBe('one');
});

it('embedded sidebar exposes initial loading and retries list errors', async () => {
  mocks.list.mockRejectedValueOnce(new Error('offline'));
  render(<><ModelTrainingDialog embedded deviceId="" onClose={() => undefined} /><TrainingProjectList /></>);
  expect(screen.getByRole('button', { name: '新建训练项目' })).toBeDisabled();
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '一', images: 0, boxes: 0 }] });
  mocks.load.mockResolvedValue({ id: 'one', name: '一', mediaSessionId: 'dataset-media:one', annotationSnapshot: { images: [], annotations: [] } });
  await userEvent.click(screen.getAllByRole('button', { name: '重试' })[1]!);
  await waitFor(() => expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'true'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('reopens recording resources even when no frames have annotations', async () => {
  const recordings = [{ id: 'take-1', recordingId: 'private-id', label: '录制 1', indices: [2, 8], createdAt: 100 }];
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '录像数据', images: 0, boxes: 0 }] });
  mocks.load.mockResolvedValue({ id: 'one', name: '录像数据', mediaSessionId: 'dataset-media:one', recordings, annotationSnapshot: { images: [], annotations: [] } });
  render(<ModelTrainingDialog deviceId="dev" onClose={() => undefined} />);
  await screen.findByTestId('editor-body');
  expect(mocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ initialDatasetMarks: [], initialDatasetRecordings: recordings }));
});
it('connecting a device keeps the media session and unsaved editor state', async () => {
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '离线数据', images: 0, boxes: 0 }] });
  mocks.load.mockResolvedValue({ id: 'one', name: '离线数据', mediaSessionId: 'dataset-media:offline', annotationSnapshot: { images: [], annotations: [] } });
  const { rerender } = render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  await screen.findByTestId('editor-body');
  expect(mocks.load).toHaveBeenCalledExactlyOnceWith('one', undefined, expect.any(String));
  rerender(<ModelTrainingDialog deviceId="connected" onClose={() => undefined} />);
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(mocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ deviceId: 'connected', mediaSessionId: 'dataset-media:offline' }));
});
it('rejects an engine load without independent media support', async () => {
  mocks.list.mockResolvedValue({ datasets: [{ id: 'one', name: '旧数据', images: 0, boxes: 0 }] });
  mocks.load.mockResolvedValue({ id: 'one', name: '旧数据', annotationSnapshot: { images: [], annotations: [] } });
  render(<ModelTrainingDialog deviceId="stale-device" onClose={() => undefined} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('引擎未支持离线数据集，请重启引擎后重试');
  expect(mocks.editor).not.toHaveBeenCalled();
});
it('shows only engine-reported asset progress and no bar for unmeasured phases', async () => {
  let finishList!: (value: unknown) => void;
  let finishLoad!: (value: unknown) => void;
  mocks.list.mockReturnValue(new Promise((resolve) => { finishList = resolve; }));
  mocks.load.mockReturnValue(new Promise((resolve) => { finishLoad = resolve; }));
  render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('正在读取数据集');
  expect(screen.queryByText('加载中…')).not.toBeInTheDocument();
  await act(async () => { finishList({ datasets: [{ id: 'one', name: '战斗标注' }] }); await Promise.resolve(); });
  const report = mocks.observe.mock.calls.at(-1)?.[2] as (value: { phase: string; completed: number; total: number }) => void;
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  act(() => report({ phase: 'assets', completed: 3, total: 10 }));
  expect(screen.getByRole('progressbar', { name: '素材读取进度' })).toHaveAttribute('value', '3');
  expect(screen.getByRole('progressbar')).toHaveAttribute('max', '10');
  expect(screen.getByText('第 3 张，共 10 张')).toBeInTheDocument();
  expect(screen.getByText('30%')).toBeInTheDocument();
  act(() => report({ phase: 'recordings', completed: 0, total: 0 }));
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('正在打开数据集');
  expect(screen.getByText('恢复录像')).toBeInTheDocument();
  expect(screen.getByRole('status').closest('section')).toHaveTextContent('战斗标注');
  await act(async () => { finishLoad({ id: 'one', name: '战斗标注', mediaSessionId: 'dataset-media:one', annotationSnapshot: { images: [], annotations: [] } }); await Promise.resolve(); });
  await screen.findByTestId('editor-body');
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});

it('times out stalled reads and ignores the late response after retry', async () => {
  vi.useFakeTimers();
  let late!: (value: unknown) => void;
  mocks.list.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
  render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByRole('alert')).toHaveTextContent('读取数据集超时');
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  vi.useRealTimers();
  const user = userEvent.setup();
  mocks.list.mockResolvedValue({ datasets: [] });
  await user.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('textbox', { name: '数据集名称' });
  await act(async () => { late({ datasets: [{ id: 'stale', name: '迟到数据' }] }); await Promise.resolve(); });
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('list failure offers retry without silently creating a replacement dataset', async () => {
  mocks.list.mockRejectedValue(new Error('offline'));
  render(<ModelTrainingDialog deviceId="" onClose={() => undefined} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('offline');
  expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('loads explicit project documents independently without listing or restoring the singleton selection', async () => {
  localStorage.setItem('gamepilot.training.lastDataset', 'ignored');
  mocks.load.mockImplementation((id: string) => Promise.resolve({ id, name: id, mediaSessionId: `dataset-media:${id}`, annotationSnapshot: { images: [], annotations: [] } }));
  const { rerender } = render(<><ModelTrainingDialog key="one" embedded datasetId="one" deviceId="dev" onClose={() => undefined} /><ModelTrainingDialog key="two" embedded datasetId="two" deviceId="dev" onClose={() => undefined} /></>);
  await waitFor(() => expect(screen.getAllByTestId('editor-body')).toHaveLength(2));
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.load.mock.calls.map(call => String(call[0]))).toEqual(['one', 'two']);
  rerender(<><ModelTrainingDialog key="one" embedded datasetId="one" deviceId="dev" onClose={() => undefined} /><ModelTrainingDialog key="two" embedded datasetId="two" deviceId="dev" onClose={() => undefined} /></>);
  expect(mocks.load).toHaveBeenCalledTimes(2);
  expect(projects.getState().actions).toBeNull();
  expect(Object.keys(projects.getState().documentActions)).toEqual(['one', 'two']);
});

it('per-document close waits for durable save before removing its project tab', async () => {
  let finish!: (value: { recordingsSaved: true }) => void;
  mocks.save.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  mocks.load.mockResolvedValue({ id: 'one', name: '一', mediaSessionId: 'dataset-media:one', annotationSnapshot: { images: [], annotations: [] } });
  projects.setState({ documents: [{ id: 'one', name: '一' }], selectedId: 'one' });
  render(<ModelTrainingDialog embedded datasetId="one" deviceId="dev" onClose={() => undefined} />);
  await screen.findByTestId('editor-body');
  const editorProps = mocks.editor.mock.lastCall![0] as { onDatasetMarksChange: (marks: unknown[], recordings: unknown[]) => void };
  act(() => editorProps.onDatasetMarksChange([{ id: 'm', sample: false, enabled: true, label: '目标', image: 'image', rect: [0, 0, 1, 1], width: 10, height: 10, color: '#fff' }], []));
  let closing!: Promise<boolean>;
  act(() => { closing = projects.getState().closeDocument('one'); });
  expect(projects.getState().documents).toHaveLength(1);
  expect(screen.getByTestId('editor-body').parentElement).toHaveAttribute('inert');
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  await act(async () => { finish({ recordingsSaved: true }); expect(await closing).toBe(true); });
  expect(projects.getState().documents).toEqual([]);
});