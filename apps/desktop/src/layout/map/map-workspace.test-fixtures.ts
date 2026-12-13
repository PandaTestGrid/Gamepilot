import { createElement } from 'react';
import { vi } from 'vitest';
import type { PerceptionProfile, PerceptionObservation } from '@/lib/rpc/nav-perception';
import type { NormRect } from '@/types';

export const PROCESSING = {
    grayscale: false,
    threshold: 0,
    invert: false,
    denoise: false,
    bwRed: 0,
    bwYellow: 0,
    bwGreen: 0,
    bwCyan: 0,
    bwBlue: 0,
    bwMagenta: 0,
    levelBlack: 0,
    levelWhite: 255,
    levelGamma: 1,
    levelOutBlack: 0,
    levelOutWhite: 255,
  };
export const SUMMARY = { id: 'm1', name: '蒙德', width: 1000, height: 800, waypointCount: 0, updatedAt: '' };
export const MAP = {
  id: 'm1',
  name: '蒙德',
  width: 1000,
  height: 800,
  processing: PROCESSING,
  waypoints: [],
  minimapRoi: null,
};
export const LOADED = {
  map: MAP,
  preview: 'data:image/png;base64,AAAA',
  previewWidth: 1000,
  previewHeight: 800,
};
export const ROI: NormRect = [0.7, 0.02, 0.25, 0.3];
export const EMPTY_PROFILE: PerceptionProfile = { version: 1, revision: 0, mapId: 'm1', roi: null, activeTargetId: null, targets: [] };
export const SAMPLE = { id: 's1', image: 'data:image/png;base64,SAMPLE', width: 200, height: 200, polygon: [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]] as const, center: [0.4, 0.4] as const, tip: [0.7, 0.4] as const };
export const PROFILE: PerceptionProfile = { ...EMPTY_PROFILE, revision: 3, roi: ROI, activeTargetId: 't1', targets: [{ id: 't1', name: '玩家', samples: [SAMPLE] }] };
export const CANDIDATE = { sampleId: 's1', score: 0.85, center: [0.4, 0.4] as const, tip: [0.7, 0.4] as const, angle: 90, bbox: [0.2, 0.2, 0.4, 0.4] as const };
export const OBSERVATION: PerceptionObservation = { mapId: 'm1', profileRevision: 3, targetId: 't1', status: 'matched', image: 'data:image/png;base64,SNAPSHOT', width: 200, height: 200, candidates: [CANDIDATE], selected: CANDIDATE };

// ---- RPC 替身：每个测试文件用惰性工厂 vi.mock('…', async () => (await import('./map-workspace.test-fixtures')).xxxModule()) 引用 ----
// 本文件只依赖 vitest 与 react，避免与被替身的模块形成循环。

export const nav = {
  list: vi.fn(), load: vi.fn(), save: vi.fn(), preview: vi.fn(), remove: vi.fn(), capture: vi.fn(),
  scanStart: vi.fn(), scanStatus: vi.fn(), scanStop: vi.fn(), scanCancel: vi.fn(), scanPause: vi.fn(),
  routePlan: vi.fn(), pose: vi.fn(), pixel: vi.fn(), facing: vi.fn(), create: vi.fn(), importMap: vi.fn(),
  sampleColor: vi.fn(), preset: vi.fn(),
};
export const perception = { load: vi.fn(), save: vi.fn(), observe: vi.fn() };
export const imageApi = { render: vi.fn() };
export const dialog = { pickFile: vi.fn() };
/** 通行区域编辑器替身的保存回调：测试里决定「保存并继续」成败。 */
export const walkabilityEditor = { save: vi.fn() };

export const navModule = () => ({
  DEFAULT_NAV_FACING: { color: null, radius: 0.2, offset: 0, clockwise: true, tolerance: 60, roi: null, anchor: null },
  DEFAULT_NAV_PROCESSING: PROCESSING,
  listNavMaps: nav.list, loadNavMap: nav.load, saveNavMap: nav.save, previewNavMap: nav.preview, deleteNavMap: nav.remove,
  captureNavFrame: nav.capture, navScanStart: nav.scanStart, navScanStatus: nav.scanStatus, navScanStop: nav.scanStop,
  navScanCancel: nav.scanCancel, navScanPause: nav.scanPause, planNavRoute: nav.routePlan, locateNavPose: nav.pose,
  readNavPixel: nav.pixel, detectNavFacing: nav.facing, createNavMap: nav.create, importNavMap: nav.importMap,
  sampleNavFacingColor: nav.sampleColor, navMapPreset: nav.preset,
});
export const navPerceptionModule = () => ({ loadNavPerception: perception.load, saveNavPerception: perception.save, observeNavPerception: perception.observe });
export const navImageModule = () => ({ renderNavImage: imageApi.render, exportNavImage: vi.fn() });
export const nativeDialogModule = () => ({ pickFileResult: dialog.pickFile });
export const frozenFrameModule = () => ({
  freezeCapturedFrame: (shot: { width: number; height: number }) => Promise.resolve({ ...shot, image: 'data:image/png;base64,FROZEN' }),
});
/** 通行区域编辑器替身：只暴露「完成 / 标记未保存 / 已保存」三个入口，驱动 MapWorkspace 的离开确认。 */
export const walkabilityWorkspaceModule = () => ({
  WalkabilityWorkspace: (props: { onClose: () => void; onSaved?: () => void; onState: (dirty: boolean, busy: boolean) => void; onSaveReady: (save: (() => Promise<boolean>) | null) => void }) =>
    createElement('section', { 'aria-label': '通行蒙版编辑器' },
      createElement('h2', null, '通行区域'),
      createElement('button', { type: 'button', onClick: props.onClose }, '完成'),
      createElement('button', { type: 'button', onClick: () => { props.onState(true, false); props.onSaveReady(walkabilityEditor.save); } }, '标记未保存'),
      createElement('button', { type: 'button', onClick: () => props.onSaved?.() }, '已保存')),
});
