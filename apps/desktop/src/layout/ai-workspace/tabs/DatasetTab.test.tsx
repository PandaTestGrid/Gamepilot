import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { DatasetPreview, DatasetSample } from '@/lib/rpc';
import type { WorkspaceData } from '../use-workspace-data';
import { DatasetTab } from './DatasetTab';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ datasetPreview: request }));
vi.mock('@/components/training/TrainScopeForm', () => ({ TrainScopeForm: () => null }));
const samples: DatasetSample[] = Array.from({ length: 25 }, (_, index) => ({
  label: `image-${index + 1}`, source: `frame-${index + 1}`, image: `data:image/png;base64,${index}`,
  rect: [0, 0, 1, 1], width: 100, height: 100,
}));
const preview = { samples: samples.slice(0, 12), totalImages: 25, sampleTotal: 25, blockers: [], warnings: [] } as unknown as DatasetPreview;
const snapshot = { images: ['full-frame'], annotations: [] };
const data = {
  preview, scopePreview: preview, selectedSources: ['a'], selectedClasses: ['x'],
  loading: false, scopeLoading: false, scopeImages: 25, scopeBoxes: 25,
  buildOptions: () => ({ annotationSnapshot: snapshot }), reload: vi.fn(),
} as unknown as WorkspaceData;
afterEach(() => vi.resetAllMocks());

it('shows scope errors instead of an indefinite page loader', () => {
  render(<DatasetTab data={{ ...data, scopePreview: null, scopeError: 'scope offline' }} busy={false}>{null}</DatasetTab>);
  expect(screen.getByRole('alert')).toHaveTextContent('scope offline');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('navigates all server pages, shows loading and errors, retries and disables boundaries', async () => {
  const user = userEvent.setup();
  let finish!: (value: DatasetPreview) => void;
  request.mockImplementationOnce(() => new Promise<DatasetPreview>((resolve) => { finish = resolve; }));
  render(<DatasetTab data={data} busy={false}>{null}</DatasetTab>);
  expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
  expect(screen.getByAltText('image-1 示例')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '下一页' }));
  expect(screen.getByRole('status')).toHaveTextContent('正在读取数据集');
  expect(screen.queryByAltText('image-1 示例')).not.toBeInTheDocument();
  finish({ ...preview, sampleOffset: 12, samples: samples.slice(12, 24) });
  await screen.findByAltText('image-13 示例');
  request.mockRejectedValueOnce(new Error('offline'));
  await user.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByRole('alert');
  request.mockResolvedValueOnce({ ...preview, sampleOffset: 24, samples: samples.slice(24) });
  await user.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByAltText('image-25 示例');
  expect(screen.getByTestId('ws-dataset-page')).toHaveTextContent('第 3 / 3 页 · 共 25 张');
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
  expect(request).toHaveBeenLastCalledWith({ sources: ['a'], classes: ['x'], annotationSnapshot: snapshot, sampleOffset: 24, sampleLimit: 12 });
  request.mockResolvedValueOnce({ ...preview, sampleOffset: 12, samples: samples.slice(12, 24) });
  await user.click(screen.getByRole('button', { name: '上一页' }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ sampleOffset: 12 })));
});
