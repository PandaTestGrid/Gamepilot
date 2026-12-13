import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@/stores/session.store';
import { MapWorkspace } from './MapWorkspace';
import { dialog, LOADED, MAP, nav, SUMMARY } from './map-workspace.test-fixtures';
import { closeDocument, createDraft, documentsState, MapDocumentsHost, mapReady, resetMapWorkspaceMocks } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

const draftRegion = () => within(screen.getByRole('region', { name: '新地图草稿' }));
/** 在 store 里开一份草稿文档并按 HomeEditorPane 的方式渲染。 */
function renderDraftDocument(): string {
  const id = documentsState().openDraft();
  render(<MapDocumentsHost />);
  return id;
}

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 新地图草稿文档', () => {
  it('挂载即弹出命名对话框，默认名按已有地图数递增，此时不加载任何地图', async () => {
    render(<MapWorkspace documentId="draft-1" mapId={null} />);
    const dialogRoot = screen.getByRole('dialog', { name: '新建地图' });
    expect(dialogRoot).toBeVisible();
    expect(screen.getByRole('textbox', { name: '地图名称' })).toHaveFocus();
    await waitFor(() => expect(nav.list).toHaveBeenCalledWith('default'));
    expect(nav.load).not.toHaveBeenCalled();
    expect(screen.queryByTestId('navigation-map')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '新地图草稿' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建地图' })).toBeEnabled();
    fireEvent.change(screen.getByRole('textbox', { name: '地图名称' }), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: '创建地图' })).toBeDisabled();
  });

  it.each(['Escape', '取消'] as const)('命名时按 %s 取消会关闭文档', async how => {
    const id = renderDraftDocument();
    expect(documentsState().documents).toEqual([{ id, name: '新地图', projectId: 'default', draft: true }]);
    if (how === 'Escape') fireEvent.keyDown(screen.getByRole('textbox', { name: '地图名称' }), { key: 'Escape' });
    else fireEvent.click(within(screen.getByRole('dialog', { name: '新建地图' })).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(documentsState().documents).toEqual([]));
    expect(documentsState().selectedId).toBeNull();
    expect(nav.create).not.toHaveBeenCalled();
    expect(nav.save).not.toHaveBeenCalled();
  });

  it('命名后进入草稿画布：只有拍摄、导入、采集，没有需要已有地图的入口', async () => {
    render(<MapWorkspace documentId="draft-1" mapId={null} />);
    await createDraft();
    expect(screen.queryByRole('dialog', { name: '新建地图' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '新地图草稿' })).toHaveTextContent('新大陆');
    expect(screen.queryByTestId('navigation-map')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑通行区域' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '配置朝向感知' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('complementary', { name: '工具' })).getByRole('button', { name: '路点' })).toBeDisabled();
    expect(within(screen.getByRole('complementary', { name: '当前步骤工作面' })).getByRole('status')).toHaveTextContent('未选择地图');
    expect(screen.queryByRole('region', { name: '地图创建工具' })).not.toBeInTheDocument();
    expect(draftRegion().getByRole('button', { name: '拍摄当前画面' })).toBeEnabled();
    expect(draftRegion().getByRole('button', { name: '导入图片' })).toBeEnabled();
    expect(draftRegion().getByRole('button', { name: '采集地图' })).toBeEnabled();
    expect(nav.create).not.toHaveBeenCalled();
    expect(nav.save).not.toHaveBeenCalled();
    expect(nav.load).not.toHaveBeenCalled();
  });

  it('「取消新建」关闭文档；录制面板打开时也一样', async () => {
    const id = renderDraftDocument();
    await createDraft();
    fireEvent.click(screen.getByRole('button', { name: '录制地图' }));
    expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '取消新建' }));
    await waitFor(() => expect(documentsState().documents).toEqual([]));
    expect(documentsState().documents.map(item => item.id)).not.toContain(id);
  });

  it('通过 store 关闭草稿文档直接成功，不写盘', async () => {
    const id = renderDraftDocument();
    await createDraft();
    expect(await closeDocument(id)).toBe(true);
    expect(documentsState().documents).toEqual([]);
    expect(nav.save).not.toHaveBeenCalled();
  });

  it.each(['import', 'screenshot'] as const)('从%s创建成功后，文档在 store 里升级成真实地图并重新挂载打开', async source => {
    const id = renderDraftDocument();
    await createDraft();
    const next = { ...MAP, id: 'new-map', name: '新大陆' };
    nav.list.mockResolvedValue({ maps: [SUMMARY, { ...SUMMARY, id: next.id, name: next.name }] });
    nav.load.mockResolvedValue({ ...LOADED, map: next });
    nav.create.mockResolvedValue({ map: next });
    nav.importMap.mockResolvedValue({ map: next });
    dialog.pickFile.mockResolvedValue({ kind: 'picked', path: 'C:/map.png' });
    fireEvent.click(draftRegion().getByRole('button', { name: source === 'import' ? '导入图片' : '拍摄当前画面' }));
    await waitFor(() => expect(source === 'import' ? nav.importMap : nav.create).toHaveBeenCalledWith('新大陆', source === 'import' ? 'C:/map.png' : 'data:image/jpeg;base64,ROI', 'default'));
    await waitFor(() => expect(documentsState().documents).toEqual([{ id: 'new-map', name: '新大陆', projectId: 'default', draft: false }]));
    expect(documentsState().documents.map(item => item.id)).not.toContain(id);
    expect(documentsState().selectedId).toBe('new-map');
    expect(documentsState().revision).toBeGreaterThan(0);
    await mapReady('new-map');
    expect(screen.queryByRole('region', { name: '新地图草稿' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '新建地图' })).not.toBeInTheDocument();
  });

  it('取消选图或创建失败时保留草稿，文档不变', async () => {
    const id = renderDraftDocument();
    await createDraft();
    fireEvent.click(draftRegion().getByRole('button', { name: '导入图片' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '取消新建' })).toBeEnabled());
    expect(nav.importMap).not.toHaveBeenCalled();
    nav.create.mockRejectedValueOnce(new Error('无法创建地图'));
    fireEvent.click(draftRegion().getByRole('button', { name: '拍摄当前画面' }));
    await waitFor(() => expect(screen.getByText('无法创建地图')).toBeVisible());
    expect(screen.getByRole('region', { name: '新地图草稿' })).toHaveTextContent('新大陆');
    expect(screen.queryByTestId('navigation-map')).not.toBeInTheDocument();
    expect(documentsState().documents).toEqual([{ id, name: '新地图', projectId: 'default', draft: true }]);
    expect(nav.save).not.toHaveBeenCalled();
  });

  it('设备未连接时不能拍摄，导入与采集仍可用', async () => {
    useSessionStore.setState({ ready: {}, frames: {} });
    render(<MapWorkspace documentId="draft-1" mapId={null} />);
    await createDraft();
    expect(draftRegion().getByRole('button', { name: '拍摄当前画面' })).toBeDisabled();
    expect(draftRegion().getByRole('button', { name: '导入图片' })).toBeEnabled();
    expect(draftRegion().getByRole('button', { name: '采集地图' })).toBeEnabled();
  });
});
