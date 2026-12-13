import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MapWorkspace } from './MapWorkspace';
import { LOADED, MAP, nav, walkabilityEditor } from './map-workspace.test-fixtures';
import { closeDocument, documentsState, mapReady, openDocument, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

const editor = () => screen.getByRole('region', { name: '通行蒙版编辑器' });
const dirtyEditor = (): void => { fireEvent.click(within(editor()).getByRole('button', { name: '标记未保存' })); };
const leaveDialog = () => screen.findByRole('alertdialog');
async function openEditor(): Promise<void> {
  openDocument();
  await mapReady();
  fireEvent.click(screen.getByRole('button', { name: '编辑通行区域' }));
  await screen.findByRole('heading', { name: '通行区域' });
}
/** 发起关闭但不等待结果：确认框要在关闭完成前操作。 */
function startClosing(): { result: () => Promise<boolean> } {
  let closing!: Promise<boolean>;
  act(() => { closing = documentsState().closeDocument('m1'); });
  return { result: async () => { let closed = false; await act(async () => { closed = await closing; }); return closed; } };
}

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 通行区域编辑', () => {
  it('在同一张地图画布里编辑；右栏保留，工具条与浮层让位，完成后恢复', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.queryByRole('button', { name: '编辑地图' })).not.toBeInTheDocument();
    const canvas = screen.getByTestId('navigation-map');
    const originalImage = screen.getByRole('img', { name: '导航地图' });
    const properties = screen.getByRole('complementary', { name: '当前步骤工作面' });
    fireEvent.click(screen.getByRole('button', { name: '编辑通行区域' }));
    expect(await screen.findByRole('heading', { name: '通行区域' })).toBeVisible();
    expect(screen.getByTestId('navigation-map')).toBe(canvas);
    expect(screen.getByRole('img', { name: '导航地图' })).toBe(originalImage);
    expect(within(canvas).getByRole('heading', { name: '通行区域' })).toBeVisible();
    expect(properties).toBeVisible();
    expect(properties.parentElement).not.toHaveAttribute('inert');
    for (const name of ['配置朝向感知', '录制地图', '编辑通行区域']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '工具' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('地图底栏')).not.toBeInTheDocument();
    for (const name of ['地图素材', '定位配置', '路线编辑', '运行控制', '开始寻路']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(within(properties).getByLabelText('安全边距')).toBeDisabled();
    expect(within(properties).getByLabelText('寻路网格')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(screen.queryByRole('heading', { name: '通行区域' })).not.toBeInTheDocument();
    expect(screen.getByTestId('navigation-map')).toBe(canvas);
    expect(screen.getByRole('button', { name: '编辑通行区域' })).toBeVisible();
    expect(screen.getByRole('button', { name: '配置朝向感知' })).toBeVisible();
    expect(screen.getByRole('complementary', { name: '工具' })).toBeVisible();
    expect(within(properties).getByLabelText('安全边距')).toBeEnabled();
  });

  it('保存通行区域后清掉已规划的路线', async () => {
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, waypoints: [{ id: 'a', name: '起点', x: 1, y: 1 }, { id: 'b', name: '终点', x: 9, y: 9 }] } });
    nav.routePlan.mockResolvedValue({ mapId: 'm1', route: [[1, 1], [9, 9]], length: 2 });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    fireEvent.click(screen.getByRole('button', { name: '规划路线' }));
    expect(await screen.findByTestId('nav-route-length')).toHaveTextContent('2 格');
    fireEvent.click(screen.getByRole('button', { name: '编辑通行区域' }));
    await screen.findByRole('heading', { name: '通行区域' });
    expect(screen.getByRole('button', { name: '规划路线' })).toBeDisabled();
    fireEvent.click(within(editor()).getByRole('button', { name: '已保存' }));
    await waitFor(() => expect(screen.queryByTestId('nav-route-length')).not.toBeInTheDocument());
  });
});

describe('地图工作区 · 关闭文档时的通行区域', () => {
  it('没有未保存修改时直接关闭，不弹确认也不保存', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    expect(await closeDocument('m1')).toBe(true);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(walkabilityEditor.save).not.toHaveBeenCalled();
    expect(documentsState().documents).toEqual([]);
  });

  it('有未保存修改时先自动保存，成功后关闭', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    dirtyEditor();
    expect(await closeDocument('m1')).toBe(true);
    expect(walkabilityEditor.save).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(documentsState().documents).toEqual([]);
  });

  it('自动保存失败时弹出确认框并显示原因，取消后文档与编辑保持', async () => {
    walkabilityEditor.save.mockResolvedValue(false);
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    dirtyEditor();
    const closing = startClosing();
    const dialog = await leaveDialog();
    expect(within(dialog).getByRole('heading', { name: '通行区域有未保存修改' })).toBeVisible();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('自动保存未完成，请重试或留在编辑中');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(await closing.result()).toBe(false);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: '通行区域' })).toBeVisible();
    expect(documentsState().documents).toHaveLength(1);
    expect(nav.remove).not.toHaveBeenCalled();
  });

  it('确认框选「不保存，继续」则关闭文档', async () => {
    walkabilityEditor.save.mockResolvedValue(false);
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    dirtyEditor();
    const closing = startClosing();
    fireEvent.click(within(await leaveDialog()).getByRole('button', { name: '不保存，继续' }));
    expect(await closing.result()).toBe(true);
    expect(documentsState().documents).toEqual([]);
  });

  it('确认框里「保存并继续」失败显示错误，再试成功后关闭', async () => {
    walkabilityEditor.save.mockResolvedValue(false);
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    dirtyEditor();
    const closing = startClosing();
    fireEvent.click(within(await leaveDialog()).getByRole('button', { name: '保存并继续' }));
    await waitFor(() => expect(within(screen.getByRole('alertdialog')).getByRole('alert')).toHaveTextContent('保存未完成，请检查当前预览或处理错误后重试'));
    expect(documentsState().documents).toHaveLength(1);
    walkabilityEditor.save.mockResolvedValue(true);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '保存并继续' }));
    expect(await closing.result()).toBe(true);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(documentsState().documents).toEqual([]);
  });

  it('保存抛错时在确认框显示错误信息，取消后保留文档', async () => {
    walkabilityEditor.save.mockRejectedValue(new Error('写入通行图失败'));
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    dirtyEditor();
    const closing = startClosing();
    expect(within(await leaveDialog()).getByRole('alert')).toHaveTextContent('写入通行图失败');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取消' }));
    expect(await closing.result()).toBe(false);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(documentsState().documents).toHaveLength(1);
  });

  it('先取消再重试：第二次自动保存成功后关闭', async () => {
    walkabilityEditor.save.mockResolvedValueOnce(false);
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await openEditor();
    dirtyEditor();
    const closing = startClosing();
    fireEvent.click(within(await leaveDialog()).getByRole('button', { name: '取消' }));
    expect(await closing.result()).toBe(false);
    expect(screen.getByRole('heading', { name: '通行区域' })).toBeVisible();
    expect(await closeDocument('m1')).toBe(true);
    expect(walkabilityEditor.save).toHaveBeenCalledTimes(2);
    expect(documentsState().documents).toEqual([]);
  }, 1500);
});
