import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { TrainingDatasetEditor } from './TrainingDatasetEditor';

const mocks = vi.hoisted(() => ({ save: vi.fn(), editor: vi.fn() }));
vi.mock('@/lib/rpc/training-datasets', () => ({ saveTrainingDataset: mocks.save }));
vi.mock('@/features/device/annotate/DatasetEditor', () => ({
  DatasetEditor: (props: {
    header?: (dialog: unknown, tabs: ReactNode) => ReactNode;
  }) => {
    mocks.editor(props);
    const dialog = { recording: false, running: false, assistBusy: false, projectBusy: false, saving: false };
    return <div data-testid="editor-body">{props.header?.(dialog, null)}</div>;
  },
}));
const props = (overrides: Partial<Parameters<typeof TrainingDatasetEditor>[0]> = {}) => ({
  id: 'dataset', name: '测试', marks: [], recordings: [], deviceId: 'dev', mediaSessionId: 'dataset-media:test',
  datasets: [{ id: 'dataset', name: '测试', images: 0, boxes: 0 }], busy: false, error: '',
  onSelect: vi.fn(async () => {}), onCreate: vi.fn(async () => {}), onClose: vi.fn(),
  ...overrides,
});
beforeEach(() => { vi.clearAllMocks(); mocks.save.mockResolvedValue({ recordingsSaved: true }); });
it('does not render an empty toolbar below embedded document tabs', () => {
  render(<TrainingDatasetEditor {...props({ embedded: true })} />);
  expect(screen.getByTestId('editor-body').querySelector('header')).toBeNull();
  expect(screen.queryByText('模型训练')).not.toBeInTheDocument();
});
it('does not rewrite a clean loaded dataset before leaving', async () => {
  const value = props();
  render(<TrainingDatasetEditor {...value} />);
  await userEvent.click(screen.getByRole('button', { name: '返回工作流' }));
  await waitFor(() => expect(value.onClose).toHaveBeenCalledOnce());
  expect(mocks.save).not.toHaveBeenCalled();
});
it('freezes editing until the latest dirty revision is durably acknowledged', async () => {
  let finish!: (value: { recordingsSaved: true }) => void;
  mocks.save.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const value = props();
  render(<TrainingDatasetEditor {...value} />);
  const editorProps = mocks.editor.mock.lastCall![0] as { onDatasetMarksChange: (marks: unknown[], recordings: unknown[]) => void };
  act(() => editorProps.onDatasetMarksChange([{ id: 'm', sample: false, enabled: true, label: '目标', image: 'image', rect: [0, 0, 1, 1], width: 10, height: 10, color: '#fff' }], []));
  await userEvent.click(screen.getByRole('button', { name: '返回工作流' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(screen.getByTestId('editor-body').parentElement).toHaveAttribute('inert');
  expect(value.onClose).not.toHaveBeenCalled();
  await act(async () => { finish({ recordingsSaved: true }); await Promise.resolve(); });
  await waitFor(() => expect(value.onClose).toHaveBeenCalledOnce());
});
it('saves offline media with its own token while retaining physical capture identity', async () => {
  const value = props();
  const { rerender } = render(<TrainingDatasetEditor {...value} deviceId="" />);
  const editorProps = mocks.editor.mock.lastCall![0] as { onDatasetMarksChange: (marks: unknown[], recordings: unknown[]) => void };
  const take = { id: 'take', recordingId: 'restored', label: '录制', indices: [1], createdAt: 1 };
  act(() => editorProps.onDatasetMarksChange([], [take]));
  rerender(<TrainingDatasetEditor {...value} deviceId="connected" />);
  expect(mocks.editor).toHaveBeenLastCalledWith(expect.objectContaining({ deviceId: 'connected', mediaSessionId: 'dataset-media:test' }));
  await userEvent.click(screen.getByRole('button', { name: '返回工作流' }));
  await waitFor(() => expect(value.onClose).toHaveBeenCalledOnce());
  expect(mocks.save).toHaveBeenCalledWith('dataset', expect.anything(), expect.anything(), { deviceId: 'dataset-media:test', recordings: [take] });
});
it('locks dataset navigation while the dataset is loading', () => {
  render(<TrainingDatasetEditor {...props({ busy: true })} />);
  expect(screen.getByRole('button', { name: '新建' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '返回工作流' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: '当前数据集' })).toBeDisabled();
});
