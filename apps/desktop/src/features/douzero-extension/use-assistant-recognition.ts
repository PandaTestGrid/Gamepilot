/**
 * 一次采样用到的识别请求：定位 + 分类器参数，以及把引擎错误换成能照着做的中文。
 * 纯函数 + 一个调用；不碰 React 状态（状态与作废检查在 use-assistant.ts）。
 */
import { messageOf } from '@/lib/errors';
import { recognizerOf } from './recognizer-settings';
import { isClockRegion, type ExtensionSdk, type Frame, type RegionId, type Settings } from './sdk';

/** 定位器的框置信度下限；分类器自己的阈值在识别设置里。 */
export const LOCATOR_CONFIDENCE = 0.25;

export type RegionRequest = { id: string; x: number; y: number; width: number; height: number };

/** 校准过的识别区域（归一化 0..1）；底牌已确认时调用方把 bottom 从 activeIds 里去掉。 */
export function regionRequests(config: Settings, activeIds: readonly RegionId[]): RegionRequest[] {
  return Object.entries(config.regions)
    .filter(([id]) => activeIds.includes(id as RegionId))
    .map(([id, box]) => ({ id, ...box }));
}

/** 用户标的闹钟区域，发给引擎的形式：id 是 self / up / down（去掉 clock 前缀）。 */
export function clockRegionRequests(config: Settings): RegionRequest[] {
  return Object.entries(config.regions)
    .filter(([id]) => isClockRegion(id))
    .map(([id, box]) => ({ id: id.slice('clock'.length).toLowerCase(), ...box }));
}
/** `vision.detectClassify` 的请求：只带引擎认识的键，区域沿用校准框（归一化）。 */
export function classifierRequest(
  config: Settings,
  deviceId: string,
  regions: RegionRequest[],
  pinnedFrameId?: string,
): Record<string, unknown> {
  const recognizer = recognizerOf(config);
  const clocks = clockRegionRequests(config);
  return {
    deviceId,
    locatorModel: recognizer.locatorModel,
    classifierModel: recognizer.classifierModel,
    regions,
    locatorConfidence: LOCATOR_CONFIDENCE,
    imgsz: recognizer.imgsz,
    minConfidence: recognizer.minConfidence,
    minMargin: recognizer.minMargin,
    ...(clocks.length ? { clockRegions: clocks } : {}),
    ...(pinnedFrameId !== undefined ? { frameId: pinnedFrameId } : {}),
  };
}

/** 把新接口的错误（缺权限、版本不支持、超时）换成能照着做的中文；模型缺失等引擎已经是中文，原样返回。 */
export function classifierErrorMessage(cause: unknown): string {
  const message = messageOf(cause);
  if (/Unsupported extension vision method|Extension method is not allowed/i.test(message))
    return '当前版本不支持定位 + 分类器识别，请更新 GamePilot';
  if (/permission/i.test(message)) {
    const permission = /lacks (\S+) permission/i.exec(message)?.[1] ?? 'vision.read';
    return `扩展缺少 ${permission} 权限，请更新扩展`;
  }
  if (/timed out|timeout|超时/i.test(message)) return '识别超时，首次加载模型较慢，请再识别一次';
  return message;
}

/** 定位 + 分类器识别一次；错误翻译成中文后抛出。 */
export async function recognizeWithClassifier(
  sdk: ExtensionSdk,
  config: Settings,
  deviceId: string,
  regions: RegionRequest[],
  pinnedFrameId?: string,
): Promise<Frame> {
  try {
    return (await sdk.invoke('vision.detectClassify', classifierRequest(config, deviceId, regions, pinnedFrameId))) as Frame;
  } catch (cause) {
    throw new Error(classifierErrorMessage(cause), { cause });
  }
}
