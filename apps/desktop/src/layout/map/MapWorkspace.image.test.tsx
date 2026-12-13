import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MapWorkspace } from './MapWorkspace';
import { imageApi, nav } from './map-workspace.test-fixtures';
import { closeDocument, documentsState, mapReady, openDocument, openPreparation, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

const rotate = async (): Promise<void> => {
  await waitFor(() => expect(screen.getByRole('button', { name: '旋转90°' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '旋转90°' }));
  await waitFor(() => expect(imageApi.render).toHaveBeenLastCalledWith('m1', { rotate: 90 }));
};

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 图片处理', () => {
  it('在已挂载的同一张地图上用现有工具条处理，不另开页面或画布', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const canvas = screen.getByTestId('navigation-map');
    const toolbar = screen.getByRole('complementary', { name: '工具' });
    await openPreparation('图像处理');
    expect(screen.getByTestId('navigation-map')).toBe(canvas);
    expect(canvas).toBeVisible();
    expect(screen.getByRole('complementary', { name: '工具' })).toBe(toolbar);
    expect(toolbar).toContainElement(screen.getByRole('button', { name: '旋转90°' }));
    expect(toolbar).toContainElement(screen.getByRole('button', { name: 'OCR' }));
    const imageActions = screen.getByRole('group', { name: '图片操作' });
    expect(toolbar).toContainElement(imageActions);
    expect(imageActions).toContainElement(screen.getByRole('button', { name: '下载' }));
    expect(screen.queryByRole('complementary', { name: '图片属性' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '图片工具详情' })).not.toBeInTheDocument();
    for (const name of ['亮度', '对比度']) expect(screen.queryByRole('spinbutton', { name })).not.toBeInTheDocument();
    for (const name of ['灰度', '二值化']) expect(screen.queryByRole('checkbox', { name })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '另存地图' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /导出格式|图片格式/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '副本预览' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑副本' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('地图底栏')).toBeVisible();
    await rotate();
    await waitFor(() => expect(screen.getByRole('img', { name: '导航地图' })).toHaveAttribute('src', 'data:image/png;base64,IMAGE'));
    expect(screen.getByTestId('navigation-map')).toBe(canvas);
    fireEvent.click(screen.getByRole('button', { name: '处理' }));
    expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '导航地图' })).toHaveAttribute('src', 'data:image/png;base64,IMAGE');
    fireEvent.click(screen.getByRole('button', { name: '处理' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '撤销' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(imageApi.render).toHaveBeenLastCalledWith('m1', {}));
    expect(screen.getByTestId('navigation-map')).toBe(canvas);
    expect(nav.save).not.toHaveBeenCalled();
  });

  it('处理时隐藏右栏路点与路线，退出后恢复', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const sidebar = screen.getByRole('complementary', { name: '当前步骤工作面' });
    fireEvent.click(screen.getByRole('button', { name: '配置朝向感知' }));
    expect(await screen.findByRole('region', { name: '朝向感知配置' })).toBeVisible();
    await openPreparation('图像处理');
    expect(screen.queryByRole('region', { name: '朝向感知配置' })).not.toBeInTheDocument();
    expect(sidebar).not.toBeVisible();
    expect(sidebar.parentElement).toHaveAttribute('hidden');
    expect(sidebar.parentElement).toHaveAttribute('inert');
    expect(screen.queryByRole('region', { name: '采集属性' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '选择' }));
    expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
    expect(sidebar).toBeVisible();
    expect(sidebar.parentElement).not.toHaveAttribute('inert');
    expect(screen.getByRole('button', { name: '配置朝向感知' })).toBeVisible();
  });

  it('旧的图片草稿不会恢复，也不会盖住采集', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    expect(screen.getByRole('complementary', { name: '工具' })).toBeVisible();
    await openPreparation('采集地图');
    expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
    await openPreparation('图像处理');
    await waitFor(() => expect(screen.getByRole('button', { name: '旋转90°' })).toBeEnabled());
    expect(screen.queryByRole('checkbox', { name: '二值化' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '图片操作' })).toBeVisible();
    await openPreparation('采集地图');
    expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
    await openPreparation('图像处理');
    await waitFor(() => expect(screen.getByRole('button', { name: '旋转90°' })).toBeEnabled());
    expect(screen.queryByRole('checkbox', { name: '二值化' })).not.toBeInTheDocument();
    expect(nav.save).not.toHaveBeenCalled();
  });

  it('换工具退出处理时丢弃临时修改，不走草稿 RPC，也没有放弃确认', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<MapWorkspace documentId="m1" mapId="m1" />);
      await mapReady();
      expect(screen.queryByRole('button', { name: '旋转90°' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: '地图网格' })).not.toBeInTheDocument();
      await openPreparation('图像处理');
      await screen.findByRole('group', { name: '图片操作' });
      await rotate();
      fireEvent.click(screen.getByRole('button', { name: '路点' }));
      expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
      expect(confirm).not.toHaveBeenCalled();
      expect(screen.getByTestId('navigation-map')).toBeVisible();
      await openPreparation('图像处理');
      await waitFor(() => expect(imageApi.render).toHaveBeenLastCalledWith('m1', {}));
      expect(screen.getByRole('button', { name: '撤销' })).toBeDisabled();
      expect(nav.save).not.toHaveBeenCalled();
    } finally { confirm.mockRestore(); }
  });

  it('未改动的图片控件换工具时不弹放弃确认', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<MapWorkspace documentId="m1" mapId="m1" />);
      await mapReady();
      await openPreparation('图像处理');
      await screen.findByRole('group', { name: '图片操作' });
      await waitFor(() => expect(screen.getByRole('button', { name: '裁剪' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: '裁剪' }));
      await screen.findByRole('spinbutton', { name: '裁剪X' });
      fireEvent.click(screen.getByRole('button', { name: '取色器' }));
      expect(screen.getByTestId('navigation-map')).toBeVisible();
      expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'color');
      expect(screen.queryByRole('spinbutton', { name: '裁剪X' })).not.toBeInTheDocument();
      expect(confirm).not.toHaveBeenCalled();
    } finally { confirm.mockRestore(); }
  });

  it('有未保存的处理时拒绝关闭文档，撤销后可以关闭，且从不写盘', async () => {
    openDocument();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('图像处理');
    await rotate();
    await waitFor(() => expect(screen.getByRole('button', { name: '撤销' })).toBeEnabled());
    expect(await closeDocument('m1')).toBe(false);
    expect(screen.getByRole('group', { name: '图片操作' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(imageApi.render).toHaveBeenLastCalledWith('m1', {}));
    await waitFor(() => expect(screen.getByRole('button', { name: '撤销' })).toBeDisabled());
    expect(await closeDocument('m1')).toBe(true);
    expect(documentsState().documents).toEqual([]);
    expect(nav.save).not.toHaveBeenCalled();
  });

  it('采集进行中不能打开图片处理', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: '暂停' });
    fireEvent.click(screen.getByRole('button', { name: '处理' }));
    expect(screen.queryByRole('group', { name: '图片操作' })).not.toBeInTheDocument();
    expect(imageApi.render).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalled());
  });
});
