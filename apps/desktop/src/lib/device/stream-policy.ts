/**
 * 每台已连接设备该推多少帧：主窗口、独立窗口、多开网格共用这一份规则。
 *
 * 独立窗口绝不能把别的设备设成 0fps —— 主窗口还在用那些画面。
 * 返回 `null` 表示「这台设备的策略别动」。
 */
import type { PaneKind } from '@/lib/window/windows';

/**
 * 单台画面（主窗口 / 独立画面窗口）的推流帧率。
 *
 * 引擎 scrcpy 通道的采集循环上限是 30fps（`session.py` 的 SCRCPY_LOOP_FPS），
 * 这里跟它对齐：低于它，界面就白等了一半的拍子。取帧是**事件驱动**的
 * （收到 engine.frame 立刻拉字节），所以这个数只决定引擎推帧的节奏，
 * 不额外引入轮询延迟。
 *
 * 多开网格另有 gridFps（4~6）；调这一档只影响"只有一台设备在看"的场景。
 */
export const PREVIEW_FPS = 30;

/** 预览帧编码参数：0 表示不覆盖，沿用引擎的默认全量编码。 */
export interface StreamPreview {
  readonly maxWidth: number;
  readonly quality: number;
}

/** 单画面/独立窗口：全分辨率高质量预览，保证点选与识别细节。 */
export const FULL_PREVIEW: StreamPreview = { maxWidth: 0, quality: 0 };

/** 多开网格瓦片只占很小一块：降分辨率与质量，省下编码、IPC 和浏览器解码。 */
export type GridPreviewPreset = 'smooth' | 'standard' | 'sharp' | 'original';

export const GRID_PREVIEW_CHOICES: readonly GridPreviewPreset[] = [
  'smooth',
  'standard',
  'sharp',
  'original',
];

export const GRID_PREVIEW_LABELS: Readonly<Record<GridPreviewPreset, string>> = {
  smooth: '流畅',
  standard: '标准',
  sharp: '清晰',
  original: '原画',
};

export const GRID_PREVIEW_PRESETS: Readonly<Record<GridPreviewPreset, StreamPreview>> = {
  smooth: { maxWidth: 480, quality: 60 },
  standard: { maxWidth: 640, quality: 70 },
  sharp: { maxWidth: 960, quality: 80 },
  original: FULL_PREVIEW,
};

export const DEFAULT_GRID_PREVIEW: GridPreviewPreset = 'standard';

/** 多开所有设备每秒帧数总预算：设备越多，每台分到的帧率越低。 */
export const GRID_FRAME_BUDGET = 120;
export const GRID_MIN_FPS = 6;
export const GRID_MAX_FPS = 10;

export function gridFpsFor(count: number): number {
  if (count <= 0) return GRID_MAX_FPS;
  return Math.min(GRID_MAX_FPS, Math.max(GRID_MIN_FPS, Math.floor(GRID_FRAME_BUDGET / count)));
}

export function streamFpsForDevice(input: {
  readonly deviceId: string;
  readonly activeId: string;
  readonly windowed: boolean;
  readonly grid: boolean;
  readonly gridFps: number;
  readonly windowHidden: boolean;
  readonly pane: PaneKind | null;
  readonly paneDeviceId: string | null;
}): number | null {
  if (input.pane) {
    if ((input.pane === 'screen' || input.pane === 'segmentation') && input.deviceId === input.paneDeviceId) {
      return PREVIEW_FPS;
    }
    return null;
  }
  if (input.windowed) {
    return input.grid ? input.gridFps : PREVIEW_FPS;
  }
  if (input.windowHidden) {
    return 0;
  }
  if (input.grid) {
    return input.gridFps;
  }
  return input.deviceId === input.activeId ? PREVIEW_FPS : 0;
}
