/** 录制域：录一条动作 / 录模板 / 录 OCR，以及 AI 标注用的帧录制。 */
import { type GraphPayload } from './graph';
import { type FrameAtPayload } from './recognizers';
import { rpc } from './transport';

export interface RecordResult {
  readonly label: string;
  readonly mode: 'template' | 'color' | 'ocr';
  /** 实际生效的搜索范围（纯色区域降级成颜色识别器时永远是 region） */
  readonly search: 'region' | 'full';
  readonly template: string;
  readonly rect: readonly [number, number, number, number];
  /** 这次模板挂在哪个界面上：`allocateNodeId` 时是**引擎分配**的 id，不一定是传下去的那个 */
  readonly nodeId?: string | null;
  readonly graph: GraphPayload;
}

/** 把一步手动操作录成脚本里的一条边（画面栏开着「录操作」时调） */
export function recordAction(
  deviceId: string,
  action: Record<string, unknown>,
  to?: string,
): Promise<{ edgeId: string; stepId?: string; graph: GraphPayload }> {
  return rpc<{ edgeId: string; stepId?: string; graph: GraphPayload }>('record.action', {
    deviceId,
    action,
    to,
  });
}

export function recordTemplate(params: {
  deviceId: string;
  rect: readonly [number, number, number, number];
  label: string;
  threshold: number;
  nodeId?: string;
  nodeName?: string;
  /** 「录一个新界面」→ 让引擎分配 id：界面上的 `node_N` 是本地序号，重启会重号（会撞上老界面） */
  allocateNodeId?: boolean;
  asEnter?: boolean;
  asActionTarget?: boolean;
  /** 搜索范围：region（默认，只在框选区域找）/ full（整帧找，目标位置不固定时用） */
  search?: 'region' | 'full';
}): Promise<RecordResult> {
  return rpc<RecordResult>('record.template', { ...params });
}

/** 框一块区域 + 填要认的字 → 注册 OCR 识别器（不需要模板图，但会留一张截图做证据）。 */
export function recordOcr(params: {
  deviceId: string;
  rect: readonly [number, number, number, number];
  label: string;
  text: string;
  mode?: 'contains' | 'equals';
  threshold?: number;
  nodeId?: string;
  nodeName?: string;
  allocateNodeId?: boolean;
  asEnter?: boolean;
  asActionTarget?: boolean;
  search?: 'region' | 'full';
}): Promise<RecordResult> {
  return rpc<RecordResult>('record.ocr', { ...params });
}

/* ---------------------- AI 标注用的帧录制（recording.*） ---------------------- */

export interface RecordingMetaPayload {
  readonly recordingId: string;
  readonly active: boolean;
  readonly count: number;
  readonly firstIndex: number;
  readonly lastIndex: number;
  readonly indices?: number[];
  readonly nextAfterIndex?: number | null;
  readonly hasMore?: boolean;
}

export type RecordingStatusPayload =
  | { readonly active: false }
  | (RecordingMetaPayload & { readonly active: true; readonly sampleEvery?: number });

/** Discover an existing recording without starting/stopping or deleting it. */
export function recordingStatus(deviceId: string): Promise<RecordingStatusPayload> {
  return rpc<RecordingStatusPayload>('recording.meta', { deviceId });
}

export function recordingStart(deviceId: string, sampleEvery = 1): Promise<RecordingMetaPayload> {
  return rpc<RecordingMetaPayload>('recording.start', { deviceId, sampleEvery });
}

export function recordingStop(deviceId: string, recordingId: string): Promise<RecordingMetaPayload> {
  return rpc<RecordingMetaPayload>('recording.stop', { deviceId, recordingId });
}

export function recordingMeta(
  deviceId: string,
  recordingId: string,
  afterIndex?: number,
): Promise<RecordingMetaPayload> {
  return rpc<RecordingMetaPayload>('recording.meta', {
    deviceId,
    recordingId,
    limit: 500,
    ...(afterIndex === undefined ? {} : { afterIndex }),
  });
}

export function recordingFrameAt(
  deviceId: string,
  recordingId: string,
  index: number,
): Promise<FrameAtPayload> {
  return rpc<FrameAtPayload>('recording.frameAt', { deviceId, recordingId, index });
}

export interface RecordingThumbPayload {
  /** 引擎实际返回的帧号 */
  readonly index: number;
  readonly requestedIndex?: number;
  /** 降采样后的 JPEG（base64，无 data: 前缀） */
  readonly jpeg: string;
  readonly width: number;
  readonly height: number;
}

/**
 * 取录像帧的小缩略图（引擎侧降采样并落盘缓存）。
 *
 * 时间轴格子只有几十像素宽，整帧 base64（0.4–0.5MB/帧）既占内存又要整图解码；
 * 这里拿的是长边 `edge`（默认 160）的小图，通常 5–10KB。
 */
export function recordingThumbAt(
  deviceId: string,
  recordingId: string,
  index: number,
  edge?: number,
): Promise<RecordingThumbPayload> {
  return rpc<RecordingThumbPayload>('recording.thumbAt', {
    deviceId,
    recordingId,
    index,
    ...(edge === undefined ? {} : { edge }),
  });
}

export function recordingDelete(deviceId: string, recordingId: string): Promise<{ ok: boolean }> {
  return rpc<{ ok: boolean }>('recording.delete', { deviceId, recordingId });
}

export function recordingFindDuplicates(
  deviceId: string,
  recordingId: string,
  threshold: number,
): Promise<{ indices: number[]; scanned: number }> {
  return rpc('recording.findDuplicates', { deviceId, recordingId, threshold });
}

export interface RecordingDropFramesPayload {
  readonly recordingId: string;
  readonly removed: number;
  readonly count: number;
  readonly firstIndex: number;
  readonly lastIndex: number;
  readonly indices: number[];
}

/** 删掉选中区间的录制帧；返回删除后剩余帧号，时间轴直接替换。 */
export function recordingDropFrames(
  deviceId: string,
  recordingId: string,
  indices: readonly number[],
): Promise<RecordingDropFramesPayload> {
  return rpc<RecordingDropFramesPayload>('recording.dropFrames', { deviceId, recordingId, indices });
}

/* ---------------------- 画面栏截图与 MP4 录制 ---------------------- */

export interface ScreenshotSavePayload {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

export interface ScreenVideoStatusPayload {
  readonly active: boolean;
  readonly path: string | null;
  readonly fps: number;
  readonly frames: number;
  readonly elapsedMs: number;
  readonly error: string | null;
}

export interface ScreenVideoStopPayload extends ScreenVideoStatusPayload {
  readonly active: false;
  readonly durationMs: number;
}

export function recordingScreenshot(deviceId: string, path: string): Promise<ScreenshotSavePayload> {
  return rpc<ScreenshotSavePayload>('recording.screenshot', { deviceId, path });
}

export function screenRecordStart(deviceId: string, path: string, fps = 15): Promise<ScreenVideoStatusPayload> {
  return rpc<ScreenVideoStatusPayload>('recording.video.start', { deviceId, path, fps });
}

export function screenRecordStop(deviceId: string): Promise<ScreenVideoStopPayload> {
  return rpc<ScreenVideoStopPayload>('recording.video.stop', { deviceId });
}

export function screenRecordStatus(deviceId: string): Promise<ScreenVideoStatusPayload> {
  return rpc<ScreenVideoStatusPayload>('recording.video.status', { deviceId });
}
