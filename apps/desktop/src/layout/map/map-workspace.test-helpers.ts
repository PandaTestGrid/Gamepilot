/** MapWorkspace.*.test.tsx 共用的复位与操作助手；RPC 替身与数据见 map-workspace.test-fixtures.ts。 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { expect, vi } from 'vitest';

import type { PerceptionProfile } from '@/lib/rpc/nav-perception';
import { useDeviceStore } from '@/stores/device.store';
import { useMapDocumentsStore } from '@/stores/map-documents.store';
import { useNavigationStore } from '@/stores/navigation.store';
import { useSessionStore } from '@/stores/session.store';
import { MapWorkspace } from './MapWorkspace';
import { dialog, EMPTY_PROFILE, imageApi, LOADED, MAP, nav, OBSERVATION, perception, PROFILE, ROI, SUMMARY, walkabilityEditor } from './map-workspace.test-fixtures';

/** 实时画面超过 3 秒没更新就算过期，所以每次取用时重新打时间戳。 */
export const streamFrame = () => ({ imageUrl: 'data:image/png;base64,STREAM', index: 1, resolution: [1000, 800] as [number, number], node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [], ts: Date.now() / 1000 });

/** 每个测试前调用：清空 store 与 localStorage，并把所有 RPC 替身恢复到「一张地图 m1 + 已连接设备」。 */
export function resetMapWorkspaceMocks(): void {
  useMapDocumentsStore.setState(useMapDocumentsStore.getInitialState());
  useNavigationStore.getState().cancelRoiPick();
  localStorage.clear();
  imageApi.render.mockResolvedValue({ image: 'data:image/png;base64,IMAGE', width: 1000, height: 800 });
  vi.clearAllMocks();
  vi.stubGlobal('PointerEvent', MouseEvent);
  perception.load.mockImplementation((id: string) => Promise.resolve({ profile: { ...EMPTY_PROFILE, mapId: id } }));
  perception.save.mockImplementation((_id: string, revision: number, profile: PerceptionProfile) => Promise.resolve({ profile: { ...profile, revision: revision + 1 } }));
  perception.observe.mockResolvedValue(OBSERVATION);
  nav.list.mockResolvedValue({ maps: [SUMMARY] });
  nav.load.mockResolvedValue(LOADED);
  nav.save.mockResolvedValue({ map: MAP });
  nav.preview.mockResolvedValue({ preview: 'data:image/png;base64,BBBB', previewWidth: 1000, previewHeight: 800 });
  nav.capture.mockResolvedValue({ image: 'data:image/jpeg;base64,ROI', width: 200, height: 200 });
  nav.scanStart.mockResolvedValue({ scanId: 'scan-1' });
  nav.scanStatus.mockResolvedValue({
    scanId: 'scan-1', active: true, frames: 12, placed: 10, width: 640, height: 480,
    preview: 'data:image/png;base64,SCAN', previewWidth: 320, previewHeight: 240, elapsedMs: 3000, error: null,
  });
  nav.scanStop.mockResolvedValue({ map: { ...MAP, id: 'm3', name: '扫描图' }, preview: 'data:image/png;base64,SCAN', previewWidth: 640, previewHeight: 480 });
  nav.scanCancel.mockResolvedValue({ ok: true });
  nav.pixel.mockResolvedValue({ x: 10, y: 10, rgb: [200, 120, 30], hex: '#c8781e', gray: 134 });
  nav.sampleColor.mockResolvedValue([255, 200, 0]);
  dialog.pickFile.mockResolvedValue({ kind: 'cancelled' });
  walkabilityEditor.save.mockResolvedValue(true);
  useDeviceStore.setState({ activeId: 'dev-1' });
  useSessionStore.setState({ ready: { 'dev-1': true }, frames: { 'dev-1': streamFrame() } });
  // 画面框选在单测里直接给一个 ROI，不跑画面栏的鼠标拖拽
  useNavigationStore.setState({ requestRoiPick: vi.fn(() => Promise.resolve(ROI)) });
}

