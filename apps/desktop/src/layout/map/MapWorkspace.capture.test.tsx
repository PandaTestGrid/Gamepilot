import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDeviceStore } from '@/stores/device.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { MapWorkspace } from './MapWorkspace';
import { LOADED, MAP, nav, ROI, SUMMARY } from './map-workspace.test-fixtures';
import { createDraft, documentsState, MapDocumentsHost, mapReady, openDocument, openPreparation, resetMapWorkspaceMocks, streamFrame } from './map-workspace.test-helpers';

vi.mock('./walkability/WalkabilityWorkspace', async () => (await import('./map-workspace.test-fixtures')).walkabilityWorkspaceModule());
vi.mock('@/lib/rpc/nav', async () => (await import('./map-workspace.test-fixtures')).navModule());
vi.mock('@/lib/rpc/nav-image', async () => (await import('./map-workspace.test-fixtures')).navImageModule());
vi.mock('@/lib/rpc/nav-perception', async () => (await import('./map-workspace.test-fixtures')).navPerceptionModule());
vi.mock('@/lib/window/native-dialog', async () => (await import('./map-workspace.test-fixtures')).nativeDialogModule());
vi.mock('@/layout/perception/frozen-frame', async () => (await import('./map-workspace.test-fixtures')).frozenFrameModule());

const requestRoiPick = useNavigationStore.getState().requestRoiPick;

beforeEach(resetMapWorkspaceMocks);

