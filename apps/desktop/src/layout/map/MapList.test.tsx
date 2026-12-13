import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MapList } from './MapList';
import { useMapDocumentsStore as store } from '@/stores/map-documents.store';

const api = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/lib/rpc', async (original) => ({ ...await original<typeof import('@/lib/rpc')>(), listNavMaps: api.list }));
const MAPS = [{ id: 'm1', name: '蒙德', width: 10, height: 10, waypointCount: 0, updatedAt: '' }, { id: 'm2', name: '璃月', projectId: 'p', width: 10, height: 10, waypointCount: 0, updatedAt: '' }];
beforeEach(() => { vi.resetAllMocks(); store.setState(store.getInitialState()); api.list.mockResolvedValue({ maps: MAPS }); });

it('lists maps across every project, with no project concept', async () => {
  render(<MapList />);
  expect(await screen.findByRole('button', { name: '蒙德' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '璃月' })).toBeInTheDocument();
  expect(api.list).toHaveBeenCalledWith();
  expect(screen.queryByText(/项目/)).not.toBeInTheDocument();
});
it('opens a map as its own document and marks it', async () => {
  render(<MapList />);
  fireEvent.click(await screen.findByRole('button', { name: '璃月' }));
  expect(store.getState().documents).toEqual([{ id: 'm2', name: '璃月', projectId: 'p', draft: false }]);
  expect(screen.getByRole('button', { name: '璃月' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('button', { name: '蒙德' })).not.toHaveAttribute('aria-current');
});
it('「新建」opens an empty draft document', async () => {
  render(<MapList />);
  await screen.findByRole('button', { name: '蒙德' });
  fireEvent.click(screen.getByRole('button', { name: '新建地图' }));
  expect(store.getState().documents[0]).toMatchObject({ name: '新地图', draft: true });
});
it('reloads when a map is created or renamed', async () => {
  render(<MapList />);
  await screen.findByRole('button', { name: '蒙德' });
  api.list.mockResolvedValue({ maps: [...MAPS, { ...MAPS[0]!, id: 'm3', name: '新大陆' }] });
  act(() => { const id = store.getState().openDraft(); store.getState().promoteDraft(id, { id: 'm3', name: '新大陆' }); });
  await waitFor(() => expect(screen.getByRole('button', { name: '新大陆' })).toBeInTheDocument());
});
it('shows list errors', async () => {
  api.list.mockRejectedValue(new Error('引擎未就绪'));
  render(<MapList />);
  expect(await screen.findByRole('alert')).toHaveTextContent('引擎未就绪');
});