export function loadedWithProfile(profile: PerceptionProfile = PROFILE): void { perception.load.mockResolvedValue({ profile }); }

/** 等到文档里的地图画布载入完成，且只加载了这一张地图。 */
export async function mapReady(id = 'm1'): Promise<void> {
  await screen.findByTestId('navigation-map');
  expect(nav.load).toHaveBeenCalledWith(id);
}

type Preparation = '采集地图' | '截图或导入' | '图像处理';
/** 通过画布工具条打开采集 / 截图导入 / 图片处理，并等到对应面板可见。 */
export async function openPreparation(action: Preparation): Promise<void> {
  if (action === '图像处理') {
    fireEvent.click(await screen.findByRole('button', { name: '处理' }));
  } else {
    fireEvent.click(await screen.findByRole('button', { name: '截图' }));
    if (action === '采集地图') fireEvent.click(await screen.findByRole('button', { name: action }));
  }
  await waitFor(() => {
    if (action === '采集地图') expect(screen.getByRole('region', { name: '采集属性' })).toBeVisible();
    else if (action === '图像处理') expect(screen.getByRole('group', { name: '图片操作' })).toBeVisible();
    else expect(screen.getByRole('button', { name: '拍摄当前画面' })).toBeVisible();
  });
}

/** 在命名对话框里输入名称并创建，等到空画布草稿出现。 */
export async function createDraft(name = '新大陆'): Promise<void> {
  fireEvent.change(screen.getByRole('textbox', { name: '地图名称' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '创建地图' }));
  await screen.findByRole('region', { name: '新地图草稿' });
}

/** 与 HomeEditorPane 一致：每份文档一个 MapWorkspace，key 为文档 id，草稿升级后以新 key 重挂载。 */
export function MapDocumentsHost(): ReactNode {
  const documents = useMapDocumentsStore(state => state.documents);
  return createElement('div', null, documents.map(item => createElement(MapWorkspace, { key: item.id, documentId: item.id, mapId: item.draft ? null : item.id, projectId: item.projectId })));
}

/** 在 store 里先打开这张地图的文档，渲染的 MapWorkspace 用同一个 documentId。 */
export function openDocument(id = 'm1', name = '蒙德'): void {
  act(() => { useMapDocumentsStore.getState().openMap({ id, name }); });
}

export const documentsState = () => useMapDocumentsStore.getState();

/** 经 store 关闭文档（走注册的关闭守卫），返回是否真的关闭。 */
export async function closeDocument(id: string): Promise<boolean> {
  let closed = false;
  await act(async () => { closed = await useMapDocumentsStore.getState().closeDocument(id); });
  return closed;
}

/** 在地图画布上点一下（路点 / 取色器工具共用）。 */
export function clickMap(x = 120, y = 80): void {
  const map = screen.getByTestId('navigation-map');
  fireEvent.pointerDown(map, { button: 0, clientX: x, clientY: y, pointerId: 1 });
  fireEvent.pointerUp(map, { button: 0, clientX: x, clientY: y, pointerId: 1 });
}

/** 朝向感知浮层里的面板；浮层已收成罗盘时先悬停展开。 */
export function perceptionPanel(): HTMLElement {
  const panel = document.querySelector<HTMLElement>('[data-panel="目标感知"]')!;
  if (panel && !panel.closest('[hidden]')) return panel;
  const configure = screen.queryByRole('button', { name: '配置朝向感知' });
  if (configure) fireEvent.click(configure);
  const overlay = screen.queryByRole('region', { name: '朝向感知配置' });
  if (overlay) fireEvent.pointerEnter(overlay);
  return document.querySelector<HTMLElement>('[data-panel="目标感知"]')!;
}

export async function perceptionReady(button = '识别一次'): Promise<void> {
  perceptionPanel();
  await waitFor(() => { perceptionPanel(); expect(screen.getByRole('button', { name: button })).toBeEnabled(); });
}

export async function settle(): Promise<void> { await act(async () => { await Promise.resolve(); }); }