describe('地图工作区 · 录制地图', () => {
  it('录制面板浮在地图画布右上，不进右栏；采集中可收起而不中断', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const config = screen.getByRole('complementary', { name: '当前步骤工作面' });
    const runtime = screen.getByRole('button', { name: '配置朝向感知' });
    const record = screen.getByRole('button', { name: '录制地图' });
    expect(runtime.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'map');
    expect(record.parentElement).toHaveClass('flex', 'flex-row', 'flex-nowrap');
    await user.click(record);
    const floating = screen.getByRole('region', { name: '采集属性' });
    const capture = within(floating).getByTestId('capture-panel');
    expect(floating).toHaveClass('absolute', 'right-2', 'top-12', 'w-80', 'max-w-[calc(100%-16px)]');
    expect(floating.querySelector('[data-panel="采集"]')).toHaveClass('overflow-y-auto', 'overscroll-contain');
    expect(config).not.toContainElement(floating);
    expect(floating.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'map');
    expect(within(floating).getByRole('heading', { name: '录制地图' })).toBeVisible();
    expect(runtime).toBeVisible();
    expect(screen.getAllByTestId('capture-panel')).toEqual([capture]);

    const pointerEvent = new MouseEvent('pointerdown', { bubbles: true });
    const wheelEvent = new WheelEvent('wheel', { bubbles: true });
    const pointerStop = vi.spyOn(pointerEvent, 'stopPropagation');
    const wheelStop = vi.spyOn(wheelEvent, 'stopPropagation');
    fireEvent(floating, pointerEvent);
    fireEvent(floating, wheelEvent);
    expect(pointerStop).toHaveBeenCalled();
    expect(wheelStop).toHaveBeenCalled();

    await user.selectOptions(within(floating).getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(within(floating).getByRole('button', { name: '开始采集' }));
    expect(runtime).toBeDisabled();
    expect(screen.getByRole('button', { name: '编辑通行区域' })).toBeDisabled();
    await user.click(within(floating).getByRole('button', { name: '关闭录制地图' }));
    expect(screen.queryByRole('region', { name: '采集属性' })).not.toBeInTheDocument();
    expect(nav.scanCancel).not.toHaveBeenCalled();
    expect(nav.scanStop).not.toHaveBeenCalled();
    expect(record).toHaveAttribute('aria-expanded', 'false');
    await user.click(record);
    expect(floating).toBeVisible();
    expect(screen.getAllByTestId('capture-panel')).toEqual([capture]);
    expect(within(config).queryByRole('button', { name: '配置朝向感知' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '配置朝向感知' })).toBe(runtime);
    await user.click(within(floating).getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalled());
  });

  it('顶部按钮顺序：编辑通行区域、配置朝向感知、录制地图；已有地图可续采并另存新名', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const config = screen.getByRole('complementary', { name: '当前步骤工作面' });
    expect(within(screen.getByRole('complementary', { name: '工具' })).queryByRole('button', { name: '采集' })).not.toBeInTheDocument();
    expect(within(config).queryByRole('button', { name: '录制地图' })).not.toBeInTheDocument();
    const edit = screen.getByRole('button', { name: '编辑通行区域' });
    const record = screen.getByRole('button', { name: '录制地图' });
    const direction = screen.getByRole('button', { name: '配置朝向感知' });
    expect(edit.nextElementSibling).toBe(direction);
    expect(direction.nextElementSibling).toBe(record);
    expect(direction.parentElement).toBe(edit.parentElement);
    expect(screen.getAllByRole('button', { name: '配置朝向感知' })).toHaveLength(1);
    await user.click(record);
    expect(screen.queryByRole('dialog', { name: '新建地图' })).not.toBeInTheDocument();
    expect(screen.getByTestId('navigation-map')).toBeVisible();
    expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '基于当前地图继续采集' }));
    await waitFor(() => expect(nav.scanStart).toHaveBeenCalledWith('dev-1', [0.02, 0.12, 0.78, 0.66], 'world-map', 'default', .5, .25, 'm1'));
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalledWith('scan-1', '蒙德 续采'));
  });

  it('新地图草稿：命名后可采集，不出现需要已有地图的入口', async () => {
    render(<MapWorkspace documentId="draft-1" mapId={null} />);
    expect(screen.getByRole('dialog', { name: '新建地图' })).toBeVisible();
    await createDraft();
    expect(screen.getByRole('button', { name: '拍摄当前画面' })).toBeVisible();
    expect(screen.getByRole('button', { name: '导入图片' })).toBeVisible();
    fireEvent.click(within(screen.getByRole('region', { name: '新地图草稿' })).getByRole('button', { name: '采集地图' }));
    expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    expect(screen.getByTestId('navigation-capture')).toBeVisible();
    expect(screen.queryByRole('button', { name: '基于当前地图继续采集' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('navigation-processing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('navigation-map')).not.toBeInTheDocument();
    expect(within(screen.getByRole('complementary', { name: '工具' })).queryByRole('button', { name: '朝向' })).not.toBeInTheDocument();
    expect(nav.load).not.toHaveBeenCalled();
  });

  it('截图与导入面板浮在地图上，不在右栏', async () => {
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '截图' }));
    const tools = screen.getByRole('region', { name: '地图创建工具' });
    expect(within(tools).getByRole('button', { name: '拍摄当前画面' })).toBeVisible();
    expect(within(tools).getByRole('button', { name: '导入图片' })).toBeVisible();
    expect(screen.getByRole('complementary', { name: '当前步骤工作面' })).not.toContainElement(tools);
    expect(screen.getByTestId('map-main-surface')).toContainElement(tools);
    expect(tools.closest('[data-dock-panel]')).toHaveAttribute('data-dock-panel', 'map');
  });

  it('截图工具：拍摄当前画面建一张地图，新地图另开一个标签并打开', async () => {
    const user = userEvent.setup();
    const shot = { ...MAP, id: 'm9', name: '地图 9' };
    nav.list.mockResolvedValueOnce({ maps: [SUMMARY] });
    nav.list.mockResolvedValue({ maps: [{ ...SUMMARY, id: 'm9', name: '地图 9' }, SUMMARY] });
    nav.load.mockImplementation((id: string) => Promise.resolve(id === 'm9' ? { ...LOADED, map: shot } : LOADED));
    nav.create.mockResolvedValue({ map: shot });
    openDocument();
    render(<MapDocumentsHost />);
    await mapReady();
    await openPreparation('截图或导入');
    await user.click(screen.getByRole('button', { name: '拍摄当前画面' }));
    await waitFor(() => expect(nav.capture).toHaveBeenCalledWith('dev-1'));
    await waitFor(() => expect(nav.create).toHaveBeenCalledWith('地图 2', 'data:image/jpeg;base64,ROI', 'default'));
    await waitFor(() => expect(documentsState().documents.map(item => item.id)).toEqual(['m1', 'm9']));
    expect(documentsState().selectedId).toBe('m9');
    await waitFor(() => expect(nav.load).toHaveBeenCalledWith('m9'));
  });

  it('设备未连接时不能拍摄当前画面', async () => {
    act(() => { useSessionStore.setState({ ready: {}, frames: {} }); });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    fireEvent.click(screen.getByRole('button', { name: '截图' }));
    expect(within(screen.getByRole('region', { name: '地图创建工具' })).getByRole('button', { name: '拍摄当前画面' })).toBeDisabled();
    expect(nav.capture).not.toHaveBeenCalled();
  });
});

