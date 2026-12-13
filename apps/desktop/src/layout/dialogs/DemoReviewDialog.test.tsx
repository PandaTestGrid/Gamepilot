import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { DemoReviewDialog } from '@/layout/dialogs/DemoReviewDialog';
import { useDemoReviewStore } from '@/stores/demoReview.store';
import { datasetFrame, listDatasets, readDataset } from '@/lib/rpc/datasets';

vi.mock('@/lib/rpc/datasets', () => ({
  listDatasets: vi.fn(),
  readDataset: vi.fn(),
  datasetFrame: vi.fn(),
}));

const datasets = [
  { datasetId: 'd1', task: '清怪', count: 2, startedAt: 2, dir: 'C:/d1' },
  { datasetId: 'd2', task: '', count: 0, startedAt: 1, dir: 'C:/d2' },
];
const samples = [
  {
    index: 0,
    t: 1,
    action: '<|action_start|>0 0 0 ; W ; W ; W ; W ; W ; W<|action_end|>',
    frame: 'frames/000001.jpg',
  },
  {
    index: 1,
    t: 2,
    action: '<|action_start|>0 0 0 ; W LB ; W LB ; W LB ; W LB ; W LB ; W LB<|action_end|>',
    frame: 'frames/000002.jpg',
  },
];

beforeEach(() => {
  vi.resetAllMocks();
  useDemoReviewStore.setState({
    open: false,
    loading: false,
    error: null,
    datasets: [],
    selected: null,
    samples: [],
    frameIndex: 0,
    image: null,
  });
  vi.mocked(listDatasets).mockResolvedValue({ datasets });
  vi.mocked(readDataset).mockResolvedValue({ meta: { task: '清怪' }, samples });
  vi.mocked(datasetFrame).mockImplementation((_id: string, index: number) =>
    Promise.resolve({ index, image: `img${index}` }),
  );
});

it('打开回放加载示范列表并显示第一帧画面和动作', async () => {
  render(<DemoReviewDialog />);
  await act(async () => {
    await useDemoReviewStore.getState().openDialog();
  });
  expect(screen.getByTestId('demo-review-dialog')).toBeTruthy();
  expect(screen.getByText(/清怪 · 2/)).toBeTruthy();
  expect(screen.getByTestId('demo-review-position').textContent).toBe('1 / 2');
  expect(screen.getByTestId('demo-review-labels').textContent).toBe(
    '前进 / 前进 / 前进 / 前进 / 前进 / 前进',
  );
  expect(screen.getByAltText('示范画面').getAttribute('src')).toBe('data:image/jpeg;base64,img0');
});

it('切换示范和逐帧前进都会重新取帧', async () => {
  render(<DemoReviewDialog />);
  await act(async () => {
    await useDemoReviewStore.getState().openDialog();
  });
  await act(async () => {
    await useDemoReviewStore.getState().selectDataset('d2');
  });
  expect(readDataset).toHaveBeenLastCalledWith('d2');
  await act(async () => {
    await useDemoReviewStore.getState().showFrame(1);
  });
  expect(screen.getByTestId('demo-review-position').textContent).toBe('2 / 2');
  expect(datasetFrame).toHaveBeenLastCalledWith('d2', 1);
});

it('播放会按 200ms 自动切帧，暂停后停住', async () => {
  vi.useFakeTimers();
  try {
    render(<DemoReviewDialog />);
    await act(async () => {
      await useDemoReviewStore.getState().openDialog();
    });
    act(() => useDemoReviewStore.getState().play());
    expect(useDemoReviewStore.getState().playing).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220);
    });
    expect(useDemoReviewStore.getState().frameIndex).toBe(1);
    act(() => useDemoReviewStore.getState().pause());
    expect(useDemoReviewStore.getState().playing).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('点关闭按钮能关掉回放面板', async () => {
  render(<DemoReviewDialog />);
  await act(async () => {
    await useDemoReviewStore.getState().openDialog();
  });
  const header = screen.getByText('示范回放');
  fireEvent.pointerDown(header, { pointerId: 1 });
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(useDemoReviewStore.getState().open).toBe(false);
});

it('最小化/最大化/还原切换窗口模式', async () => {
  render(<DemoReviewDialog />);
  await act(async () => {
    await useDemoReviewStore.getState().openDialog();
  });
  const dialog = screen.getByTestId('demo-review-dialog');
  fireEvent.click(screen.getByTestId('demo-review-minimize'));
  expect(dialog.dataset.mode).toBe('min');
  fireEvent.click(screen.getByTestId('demo-review-restore'));
  expect(dialog.dataset.mode).toBe('normal');
  fireEvent.click(screen.getByTestId('demo-review-maximize'));
  expect(dialog.dataset.mode).toBe('max');
  fireEvent.click(screen.getByTestId('demo-review-unmaximize'));
  expect(dialog.dataset.mode).toBe('normal');
});

it('没有录制时提示空状态而不是报错', async () => {
  vi.mocked(listDatasets).mockResolvedValue({ datasets: [] });
  render(<DemoReviewDialog />);
  await act(async () => {
    await useDemoReviewStore.getState().openDialog();
  });
  expect(screen.getByText('还没有录制')).toBeTruthy();
  expect(useDemoReviewStore.getState().error).toBeNull();
});
