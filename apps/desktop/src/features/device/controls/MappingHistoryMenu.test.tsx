import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { MappingHistoryMenu } from './MappingHistoryMenu';
import { listDatasets } from '@/lib/rpc/datasets';
import { useDemoReviewStore } from '@/stores/demoReview.store';

vi.mock('@/lib/rpc/datasets', () => ({ listDatasets: vi.fn() }));
const selectDataset = vi.fn(() => Promise.resolve());
const onSelect = vi.fn();
const items = [
  { datasetId: 'older', task: '旧录制', count: 10, startedAt: 100, dir: '' },
  { datasetId: 'empty', task: '未保存', count: 0, startedAt: 300, dir: '' },
  { datasetId: 'newer', task: '新录制', count: 20, startedAt: 200, dir: '' },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listDatasets).mockResolvedValue({ datasets: items });
  useDemoReviewStore.setState({ open: false, datasets: [], selectDataset });
});

it('点击才加载二级菜单，按时间倒序显示已录数据', async () => {
  render(<MappingHistoryMenu onSelect={onSelect} />);
  expect(listDatasets).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '录制历史' }));
  expect(screen.getByRole('menu', { name: '录制历史' })).toBeInTheDocument();
  const entries = await screen.findAllByRole('menuitem');
  expect(entries).toHaveLength(2);
  expect(entries[0]).toHaveTextContent('新录制');
  expect(entries[0]).toHaveTextContent('20 帧');
  fireEvent.click(entries[0]!);
  expect(selectDataset).toHaveBeenCalledWith('newer');
  expect(useDemoReviewStore.getState().open).toBe(true);
  expect(onSelect).toHaveBeenCalledOnce();
});

it('Escape 关闭子菜单并将焦点还给历史按钮', async () => {
  render(<MappingHistoryMenu onSelect={onSelect} />);
  const trigger = screen.getByRole('button', { name: '录制历史' });
  fireEvent.click(trigger);
  await screen.findAllByRole('menuitem');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(trigger).toHaveFocus();
});

it('方向键打开并浏览历史，靠右时子菜单向左展开', async () => {
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(window.innerWidth - 60, 0, 60, 24),
  );
  render(<MappingHistoryMenu onSelect={onSelect} />);
  fireEvent.keyDown(screen.getByRole('button', { name: '录制历史' }), { key: 'ArrowRight' });
  const entries = await screen.findAllByRole('menuitem');
  await waitFor(() => expect(entries[0]).toHaveFocus());
  expect(screen.getByRole('menu')).toHaveClass('fixed');
  expect(screen.getByRole('menu').parentElement).toBe(document.body);
  expect(screen.getByRole('menu')).toHaveStyle({ left: `${window.innerWidth - 304}px` });
  fireEvent.keyDown(entries[0]!, { key: 'ArrowDown' });
  expect(entries[1]).toHaveFocus();
  bounds.mockRestore();
});

it('加载失败显示真实错误，重新打开可重试', async () => {
  vi.mocked(listDatasets).mockRejectedValueOnce(new Error('历史读取失败'));
  render(<MappingHistoryMenu onSelect={onSelect} />);
  const trigger = screen.getByRole('button', { name: '录制历史' });
  fireEvent.click(trigger);
  expect(await screen.findByRole('alert')).toHaveTextContent('历史读取失败');
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  await screen.findAllByRole('menuitem');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('空历史不显示计数或长篇空态说明', async () => {
  vi.mocked(listDatasets).mockResolvedValue({ datasets: [] });
  render(<MappingHistoryMenu onSelect={onSelect} />);
  fireEvent.click(screen.getByRole('button', { name: '录制历史' }));
  await waitFor(() => expect(screen.getByRole('menu')).toHaveAttribute('aria-busy', 'false'));
  expect(screen.queryByRole('menuitem')).toBeNull();
  expect(screen.queryByText(/0\/0|还没有/)).toBeNull();
});