describe('地图工作区 · 采集', () => {
  it('小地图采集：框选 → 采集 → 结束保存后新地图另开标签', async () => {
    const user = userEvent.setup();
    const scannedMap = { ...MAP, id: 'm3', name: '扫描图' };
    nav.list.mockResolvedValueOnce({ maps: [SUMMARY] });
    nav.list.mockResolvedValue({ maps: [{ ...SUMMARY, id: 'm3', name: '扫描图' }, SUMMARY] });
    nav.load.mockImplementation((id: string) => Promise.resolve(id === 'm3' ? { ...LOADED, map: scannedMap } : LOADED));
    openDocument();
    render(<MapDocumentsHost />);
    await mapReady();
    await openPreparation('采集地图');
    expect(screen.getByTestId('capture-panel')).toBeVisible();
    await user.click(within(screen.getByTestId('capture-panel')).getByRole('button', { name: '框选区域' }));
    await waitFor(() => expect(nav.capture).toHaveBeenCalledWith('dev-1', ROI));
    expect(await screen.findByRole('img', { name: '实时选区画面' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    await waitFor(() => expect(nav.scanStart).toHaveBeenCalledWith('dev-1', ROI, 'manual', 'default', .5, .25, undefined));
    expect(screen.queryByRole('img', { name: '采集大图' })).not.toBeInTheDocument();
    expect(await screen.findByRole('img', { name: '采集拼接预览' })).toBeVisible();
    expect(await screen.findByText('10 帧 · 3s')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalledWith('scan-1', '地图 2'));
    await waitFor(() => expect(documentsState().documents.map(item => item.id)).toEqual(['m1', 'm3']));
    await waitFor(() => expect(nav.load).toHaveBeenCalledWith('m3'));
    await waitFor(() => expect(documentsState().documents[1]).toEqual({ id: 'm3', name: '扫描图', projectId: 'default', draft: false }));
  });

  it('续采当前地图：保存出的还是这张地图时只重新加载，不换标签', async () => {
    const user = userEvent.setup();
    nav.scanStop.mockResolvedValue({ map: MAP, preview: 'data:image/png;base64,SCAN', previewWidth: 640, previewHeight: 480 });
    openDocument();
    render(<MapDocumentsHost />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '基于当前地图继续采集' }));
    await waitFor(() => expect(nav.scanStart).toHaveBeenCalledWith('dev-1', [0.02, 0.12, 0.78, 0.66], 'world-map', 'default', .5, .25, 'm1'));
    const revision = documentsState().revision;
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.load).toHaveBeenCalledTimes(2));
    expect(nav.load).toHaveBeenLastCalledWith('m1');
    expect(documentsState().documents).toEqual([{ id: 'm1', name: '蒙德', projectId: 'default', draft: false }]);
    expect(documentsState().revision).toBe(revision);
    expect(screen.getByTestId('navigation-map')).toBeVisible();
  });

  it('新地图草稿里采集保存后，草稿标签升级为新地图', async () => {
    const user = userEvent.setup();
    const scanned = { ...MAP, id: 'm3', name: '扫描图' };
    nav.list.mockResolvedValue({ maps: [SUMMARY, { ...SUMMARY, id: 'm3', name: '扫描图' }] });
    nav.load.mockResolvedValue({ ...LOADED, map: scanned });
    nav.scanStop.mockResolvedValue({ map: scanned, preview: 'data:image/png;base64,SCAN', previewWidth: 640, previewHeight: 480 });
    const draftId = documentsState().openDraft();
    render(<MapDocumentsHost />);
    await createDraft('新大陆');
    fireEvent.click(within(screen.getByRole('region', { name: '新地图草稿' })).getByRole('button', { name: '采集地图' }));
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalledWith('scan-1', '新大陆'));
    await waitFor(() => expect(documentsState().documents.map(item => item.id)).toEqual(['m3']));
    expect(documentsState().documents.map(item => item.id)).not.toContain(draftId);
    expect(documentsState().documents[0]).toMatchObject({ draft: false });
    expect(documentsState().selectedId).toBe('m3');
    await mapReady('m3');
    expect(screen.queryByRole('region', { name: '新地图草稿' })).not.toBeInTheDocument();
  });

  it('手动采集选区只更新采集预览，不写入地图', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.click(within(screen.getByTestId('capture-panel')).getByRole('button', { name: '框选区域' }));
    await waitFor(() => expect(nav.capture).toHaveBeenCalledWith('dev-1', ROI));
    expect(screen.getByRole('button', { name: '开始采集' })).toBeEnabled();
    expect(nav.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '选择' }));
    expect(await screen.findByRole('button', { name: '配置朝向感知' })).toBeVisible();
  });

  it('先显示小预览，按需放大且保留实时选区', async () => {
    const user = userEvent.setup();
    let resolve!: (value: Awaited<ReturnType<typeof nav.scanStatus>>) => void;
    nav.scanStatus.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await screen.findByRole('img', { name: '实时选区画面' });
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    expect(screen.queryByRole('region', { name: '采集大图预览' })).not.toBeInTheDocument();
    const floating = screen.getByRole('region', { name: '采集属性' });
    expect(floating).toHaveClass('w-64');
    expect(within(floating).getByTestId('recording-header')).toHaveClass('absolute', 'opacity-0', 'pointer-events-none', 'group-focus-within/recording:opacity-100');
    expect(within(floating).queryByRole('group', { name: '地图来源' })).not.toBeInTheDocument();
    await user.click(within(floating).getByRole('button', { name: '放大采集预览' }));
    expect(screen.getByRole('region', { name: '采集大图预览' })).toBeVisible();
    expect(screen.queryByRole('img', { name: '采集大图' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: '实时选区画面' })).toHaveAttribute('src', 'data:image/png;base64,STREAM');
    expect(screen.queryByTestId('minimap-preview')).not.toBeInTheDocument();
    await act(async () => { resolve({ scanId: 'scan-1', active: true, frames: 1, placed: 1, width: 400, height: 200, preview: 'data:image/png;base64,LIVE', previewWidth: 400, previewHeight: 200, elapsedMs: 1, error: null }); await Promise.resolve(); });
    expect(screen.getByRole('img', { name: '采集大图' })).toHaveAttribute('src', 'data:image/png;base64,LIVE');
    expect(screen.queryByRole('button', { name: '关闭采集预览' })).not.toBeInTheDocument();
    await act(async () => { await new Promise((done) => setTimeout(done, 350)); });
    expect(screen.getByRole('region', { name: '采集大图预览' })).toBeVisible();
    expect(screen.getByRole('img', { name: '采集拼接预览' })).toBeVisible();
  });

  it('采集预览展开后替换地图画布，不显示多余工具栏', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await screen.findByRole('img', { name: '实时选区画面' });
    await user.click(screen.getByRole('button', { name: '放大采集预览' }));
    expect(screen.getByRole('region', { name: '采集大图预览' })).toBeVisible();
    expect(screen.queryByTestId('navigation-map')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('地图底栏')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭采集预览' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '缩小采集预览' })).not.toBeInTheDocument();
    expect(screen.queryByText('拼接地图')).not.toBeInTheDocument();
  });

  it('大地图预设裁出地图选区，可直接截取保存，新地图另开标签', async () => {
    const user = userEvent.setup();
    const created = { ...MAP, id: 'world-map', name: '大地图' };
    nav.create.mockResolvedValue({ map: created });
    nav.load.mockImplementation((id: string) => Promise.resolve(id === 'world-map' ? { ...LOADED, map: created } : LOADED));
    openDocument();
    render(<MapDocumentsHost />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await waitFor(() => expect(nav.capture).toHaveBeenCalledWith('dev-1', [0.02, 0.12, 0.78, 0.66], 'world-map'));
    nav.list.mockResolvedValue({ maps: [SUMMARY, { ...SUMMARY, id: 'world-map', name: '大地图' }] });
    await user.click(screen.getByRole('button', { name: '截取并保存' }));
    await waitFor(() => expect(nav.create).toHaveBeenCalledWith('地图 2', 'data:image/jpeg;base64,ROI', 'default'));
    await waitFor(() => expect(documentsState().documents.map(item => item.id)).toEqual(['m1', 'world-map']));
    await waitFor(() => expect(nav.load).toHaveBeenCalledWith('world-map'));
  });

  it('大地图连续采集使用预设；采集期间锁定模式与地图编辑', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    await waitFor(() => expect(nav.scanStart).toHaveBeenCalledWith('dev-1', [0.02, 0.12, 0.78, 0.66], 'world-map', 'default', .5, .25, undefined));
    expect(screen.queryByRole('combobox', { name: '采集模式' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '地图来源' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑通行区域' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '配置朝向感知' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '添加路点' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '路点' }));
    expect(screen.getByTestId('navigation-map')).toHaveAttribute('data-tool', 'select');
    expect(nav.scanStop).not.toHaveBeenCalled();
    expect(nav.scanCancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '结束并保存' }));
    await waitFor(() => expect(nav.scanStop).toHaveBeenCalledWith('scan-1', '地图 2'));
  });

  it('大地图允许手动覆盖选区，切回手动不沿用预设', async () => {
    const user = userEvent.setup();
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'world-map');
    await user.click(screen.getByRole('button', { name: '重新框选' }));
    await user.click(screen.getByRole('button', { name: '开始采集' }));
    await waitFor(() => expect(nav.scanStart).toHaveBeenCalledWith('dev-1', ROI, 'world-map', 'default', .5, .25, undefined));
    await user.click(within(screen.getByTestId('capture-panel')).getByRole('button', { name: '取消' }));
    expect(nav.scanCancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确认丢弃' }));
    await waitFor(() => expect(nav.scanCancel).toHaveBeenCalledWith('scan-1'));
    await openPreparation('采集地图');
    await user.selectOptions(screen.getByRole('combobox', { name: '采集模式' }), 'manual');
    expect(screen.getByRole('button', { name: '开始采集' })).toBeDisabled();
    expect(nav.save).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'commit'] as const)('框选采集区域%s时地图画布始终可见', async (outcome) => {
    useNavigationStore.setState({ requestRoiPick });
    render(<MapWorkspace documentId="m1" mapId="m1" />);
    await mapReady();
    const map = screen.getByTestId('navigation-map');
    expect(map).toBeVisible();
    await openPreparation('采集地图');
    fireEvent.click(within(screen.getByTestId('capture-panel')).getByRole('button', { name: '框选区域' }));
    expect(useNavigationStore.getState().roiPickActive).toBe(true);
    expect(map).toBeVisible();
    expect(screen.getByTestId('navigation-map')).toBe(map);
    await act(async () => {
      if (outcome === 'cancel') useNavigationStore.getState().cancelRoiPick();
      else useNavigationStore.getState().commitRoi(ROI);
      await Promise.resolve();
    });
    expect(useNavigationStore.getState().roiPickActive).toBe(false);
    expect(screen.getByTestId('navigation-map')).toBe(map);
    expect(map).toBeVisible();
    if (outcome === 'commit') await waitFor(() => expect(nav.capture).toHaveBeenCalledWith('dev-1', ROI));
    else expect(nav.capture).not.toHaveBeenCalled();
  });

  it('引擎断开重连与每帧新的分辨率数组都不会无限更新', async () => {
    nav.load.mockResolvedValue({ ...LOADED, map: { ...MAP, minimapRoi: ROI } });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      render(<MapWorkspace documentId="m1" mapId="m1" />);
      await mapReady();
      await openPreparation('采集地图');
      expect(within(screen.getByTestId('capture-panel')).getByRole('button', { name: '开始采集' })).toBeDisabled();
      expect(nav.capture).not.toHaveBeenCalled();
      act(() => {
        useDeviceStore.setState({ activeId: '' });
        useSessionStore.setState({ ready: {}, frames: {} });
      });
      expect(screen.getAllByText('设备未连接').length).toBeGreaterThan(0);
      act(() => { useDeviceStore.setState({ activeId: 'dev-1' }); });
      act(() => { useSessionStore.setState({ ready: { 'dev-1': true }, frames: { 'dev-1': streamFrame() } }); });
      for (let index = 0; index < 10; index++) {
        act(() => { useSessionStore.setState({ frames: { 'dev-1': {
          imageUrl: `data:image/png;base64,FRAME${index}`, index, resolution: [1600, 904],
          node: null, pending: null, tick: index, fps: 10, captureMs: 1, detections: [], ts: index,
        } } }); });
      }
      expect(screen.getByTestId('map-workspace')).toBeVisible();
      expect(screen.queryByText('设备未连接')).not.toBeInTheDocument();
      expect(errors.mock.calls.flat().map(String).join('\n')).not.toMatch(/maximum update depth|infinite loop/i);
    } finally { errors.mockRestore(); }
  });
});
