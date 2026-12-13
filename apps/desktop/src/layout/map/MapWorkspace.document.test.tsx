import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MapWorkspace } from './MapWorkspace';
import { LOADED, MAP, nav } from './map-workspace.test-fixtures';
import { clickMap, closeDocument, documentsState, mapReady, openDocument, openPreparation, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 文档', () => {
  it('每份文档只加载自己的地图，互相独立，关闭守卫按文档注册并随卸载移除', async () => {
    nav.list.mockResolvedValue({ maps: [{ id: 'm1', name: '蒙德', width: 1000, height: 800, waypointCount: 0, updatedAt: '' }, { id: 'm2', name: '璃月', width: 1000, height: 800, waypointCount: 0, updatedAt: '' }] });
    nav.load.mockImplementation((id: string) => Promise.resolve(id === 'm2' ? { ...LOADED, map: { ...MAP, id: 'm2', name: '璃月' } } : LOADED));
    const view = render(<><div data-testid="doc-1"><MapWorkspace documentId="m1" mapId="m1" /></div><div data-testid="doc-2"><MapWorkspace documentId="m2" mapId="m2" active={false} /></div></>);
    await waitFor(() => expect(nav.load).toHaveBeenCalledWith('m1'));
    await waitFor(() => expect(nav.load).toHaveBeenCalledWith('m2'));
    expect(nav.load).toHaveBeenCalledTimes(2);
    const first = within(screen.getByTestId('doc-1'));
    const second = within(screen.getByTestId('doc-2'));
    fireEvent.change(await first.findByLabelText('安全边距'), { target: { value: '4' } });
    expect(second.getByLabelText('安全边距')).toHaveValue(0);
    expect(Object.keys(documentsState().documentGuards).sort()).toEqual(['m1', 'm2']);
    view.unmount();
    expect(documentsState().documentGuards).toEqual({});
  });

  it('关闭文档前先落盘；保存失败时保留文档，重试成功后移除', async () => {
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await screen.findByTestId('navigation-map');
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    clickMap();
    nav.save.mockRejectedValueOnce(new Error('落盘失败'));
    expect(await closeDocument('m1')).toBe(false);
    expect(documentsState().documents).toEqual([{ id: 'm1', name: '蒙德', projectId: 'default', draft: false }]);
    expect(nav.save).toHaveBeenCalled();
    const [mapId, saved] = nav.save.mock.calls[0] as [string, { waypoints: unknown[] }];
    expect(mapId).toBe('m1');
    expect(saved.waypoints).toHaveLength(1);
    expect(await closeDocument('m1')).toBe(true);
    expect(documentsState().documents).toEqual([]);
  });

  it('没有待保存内容时直接关闭，不写盘也不删除地图', async () => {
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(await closeDocument('m1')).toBe(true);
    expect(nav.save).not.toHaveBeenCalled();
    expect(nav.remove).not.toHaveBeenCalled();
  });

  it('采集进行中拒绝关闭，也不取消或停止采集', async () => {
    const user = userEvent.setup();
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: '暂停' });
    expect(await closeDocument('m1')).toBe(false);
    expect(documentsState().documents).toHaveLength(1);
    expect(nav.scanCancel).not.toHaveBeenCalled();
    expect(nav.scanStop).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: '暂停' })).not.toBeInTheDocument());
  });
});

describe('地图工作区 · 标签名', () => {
  it('地图载入后标签名同步成地图名', async () => {
    openDocument('m1', '旧标签');
    const before = documentsState().revision;
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await waitFor(() => expect(documentsState().documents[0]?.name).toBe('蒙德'));
    expect(documentsState().revision).toBe(before + 1);
  });

  it('地图名变化后标签名跟着变', async () => {
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    nav.save.mockResolvedValue({ map: { ...MAP, name: '新名字' } });
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    clickMap();
    await waitFor(() => expect(documentsState().documents[0]?.name).toBe('新名字'), { timeout: 2000 });
  });

  it('地图不存在或还没创建时不改标签名', async () => {
    openDocument('zzz', '原标签');
    render(<MapWorkspace documentId="zzz" mapId="zzz" />);
    await screen.findByText('地图不存在');
    await act(async () => { await Promise.resolve(); });
    expect(documentsState().documents[0]?.name).toBe('原标签');
  });
});
