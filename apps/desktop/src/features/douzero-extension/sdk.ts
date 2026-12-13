export type Seat = 'self' | 'up' | 'down';
export type CardRegionId = 'hand' | 'self' | 'up' | 'down' | 'bottom';
/** 闹钟区域：用户在画面上标出倒计时闹钟出现的位置（我 / 上家 / 下家各一个），不识别牌。 */
export type ClockRegionId = 'clockSelf' | 'clockUp' | 'clockDown';
export type RegionId = CardRegionId | ClockRegionId;
export const clockRegionIds: readonly ClockRegionId[] = ['clockSelf', 'clockUp', 'clockDown'];
export const isClockRegion = (id: string): id is ClockRegionId => (clockRegionIds as readonly string[]).includes(id);
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Detection {
  label: string;
  confidence: number;
  box: Box;
  regionId: RegionId;
  /** 定位 + 分类器识别才有：来源、定位置信度、top1 与 top2 的概率差。 */
  source?: 'locator+classifier' | 'classifier';
  locatorConfidence?: number;
  margin?: number;
  classIndex?: number;
}
export interface Frame {
  frameId: string;
  width: number;
  height: number;
  imageBase64: string;
  detections?: Detection[];
  ambiguous?: number;
  /** 定位 + 分类器识别才有：被置信度丢弃的框数、定位器给出的框数、耗时。 */
  rejected?: number;
  located?: number;
  timings?: { locateMs?: number; classifyMs?: number; totalMs?: number };
  /** 画面上倒计时闹钟的位置（轮到谁）：source=regions 时 seat 是用户标的闹钟区域 id（self / up / down），default 时是内置窗口（self / left / right）；没有闹钟或分不清是 null。 */
  turnClock?: { seat: string; source: 'regions' | 'default'; box: Box; score: number } | null;
}
export interface Device {
  id: string;
  name: string;
}
export interface ExtensionSdk {
  context: { device: Device | null };
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onContextChanged(callback: (context: { device: Device | null }) => void): () => void;
}
/** 画面上的一个点，横纵都归一化到 0~1（和 device.tap 的坐标一致，换分辨率也不用重新校准）。 */
export interface Point {
  x: number;
  y: number;
}
/** 自动出牌要点的两个按钮。 */
export type ButtonId = 'play' | 'pass';
export type ButtonPoints = Partial<Record<ButtonId, Point>>;
export const buttonNames: Record<ButtonId, string> = { play: '出牌', pass: '不出' };
export type RecognizerImgsz = 640 | 800 | 960 | 1280;
export interface RecognizerSettings {
  /** vision.models().models[].id，定位器。 */
  locatorModel?: string;
  /** vision.models().classifiers[].id。 */
  classifierModel?: string;
  /** 分类器 top1 概率下限。 */
  minConfidence: number;
  /** top1 − top2 概率差下限；0 = 关闭。 */
  minMargin: number;
  imgsz: RecognizerImgsz;
}
export interface Settings {
  /** 「出牌」「不出」按钮在画面上的位置；没校准就不能自动出牌。 */
  buttons?: ButtonPoints;
  regions: Partial<Record<RegionId, Box>>;
  /** 座位 ←→ 出牌区绑定；不写时按默认（我/上家/下家各读自己的框）。 */
  seatRegions?: SeatRegionMap;
  /** 识别设置（定位器 / 分类器 / 阈值）；不写时用默认值。 */
  recognizer?: RecognizerSettings;
}
export type SeatRegionMap = Record<Seat, 'self' | 'up' | 'down'>;
export const seatNames: Record<Seat, string> = { self: '我', up: '上家', down: '下家' };
export const regionNames: Record<RegionId, string> = {
  hand: '我的手牌',
  self: '我的出牌',
  up: '上家出牌',
  down: '下家出牌',
  bottom: '三张底牌',
  clockSelf: '我的闹钟',
  clockUp: '上家闹钟',
  clockDown: '下家闹钟',
};
export const ranks = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 20, 30];
export function rankName(rank: number): string {
  return (
    ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 17: '2', 20: '小王', 30: '大王' } as Record<number, string>)[
      rank
    ] ?? String(rank)
  );
}
export function parseCards(text: string): number[] {
  const aliases: Record<string, number> = {
    J: 11,
    Q: 12,
    K: 13,
    A: 14,
    '2': 17,
    小王: 20,
    大王: 30,
    X: 20,
    D: 30,
  };
  return text.trim()
    ? text
        .trim()
        .split(/[\s,，]+/)
        .map((token) => {
          const value = aliases[token.toUpperCase()] ?? Number(token);
          if (!ranks.includes(value)) throw Error(`未知点数：${token}`);
          return value;
        })
    : [];
}
export function browserSdk(): ExtensionSdk {
  return (window as unknown as { gamepilot: ExtensionSdk }).gamepilot;
}
