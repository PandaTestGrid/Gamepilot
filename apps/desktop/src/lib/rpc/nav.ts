/**
 * 导航地图 RPC（引擎 `nav.*`）：地图存储、处理预览、设备截图、自动拼接。
 *
 * 契约见 `docs/rpc.md` 的「导航地图」一节；引擎实现见 `engine/src/gamepilot/nav/`。
 * 地图坐标一律是**原图像素**，前端只负责按比例渲染。
 */
import { rpc } from './transport';

import type { NormRect } from '@/types';

/** 地图处理参数；`threshold = 0` 表示不做二值化。 */
export interface NavProcessing {
  readonly grayscale: boolean;
  readonly threshold: number;
  readonly invert: boolean;
  readonly denoise: boolean;
  /** 黑白六色通道权重（-100 压暗、0 不变、+100 提亮）。 */
  readonly bwRed: number;
  readonly bwYellow: number;
  readonly bwGreen: number;
  readonly bwCyan: number;
  readonly bwBlue: number;
  readonly bwMagenta: number;
  /** 色阶：输入黑场/白场、灰度系数、输出黑场/白场。 */
  readonly levelBlack: number;
  readonly levelWhite: number;
  readonly levelGamma: number;
  readonly levelOutBlack: number;
  readonly levelOutWhite: number;
}

export const DEFAULT_NAV_PROCESSING: NavProcessing = {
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

export interface NavWaypoint {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

export interface NavMapSummary {
  readonly projectId?: string;
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly waypointCount: number;
  readonly updatedAt: string;
}

export interface NavFacingConfig {
  /** 可选的箭头颜色提示（RGB）；null = 用 Otsu 自动二值化找轮廓。 */
  readonly color: readonly [number, number, number] | null;
  /** 搜索圆盘半径（占小地图短边比例）。 */
  readonly radius: number;
  /** 角度偏移，用来校正游戏箭头素材本身的偏转。 */
  readonly offset: number;
  /** true = 顺时针（0° 北、90° 东）；false = 逆时针。 */
  readonly clockwise: boolean;
  readonly tolerance: number;
  /** 兼容地图中保存的箭头子选区和最小轮廓面积。 */
  readonly arrowRoi?: NormRect | null;
  readonly min_area?: number;
  /** 朝向检测自己框的小地图区域（归一化）；null = 还没框。和采集的 minimapRoi 无关。 */
  readonly roi: NormRect | null;
  /** 你点选的那个箭头在小地图里的位置（0..1）；null = 用画面正中。 */
  readonly anchor: readonly [number, number] | null;
  /** 连续框选的朝向轮廓点（小地图预览内归一化坐标）；为空时使用 roi。 */
  readonly roiPolygon?: readonly (readonly [number, number])[] | null;
}

export const DEFAULT_NAV_FACING: NavFacingConfig = {
  color: null,
  radius: 0.2,
  offset: 0,
  clockwise: true,
  tolerance: 60,
  roi: null,
  anchor: null,
  roiPolygon: null,
};

export interface NavWalkableRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NavMap {
  readonly projectId?: string;
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly processing: NavProcessing;
  readonly waypoints: readonly NavWaypoint[];
  /** Explicit native-pixel traversability rectangles; legacy maps default to none. */
  readonly walkableRegions?: readonly NavWalkableRegion[];
  /** 采集时框选的小地图 ROI（归一化到设备帧）；导入的图没有就是 null。 */
  readonly minimapRoi?: NormRect | null;
  readonly facing?: NavFacingConfig;
}

export interface NavMapLoaded {
  readonly map: NavMap;
  /** 处理后、长边 ≤1600 的预览图（data URL）。 */
  readonly preview: string;
  readonly previewWidth: number;
  readonly previewHeight: number;
}

export interface NavPreview {
  readonly preview: string;
  readonly previewWidth: number;
  readonly previewHeight: number;
}

export interface NavCapture {
  /** 当前设备最新一帧或裁剪选区（无损 PNG data URL）。 */
  readonly image: string;
  readonly width: number;
  readonly height: number;
}

export interface NavSavePatch {
  readonly name?: string;
  readonly processing?: NavProcessing;
  readonly waypoints?: readonly NavWaypoint[];
  readonly minimapRoi?: NormRect | null;
  readonly facing?: NavFacingConfig;
}

/** 小地图采集进度：引擎边采边拼，前端持续读取已发布快照。 */
export interface NavScanStatus {
  readonly scanId: string;
  readonly active: boolean;
  readonly paused?: boolean;
  readonly state?: 'waiting' | 'waiting-display' | 'matching' | 'capturing' | 'paused' | 'stopped' | 'error' | 'limit' | 'disconnected' | 'buffer-overflow';
  readonly unchanged?: number;
  readonly unaligned?: number;
  readonly skipped?: number;
  readonly sourceState?: 'connected' | 'waiting' | 'stale' | 'disconnected' | 'error';
  readonly sourceFrameIndex?: number | null;
  readonly frameAgeMs?: number | null;
  readonly processingMs?: number;
  readonly registrationMs?: number;
  readonly publicationMs?: number;
  /** 原始选区帧 FIFO 积压；容量受引擎帧数和字节双重限制。 */
  readonly bufferFrames?: number;
  readonly bufferBytes?: number;
  readonly bufferDropped?: number;
  /** 已确认重复或被可信关键帧覆盖而合并的帧，不属于丢帧。 */
  readonly bufferCoalesced?: number;
  readonly sourceError?: string | null;
  readonly lastOutcome?: 'waiting-frame' | 'waiting-content' | 'unchanged' | 'unaligned' | 'placed' | 'skipped';
  /** 累计拼图的世界坐标原点；用于保持实时画布空间稳定。 */
  readonly originX?: number;
  readonly originY?: number;
  readonly frameRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  /** 收到的小地图帧数（含拼接失败被跳过的）。 */
  readonly frames: number;
  /** 真正拼进地图的帧数。 */
  readonly placed: number;
  readonly width: number;
  readonly height: number;
  readonly preview: string | null;
  readonly previewWidth: number;
  readonly previewHeight: number;
  readonly elapsedMs: number;
  readonly error: string | null;
}

export function listNavMaps(projectId?: string): Promise<{ readonly maps: readonly NavMapSummary[] }> {
  return rpc<{ maps: NavMapSummary[] }>('nav.map.list', { ...(projectId ? { projectId } : {}) });
}

export function createNavMap(name: string, image: string, projectId?: string): Promise<{ readonly map: NavMap }> {
  return rpc<{ map: NavMap }>('nav.map.create', { name, image, ...(projectId ? { projectId } : {}) });
}

export function importNavMap(name: string, path: string, projectId?: string): Promise<{ readonly map: NavMap }> {
  return rpc<{ map: NavMap }>('nav.map.import', { name, path, ...(projectId ? { projectId } : {}) });
}

export function loadNavMap(id: string): Promise<NavMapLoaded> {
  return rpc<NavMapLoaded>('nav.map.load', { id });
}

export function saveNavMap(id: string, patch: NavSavePatch): Promise<{ readonly map: NavMap }> {
  return rpc<{ map: NavMap }>('nav.map.save', { id, patch });
}

export function deleteNavMap(id: string): Promise<{ readonly ok: boolean }> {
  return rpc<{ ok: boolean }>('nav.map.delete', { id });
}

/** 处理预设：`auto` 按原图算出色阶拉伸 + Otsu 阈值；返回参数由调用方填进处理参数。 */
export function navMapPreset(id: string, preset: 'auto' | 'default'): Promise<{ readonly processing: NavProcessing }> {
  return rpc<{ processing: NavProcessing }>('nav.map.preset', { id, preset });
}

export function previewNavMap(id: string, processing: NavProcessing): Promise<NavPreview> {
  return rpc<NavPreview>('nav.map.preview', { id, processing });
}

export type NavCaptureProfile = 'manual' | 'world-map';

export function captureNavFrame(deviceId: string, roi?: NormRect, profile?: NavCaptureProfile): Promise<NavCapture> {
  return rpc<NavCapture>('nav.capture', { deviceId, ...(roi ? { roi } : {}), ...(profile ? { profile } : {}) });
}

export function stitchNavMap(name: string, images: readonly string[]): Promise<NavMapLoaded> {
  return rpc<NavMapLoaded>('nav.stitch', { name, images });
}

export interface NavScanStarted {
  readonly scanId: string;
  readonly resumed?: boolean;
  readonly roi?: NormRect;
  readonly deviceId?: string;
  readonly projectId?: string;
}

/** 开始采集，或重新接回同设备、同项目的未保存会话。 */
export function navScanStart(deviceId: string, roi: NormRect, profile?: NavCaptureProfile, projectId?: string, matchThreshold = 0.5, minOverlap = 0.25, baseMapId?: string): Promise<NavScanStarted> {
  return rpc<NavScanStarted>('nav.scan.start', { deviceId, roi, matchThreshold, minOverlap, ...(baseMapId ? { baseMapId } : {}), ...(profile ? { profile } : {}), ...(projectId ? { projectId } : {}) });
}

export function navScanStatus(scanId: string, displayedPlaced?: number, matchThreshold?: number, minOverlap?: number): Promise<NavScanStatus> {
  return rpc<NavScanStatus>('nav.scan.status', { scanId, ...(displayedPlaced !== undefined ? { displayedPlaced } : {}), ...(matchThreshold !== undefined ? { matchThreshold } : {}), ...(minOverlap !== undefined ? { minOverlap } : {}) });
}

export function navScanPause(scanId: string, paused: boolean): Promise<NavScanStatus> {
  return rpc<NavScanStatus>('nav.scan.pause', { scanId, paused });
}

export function navScanStop(scanId: string, name: string): Promise<NavMapLoaded> {
  return rpc<NavMapLoaded>('nav.scan.stop', { scanId, name });
}

export function navScanCancel(scanId: string): Promise<{ readonly ok: boolean }> {
  return rpc<{ ok: boolean }>('nav.scan.cancel', { scanId });
}

export interface NavPose {
  readonly mapId: string;
  readonly found: boolean;
  /** 角色在地图上的像素坐标；found 为 false 时没有。 */
  readonly x?: number;
  readonly y?: number;
  readonly score?: number;
}

/** 原图某个像素的颜色（取色器用，不受处理参数影响）。 */
export interface NavPixel {
  readonly x: number;
  readonly y: number;
  readonly rgb: readonly [number, number, number];
  readonly hex: string;
  /** 该像素的灰度值（0..255），可直接当二值化阈值。 */
  readonly gray: number;
}

export function readNavPixel(id: string, x: number, y: number): Promise<NavPixel> {
  return rpc<NavPixel>('nav.map.pixel', { id, x, y });
}

/** 在地图上定位角色：传 `image`（小地图帧）或由设备当前帧按地图选区裁剪。定位不到返回 found=false。 */
export function locateNavPose(
  id: string,
  source: {
    readonly image?: string;
    readonly deviceId?: string;
    /** 刚框选的小地图选区（优先于地图里记录的 minimapRoi）。 */
    readonly roi?: readonly [number, number, number, number];
  },
): Promise<NavPose> {
  return rpc<NavPose>('nav.pose', { id, ...source });
}

/** 一条路线的格子坐标（地图像素，整数）。 */
export type NavCell = readonly [number, number];

export interface NavRoute {
  readonly maskRevision?: number;
  readonly mapId: string;
  readonly route: readonly NavCell[];
  readonly length: number;
}

/** 按路点顺序在地图上规划 A* 路线；不可达时 RPC 抛中文错误。 */
export function planNavRoute(
  id: string,
  waypoints: readonly { readonly x: number; readonly y: number }[],
  walkableThreshold?: number,
  options?: { margin: number; gridSize: number },
): Promise<NavRoute> {
  return rpc<NavRoute>('nav.route.plan', {
    id,
    waypoints,
    ...(walkableThreshold === undefined ? {} : { walkableThreshold }),
    ...options,
  });
}

/** 小地图中心箭头朝向：0° = 上（北），顺时针。 */
export interface NavFacing {
  readonly mapId: string;
  readonly found: boolean;
  readonly angle?: number;
  /** 没加偏移的原始角度（校准用）。 */
  readonly raw?: number;
  /** 参与计算的轮廓点数 / 轮廓面积（用于判断可信度）。 */
  readonly pixels?: number;
  readonly area?: number;
  /** 被当成「尖」的那个点在选区内的归一化坐标（画出来给人看）。 */
  readonly tip?: readonly [number, number];
  /** 该轮廓的形心（归一化）。 */
  readonly centroid?: readonly [number, number];
  /** 检测到的箭头轮廓包围盒（选区内归一化 x/y/width/height）。 */
  readonly bbox?: readonly [number, number, number, number];
  /** 与检测结果完全相同的无损选区快照。 */
  readonly image?: string;
  readonly width?: number;
  readonly height?: number;
}

export function detectNavFacing(
  id: string,
  source: {
    readonly image?: string;
    readonly deviceId?: string;
    /** 可选箭头颜色提示。 */
    readonly color?: readonly [number, number, number];
    /** 刚框选的朝向选区（优先于地图记录的朝向 roi）。 */
    readonly roi?: readonly [number, number, number, number];
    /** 当前编辑值，避免防抖落盘前仍使用旧配置。 */
    readonly config?: NavFacingConfig;
  },
): Promise<NavFacing> {
  return rpc<NavFacing>('nav.facing', { id, ...source });
}

/** 从选区快照按相对坐标取色；不传快照时兼容设备实时帧坐标。 */
export function sampleNavFacingColor(
  id: string,
  deviceId: string,
  x: number,
  y: number,
  image?: string,
): Promise<{ readonly rgb: readonly [number, number, number]; readonly hex: string }> {
  return rpc<{ rgb: readonly [number, number, number]; hex: string }>('nav.facing.sample', {
    id,
    deviceId,
    x,
    y,
    ...(image ? { image } : {}),
  });
}